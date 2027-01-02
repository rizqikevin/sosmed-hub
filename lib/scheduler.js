'use strict';

const { makeId } = require('./db');
const { utcToLocalParts, localToUtcDate, nowUtcIso } = require('./config');
const { dispatchTarget } = require('./publishers');
const { getTelegramConfig, notifyTelegram, formatPublishNotification } = require('./telegram');

const DEFAULT_MAX_RETRY_ATTEMPTS = 3;
const DEFAULT_RETRY_BASE_DELAY_MS = 2 * 60_000;
const DEFAULT_RETRY_MAX_DELAY_MS = 30 * 60_000;
const META_RATE_LIMIT_CODES = new Set([4, 17, 32, 613]);
const TRANSIENT_NET_CODES = new Set([
  'ETIMEDOUT',
  'ECONNRESET',
  'ECONNREFUSED',
  'EAI_AGAIN',
  'ENOTFOUND',
  'EPIPE',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
  'UND_ERR_SOCKET',
]);

function extractHttpStatusFromMessage(msg) {
  const match = String(msg || '').match(/(?:\(HTTP\s+|HTTP\s+|gagal\s+\(|error\s+\(|\()([45]\d{2})(?:\)|\b)/i);
  if (!match) return null;
  const code = Number(match[1]);
  return Number.isInteger(code) ? code : null;
}

/**
 * Classify whether a publish error is transient (safe for exponential backoff retry)
 * or permanent (fail immediately).
 */
function classifyPublishError(err) {
  const msg = String(err?.message || err || '');
  const httpStatus = Number.isInteger(err?.httpStatus)
    ? err.httpStatus
    : extractHttpStatusFromMessage(msg);
  const metaCode = Number.isInteger(err?.metaCode) ? err.metaCode : null;

  if (
    err?.remoteCommitAmbiguous === true ||
    err?.code === 'META_AMBIGUOUS_PUBLISH' ||
    err?.code === 'WEBHOOK_AMBIGUOUS_PUBLISH' ||
    err?.code === 'META_MISSING_EXTERNAL_ID'
  ) {
    return {
      retryable: false,
      ambiguous: true,
      reason: err?.code === 'META_MISSING_EXTERNAL_ID' ? 'missing_external_id' : 'ambiguous_remote_commit',
      httpStatus,
      metaCode,
      publishStage: err?.publishStage || null,
      containerId: err?.containerId ? String(err.containerId) : null,
    };
  }
  if (err?.retryable === false) {
    return { retryable: false, ambiguous: false, reason: 'explicit_non_retryable', httpStatus, metaCode };
  }

  // Permanent Meta/API auth, permission, validation, or missing-resource errors
  if (
    metaCode === 190 ||
    metaCode === 10 ||
    metaCode === 100 ||
    metaCode === 803 ||
    (metaCode !== null && metaCode >= 200 && metaCode <= 299)
  ) {
    return { retryable: false, ambiguous: false, reason: 'meta_permanent', httpStatus, metaCode };
  }
  if (httpStatus !== null && [400, 401, 403, 404, 422].includes(httpStatus)) {
    return { retryable: false, ambiguous: false, reason: `http_${httpStatus}`, httpStatus, metaCode };
  }

  if (err?.retryable === true) {
    return { retryable: true, ambiguous: false, reason: 'explicit_retryable', httpStatus, metaCode };
  }
  if (httpStatus === 429 || (metaCode !== null && META_RATE_LIMIT_CODES.has(metaCode))) {
    return { retryable: true, ambiguous: false, reason: 'rate_limited', httpStatus, metaCode };
  }
  if (httpStatus !== null && httpStatus >= 500 && httpStatus <= 599) {
    return { retryable: true, ambiguous: false, reason: `http_${httpStatus}`, httpStatus, metaCode };
  }
  if (err?.isTimeout === true || err?.name === 'TimeoutError' || err?.name === 'AbortError') {
    return { retryable: true, ambiguous: false, reason: 'timeout', httpStatus, metaCode };
  }

  const netCode = typeof err?.code === 'string'
    ? err.code
    : (typeof err?.cause?.code === 'string' ? err.cause.code : '');
  if (netCode && TRANSIENT_NET_CODES.has(netCode)) {
    return { retryable: true, ambiguous: false, reason: `network_${netCode.toLowerCase()}`, httpStatus, metaCode };
  }
  if (/\b(timeout|timed out|ETIMEDOUT|ECONNRESET|ECONNREFUSED|EAI_AGAIN|fetch failed|network error|socket hang up)\b/i.test(msg)) {
    return { retryable: true, ambiguous: false, reason: 'transient_network_message', httpStatus, metaCode };
  }

  return { retryable: false, ambiguous: false, reason: 'non_retryable', httpStatus, metaCode };
}

/**
 * Exponential backoff delay with positive jitter, capped at maxDelayMs.
 */
function computeRetryDelayMs(attempt, {
  baseDelayMs = DEFAULT_RETRY_BASE_DELAY_MS,
  maxDelayMs = DEFAULT_RETRY_MAX_DELAY_MS,
  jitterRatio = 0.2,
  randomFn = Math.random,
} = {}) {
  const exp = Math.max(0, Math.floor(Number(attempt) || 1) - 1);
  const base = Math.max(0, Number.isFinite(baseDelayMs) ? baseDelayMs : DEFAULT_RETRY_BASE_DELAY_MS);
  const cap = Math.max(base, Number.isFinite(maxDelayMs) ? maxDelayMs : DEFAULT_RETRY_MAX_DELAY_MS);
  const raw = Math.min(cap, base * (2 ** exp));
  const ratio = Math.max(0, Math.min(0.5, Number.isFinite(jitterRatio) ? jitterRatio : 0.2));
  const r = Number(randomFn());
  const clampedR = Number.isFinite(r) ? Math.max(0, Math.min(1, r)) : 0;
  const jitter = ratio > 0 ? Math.round(raw * ratio * clampedR) : 0;
  return Math.min(cap, raw + jitter);
}

/**
 * Compute the next unoccupied slot timestamp (UTC ISO) for a channel strictly after `afterIso`.
 * Enforces INV-02: never collides with an existing scheduled/publishing/published target in the same minute bucket.
 */
function findNextAvailableSlot(db, channelId, tzOffsetMinutes = 420, afterIso = nowUtcIso(), horizonDays = 60) {
  const rules = db
    .prepare('SELECT day_of_week, time_hhmm FROM slot_rules WHERE channel_id = ? AND enabled = 1 ORDER BY day_of_week, time_hhmm')
    .all(channelId);
  if (!rules.length) {
    return null;
  }

  const occupiedRows = db
    .prepare(
      `SELECT scheduled_at FROM post_targets
       WHERE channel_id = ? AND scheduled_at IS NOT NULL AND status IN ('scheduled', 'publishing', 'published')`
    )
    .all(channelId);
  const occupiedBuckets = new Set();
  for (const r of occupiedRows) {
    const lp = utcToLocalParts(r.scheduled_at, tzOffsetMinutes);
    if (lp) occupiedBuckets.add(lp.minuteBucket);
  }

  const afterDate = new Date(afterIso);
  const afterMs = Number.isNaN(afterDate.getTime()) ? Date.now() : afterDate.getTime();
  const baseLocal = utcToLocalParts(new Date(afterMs), tzOffsetMinutes);

  for (let offset = 0; offset <= horizonDays; offset++) {
    // Advance calendar date in local tz without DST drift (WIB is fixed +07:00)
    const dayUtcNoon = localToUtcDate(baseLocal.year, baseLocal.month, baseLocal.day + offset, 12, 0, tzOffsetMinutes);
    const dayParts = utcToLocalParts(dayUtcNoon, tzOffsetMinutes);
    const dayRules = rules
      .filter((r) => r.day_of_week === dayParts.dow)
      .sort((a, b) => a.time_hhmm.localeCompare(b.time_hhmm));

    for (const rule of dayRules) {
      const m = String(rule.time_hhmm).match(/^(\d{2}):(\d{2})$/);
      if (!m) continue;
      const h = Number(m[1]), mi = Number(m[2]);
      const candidate = localToUtcDate(dayParts.year, dayParts.month, dayParts.day, h, mi, tzOffsetMinutes);
      if (candidate.getTime() <= afterMs + 60_000) continue; // strictly in the future (>= +1 min buffer)
      const candParts = utcToLocalParts(candidate, tzOffsetMinutes);
      if (occupiedBuckets.has(candParts.minuteBucket)) continue;
      return {
        utcIso: candidate.toISOString(),
        localParts: candParts,
      };
    }
  }
  return null;
}

/**
 * Atomically claim a single target for publishing (INV-01).
 * Returns true if THIS caller transitioned status 'scheduled' -> 'publishing'.
 */
function claimTargetAtomic(db, targetId, nowIso = nowUtcIso()) {
  const res = db
    .prepare(
      `UPDATE post_targets
       SET status = 'publishing', attempts = attempts + 1, updated_at = ?
       WHERE id = ? AND status = 'scheduled'`
    )
    .run(nowIso, targetId);
  return res.changes === 1;
}

/**
 * Publish a single target (if claim succeeds). Supports both scheduled tick and manual "Terbitkan Sekarang".
 */
async function processTarget(db, config, targetId, {
  env = process.env,
  fetchImpl,
  forceFromDraft = false,
  nowMs,
  maxAttempts = config?.maxRetryAttempts ?? DEFAULT_MAX_RETRY_ATTEMPTS,
  retryBaseDelayMs = config?.retryBaseDelayMs ?? DEFAULT_RETRY_BASE_DELAY_MS,
  retryMaxDelayMs = config?.retryMaxDelayMs ?? DEFAULT_RETRY_MAX_DELAY_MS,
  jitterRatio = 0.2,
  randomFn = Math.random,
} = {}) {
  const startMs = Number.isFinite(nowMs) ? nowMs : Date.now();
  const nowIso = new Date(startMs).toISOString();
  if (forceFromDraft) {
    const promoted = db
      .prepare(
        `UPDATE post_targets
         SET status = 'scheduled', scheduled_at = COALESCE(scheduled_at, ?), updated_at = ?
         WHERE id = ? AND status IN ('draft', 'failed')`
      )
      .run(nowIso, nowIso, targetId);
    if (promoted.changes === 0) {
      // Maybe it was already scheduled; continue to atomic claim below.
    }
  }

  if (!claimTargetAtomic(db, targetId, nowIso)) {
    return { claimed: false, reason: 'Target sudah diklaim atau bukan status scheduled.' };
  }

  const target = db.prepare('SELECT * FROM post_targets WHERE id = ?').get(targetId);
  const post = db.prepare('SELECT * FROM posts WHERE id = ?').get(target.post_id);
  const channel = db.prepare('SELECT * FROM channels WHERE id = ?').get(target.channel_id);
  const media = db
    .prepare(
      `SELECT m.* FROM media_assets m
       JOIN post_media pm ON pm.media_id = m.id
       WHERE pm.post_id = ?
       ORDER BY pm.position ASC`
    )
    .all(target.post_id);

  if (!post || !channel) {
    const msg = 'Post atau channel tidak ditemukan.';
    db.prepare("UPDATE post_targets SET status = 'failed', last_error = ?, updated_at = ? WHERE id = ?").run(msg, nowUtcIso(), targetId);
    return { claimed: true, ok: false, error: msg };
  }

  try {
    const result = await dispatchTarget({ target, post, channel, media, config, env, fetchImpl });
    const doneAt = nowUtcIso();
    db.prepare(
      `UPDATE post_targets
       SET status = 'published', published_at = ?, publish_mode = ?, external_post_id = ?, last_error = '', updated_at = ?
       WHERE id = ?`
    ).run(doneAt, result.mode, result.externalId || '', doneAt, targetId);

    db.prepare(
      `INSERT INTO publish_logs (id, target_id, post_id, channel_id, platform, mode, status, payload_hash, message, response_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'published', ?, ?, ?, ?)`
    ).run(
      makeId('log'),
      targetId,
      post.id,
      channel.id,
      channel.platform,
      result.mode,
      result.payloadHash,
      result.message,
      JSON.stringify(result.response || {}),
      doneAt
    );

    await notifyTelegram(
      getTelegramConfig(env),
      formatPublishNotification({
        status: 'published',
        postTitle: post.title,
        channelName: channel.name,
        platform: channel.platform,
        mode: result.mode,
      }),
      { fetchImpl }
    );

    return { claimed: true, ok: true, mode: result.mode, externalId: result.externalId, message: result.message };
  } catch (err) {
    const failAtMs = Number.isFinite(nowMs) ? nowMs : Date.now();
    const failAt = new Date(failAtMs).toISOString();
    const rawMsg = String(err?.message || err || 'Error publikasi tidak diketahui').slice(0, 500);
    const classification = classifyPublishError(err);
    const attemptNum = Number(target.attempts) || 1;
    const maxRetry = Math.max(1, Math.floor(Number(maxAttempts) || DEFAULT_MAX_RETRY_ATTEMPTS));
    const shouldRetry = classification.retryable && !classification.ambiguous && attemptNum < maxRetry;

    if (shouldRetry) {
      const delayMs = computeRetryDelayMs(attemptNum, {
        baseDelayMs: retryBaseDelayMs,
        maxDelayMs: retryMaxDelayMs,
        jitterRatio,
        randomFn,
      });
      const nextRetryAt = new Date(failAtMs + delayMs).toISOString();
      const lp = utcToLocalParts(nextRetryAt, config?.tzOffsetMinutes ?? 420);
      const nextRetryLocal = lp ? `${lp.dateKey} ${lp.timeKey} ${config?.tzLabel || 'WIB'}` : nextRetryAt;
      const retryMsg = `[Retry ${attemptNum}/${maxRetry} dijadwalkan ${nextRetryLocal}] ${rawMsg}`.slice(0, 500);

      db.prepare(
        `UPDATE post_targets
         SET status = 'scheduled', scheduled_at = ?, last_error = ?, updated_at = ?
         WHERE id = ?`
      ).run(nextRetryAt, retryMsg, failAt, targetId);

      db.prepare(
        `INSERT INTO publish_logs (id, target_id, post_id, channel_id, platform, mode, status, payload_hash, message, response_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 'retrying', '', ?, ?, ?)`
      ).run(
        makeId('log'),
        targetId,
        post.id,
        channel.id,
        channel.platform,
        channel.connection_mode || 'dry_run',
        retryMsg,
        JSON.stringify({
          retry: true,
          attempt: attemptNum,
          maxAttempts: maxRetry,
          delayMs,
          nextRetryAt,
          reason: classification.reason,
        }),
        failAt
      );

      await notifyTelegram(
        getTelegramConfig(env),
        formatPublishNotification({
          status: 'retrying',
          postTitle: post.title,
          channelName: channel.name,
          platform: channel.platform,
          attempt: attemptNum,
          maxAttempts: maxRetry,
          nextRetryLocal,
          error: rawMsg,
        }),
        { fetchImpl }
      );

      return {
        claimed: true,
        ok: false,
        retrying: true,
        attempt: attemptNum,
        maxAttempts: maxRetry,
        delayMs,
        nextRetryAt,
        retryReason: classification.reason,
        error: retryMsg,
      };
    }

    db.prepare(
      `UPDATE post_targets
       SET status = 'failed', last_error = ?, updated_at = ?
       WHERE id = ?`
    ).run(rawMsg, failAt, targetId);

    db.prepare(
      `INSERT INTO publish_logs (id, target_id, post_id, channel_id, platform, mode, status, payload_hash, message, response_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'failed', '', ?, ?, ?)`
    ).run(
      makeId('log'),
      targetId,
      post.id,
      channel.id,
      channel.platform,
      channel.connection_mode || 'dry_run',
      rawMsg,
      JSON.stringify({
        retry: false,
        attempt: attemptNum,
        maxAttempts: maxRetry,
        retryable: classification.retryable,
        ambiguous: Boolean(classification.ambiguous),
        reason: classification.reason,
        ...(classification.publishStage ? { publishStage: classification.publishStage } : {}),
        ...(classification.containerId ? { containerId: classification.containerId } : {}),
      }),
      failAt
    );

    await notifyTelegram(
      getTelegramConfig(env),
      formatPublishNotification({
        status: 'failed',
        postTitle: post.title,
        channelName: channel.name,
        platform: channel.platform,
        error: rawMsg,
        ambiguous: Boolean(classification.ambiguous),
      }),
      { fetchImpl }
    );

    return {
      claimed: true,
      ok: false,
      retrying: false,
      ambiguous: Boolean(classification.ambiguous),
      ...(classification.containerId ? { containerId: classification.containerId } : {}),
      attempt: attemptNum,
      maxAttempts: maxRetry,
      retryReason: classification.reason,
      error: rawMsg,
    };
  }
}

/**
 * Find all due targets (scheduled_at <= nowIso) and process them sequentially per tick.
 */
async function runDueTick(db, config, { nowIso = nowUtcIso(), env = process.env, fetchImpl, maxAttempts, retryBaseDelayMs, retryMaxDelayMs, jitterRatio, randomFn } = {}) {
  const parsedNow = Date.parse(nowIso);
  const due = db
    .prepare(
      `SELECT id FROM post_targets
       WHERE status = 'scheduled' AND scheduled_at IS NOT NULL AND scheduled_at <= ?
       ORDER BY scheduled_at ASC
       LIMIT 25`
    )
    .all(nowIso);

  const results = [];
  for (const row of due) {
    results.push({
      targetId: row.id,
      ...(await processTarget(db, config, row.id, {
        env,
        fetchImpl,
        nowMs: Number.isFinite(parsedNow) ? parsedNow : undefined,
        maxAttempts,
        retryBaseDelayMs,
        retryMaxDelayMs,
        jitterRatio,
        randomFn,
      })),
    });
  }
  return results;
}

module.exports = {
  DEFAULT_MAX_RETRY_ATTEMPTS,
  DEFAULT_RETRY_BASE_DELAY_MS,
  DEFAULT_RETRY_MAX_DELAY_MS,
  classifyPublishError,
  computeRetryDelayMs,
  findNextAvailableSlot,
  claimTargetAtomic,
  processTarget,
  runDueTick,
};
