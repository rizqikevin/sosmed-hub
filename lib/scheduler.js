'use strict';

const { makeId } = require('./db');
const { utcToLocalParts, localToUtcDate, nowUtcIso } = require('./config');
const { dispatchTarget } = require('./publishers');
const { getTelegramConfig, notifyTelegram, formatPublishNotification } = require('./telegram');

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
async function processTarget(db, config, targetId, { env = process.env, fetchImpl, forceFromDraft = false } = {}) {
  const nowIso = nowUtcIso();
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
    const failAt = nowUtcIso();
    const msg = String(err?.message || err || 'Error publikasi tidak diketahui').slice(0, 500);
    db.prepare(
      `UPDATE post_targets
       SET status = 'failed', last_error = ?, updated_at = ?
       WHERE id = ?`
    ).run(msg, failAt, targetId);

    db.prepare(
      `INSERT INTO publish_logs (id, target_id, post_id, channel_id, platform, mode, status, payload_hash, message, response_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'failed', '', ?, '{}', ?)`
    ).run(makeId('log'), targetId, post.id, channel.id, channel.platform, channel.connection_mode || 'dry_run', msg, failAt);

    await notifyTelegram(
      getTelegramConfig(env),
      formatPublishNotification({
        status: 'failed',
        postTitle: post.title,
        channelName: channel.name,
        platform: channel.platform,
        error: msg,
      }),
      { fetchImpl }
    );

    return { claimed: true, ok: false, error: msg };
  }
}

/**
 * Find all due targets (scheduled_at <= nowIso) and process them sequentially per tick.
 */
async function runDueTick(db, config, { nowIso = nowUtcIso(), env = process.env, fetchImpl } = {}) {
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
    results.push({ targetId: row.id, ...(await processTarget(db, config, row.id, { env, fetchImpl })) });
  }
  return results;
}

module.exports = {
  findNextAvailableSlot,
  claimTargetAtomic,
  processTarget,
  runDueTick,
};
