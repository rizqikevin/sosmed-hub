'use strict';

const { nowUtcIso } = require('./config');
const { getTelegramConfig, notifyTelegram, formatInsightsHealthAlert } = require('./telegram');

const INSIGHTS_HEALTH_META_KEY = 'insights_health_state';
const ALERTABLE_INSIGHTS_CODES = new Set(['META_TOKEN_INVALID', 'META_PERMISSION_DENIED']);

function readInsightsHealthState(db) {
  db.exec('CREATE TABLE IF NOT EXISTS app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  const row = db.prepare('SELECT value FROM app_meta WHERE key = ?').get(INSIGHTS_HEALTH_META_KEY);
  if (!row?.value) return {};
  try {
    const parsed = JSON.parse(row.value);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeInsightsHealthState(db, state) {
  db.exec('CREATE TABLE IF NOT EXISTS app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  db.prepare('INSERT OR REPLACE INTO app_meta (key, value) VALUES (?, ?)').run(
    INSIGHTS_HEALTH_META_KEY,
    JSON.stringify(state)
  );
}

const SUPPORTED_PLATFORMS = new Set(['facebook', 'instagram', 'threads']);
const META_RATE_LIMIT_CODES = new Set([4, 17, 32, 613]);
const PLATFORM_LABELS = {
  facebook: 'Facebook',
  instagram: 'Instagram',
  threads: 'Threads',
};
const INSIGHTS_SCOPES = {
  facebook: 'read_insights',
  instagram: 'instagram_manage_insights',
  threads: 'threads_manage_insights',
};

class MetaInsightsError extends Error {
  constructor(message, { code = 'META_INSIGHTS_ERROR', httpStatus = null, metaCode = null, metaSubcode = null } = {}) {
    super(message);
    this.name = 'MetaInsightsError';
    this.code = code;
    this.httpStatus = httpStatus;
    this.metaCode = metaCode;
    this.metaSubcode = metaSubcode;
  }
}

function buildSafeMetaApiError({ platform, stage, httpStatus, payload }) {
  const platformLabel = PLATFORM_LABELS[platform] || 'Meta';
  const stageLabel = stage === 'insights' ? 'insights' : 'postingan';
  const requiredScope = INSIGHTS_SCOPES[platform] || 'read_insights';
  const statusNum = Number.isInteger(httpStatus) ? httpStatus : null;
  const metaCode = Number.isInteger(payload?.error?.code) ? payload.error.code : null;
  const metaSubcode = Number.isInteger(payload?.error?.error_subcode) ? payload.error.error_subcode : null;
  const detailParts = [];
  if (statusNum !== null) detailParts.push(`HTTP ${statusNum}`);
  if (metaCode !== null) detailParts.push(`kode ${metaCode}${metaSubcode !== null ? `/${metaSubcode}` : ''}`);
  const detailSuffix = detailParts.length ? ` (${detailParts.join(', ')})` : '';
  const meta = { httpStatus: statusNum, metaCode, metaSubcode };

  if (metaCode === 190 || statusNum === 401) {
    return new MetaInsightsError(
      `Token ${platformLabel} tidak valid atau kedaluwarsa${detailSuffix}. Hubungkan ulang akun di Akun & Integrasi.`,
      { ...meta, code: 'META_TOKEN_INVALID' }
    );
  }
  if (statusNum === 403 || metaCode === 10 || (metaCode !== null && metaCode >= 200 && metaCode <= 299)) {
    const msg = stage === 'insights'
      ? `Izin insights ${platformLabel} ditolak oleh Meta${detailSuffix}. Pastikan scope ${requiredScope} aktif lalu hubungkan ulang akun.`
      : `Izin data postingan ${platformLabel} ditolak oleh Meta${detailSuffix}. Periksa izin aplikasi lalu hubungkan ulang akun.`;
    return new MetaInsightsError(msg, { ...meta, code: 'META_PERMISSION_DENIED' });
  }
  if (statusNum === 429 || (metaCode !== null && META_RATE_LIMIT_CODES.has(metaCode))) {
    return new MetaInsightsError(
      `Batas permintaan API ${platformLabel} tercapai${detailSuffix}. Tunggu beberapa saat lalu coba lagi.`,
      { ...meta, code: 'META_RATE_LIMITED' }
    );
  }
  if (statusNum === 404 || metaCode === 803) {
    return new MetaInsightsError(
      `Postingan ${platformLabel} tidak ditemukan di Meta${detailSuffix}.`,
      { ...meta, code: 'META_NOT_FOUND' }
    );
  }
  if (metaCode === 100) {
    return new MetaInsightsError(
      `Permintaan ${stageLabel} ${platformLabel} tidak didukung atau metrik tidak valid${detailSuffix}.`,
      { ...meta, code: 'META_INVALID_PARAMETER' }
    );
  }
  if (statusNum !== null && statusNum >= 500) {
    return new MetaInsightsError(
      `Server Meta sedang bermasalah saat memuat ${stageLabel} ${platformLabel}${detailSuffix}. Coba lagi nanti.`,
      { ...meta, code: 'META_SERVER_ERROR' }
    );
  }
  return new MetaInsightsError(
    `Permintaan ${stageLabel} ${platformLabel} ditolak oleh Meta${detailSuffix}.`,
    { ...meta, code: 'META_API_ERROR' }
  );
}

function toSafeInsightsErrorMessage(err) {
  if (err instanceof MetaInsightsError) return err.message;
  if (err?.name === 'TimeoutError' || err?.name === 'AbortError') {
    return 'Permintaan metrik Meta melewati batas waktu. Coba lagi beberapa saat.';
  }
  return 'Gagal sinkronisasi metrik Meta.';
}

function isNonNegNumber(value) {
  return Number.isFinite(value) && value >= 0;
}

function nonNegInt(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.floor(n);
}

function buildGraphUrl(base, path, params = {}) {
  const url = new URL(`${String(base).replace(/\/+$/, '')}/${String(path).replace(/^\/+/, '')}`);
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && String(v) !== '') {
      url.searchParams.set(k, String(v));
    }
  }
  return url.toString();
}

function extractInsightsMap(payload) {
  const map = new Map();
  const list = Array.isArray(payload?.data) ? payload.data : [];
  for (const item of list) {
    if (!item || typeof item.name !== 'string') continue;
    const values = Array.isArray(item.values) ? item.values : [];
    const latest = values.length ? values[values.length - 1]?.value : item.value;
    if (typeof latest === 'number') {
      map.set(item.name, latest);
    } else if (latest && typeof latest === 'object' && typeof latest.value === 'number') {
      map.set(item.name, latest.value);
    }
  }
  return map;
}

function normalizeMetaMetrics(platform, { insightsJson, objectJson } = {}) {
  const m = extractInsightsMap(insightsJson);
  const obj = objectJson && typeof objectJson === 'object' ? objectJson : {};

  if (platform === 'instagram') {
    const reach = nonNegInt(m.get('reach') ?? obj.reach);
    const impressions = nonNegInt(m.get('impressions') ?? obj.impressions);
    const views = nonNegInt(m.get('views') ?? impressions ?? reach);
    const likes = nonNegInt(m.get('likes') ?? obj.like_count);
    const comments = nonNegInt(m.get('comments') ?? obj.comments_count);
    const saves = nonNegInt(m.get('saved') ?? obj.saved);
    const shares = nonNegInt(m.get('shares') ?? obj.shares);
    return { views, likes, comments, saves, shares, reach, impressions };
  }

  if (platform === 'threads') {
    const views = nonNegInt(m.get('views') ?? obj.views);
    const likes = nonNegInt(m.get('likes') ?? obj.likes);
    const comments = nonNegInt(m.get('replies') ?? obj.replies);
    const shares = nonNegInt(m.get('reposts') ?? obj.reposts) + nonNegInt(m.get('quotes') ?? obj.quotes);
    const saves = 0;
    return { views, likes, comments, saves, shares, reach: views, impressions: views };
  }

  // facebook (Page post)
  const impressions = nonNegInt(m.get('post_impressions') ?? obj.impressions);
  const reach = nonNegInt(m.get('post_impressions_unique') ?? obj.reach);
  const views = nonNegInt(m.get('post_media_view') ?? m.get('post_video_views') ?? impressions ?? reach);
  const reactionsTotal = obj.reactions?.summary?.total_count;
  const likes = nonNegInt(reactionsTotal ?? m.get('post_reactions_by_type_total') ?? obj.likes);
  const comments = nonNegInt(obj.comments?.summary?.total_count ?? m.get('post_comments') ?? obj.comments);
  const shares = nonNegInt(obj.shares?.count ?? m.get('post_shares') ?? obj.shares);
  const saves = nonNegInt(m.get('post_clicks_by_type') ?? obj.saves);
  return { views, likes, comments, saves, shares, reach, impressions };
}

async function resolveChannelToken(channel, { env = process.env, meta } = {}) {
  if (meta && typeof meta.token === 'function') {
    try {
      const vaultToken = await meta.token(channel);
      if (vaultToken) return String(vaultToken);
    } catch {
      if (String(channel?.env_token_key || '').trim() === 'META_OAUTH') {
        const platformLabel = PLATFORM_LABELS[channel?.platform] || 'Meta';
        throw new MetaInsightsError(
          `Token ${platformLabel} OAuth tidak valid atau kedaluwarsa. Hubungkan ulang akun di Akun & Integrasi.`,
          { code: 'META_TOKEN_INVALID' }
        );
      }
      // Fall back to env token below
    }
  }
  const key = String(channel?.env_token_key || '').trim();
  if (key && env && env[key]) return String(env[key]);
  return '';
}

async function fetchMetaMetrics({ platform, externalPostId, token, graphVersion = 'v27.0', fetchImpl = fetch }) {
  const id = encodeURIComponent(String(externalPostId || '').trim());
  const graphBase = `https://graph.facebook.com/${graphVersion || 'v27.0'}`;
  const threadsBase = 'https://graph.threads.net/v1.0';

  const threads = platform === 'threads';
  const instagram = platform === 'instagram';
  const platformLabel = PLATFORM_LABELS[platform] || 'Meta';
  const base = threads ? threadsBase : graphBase;
  const metric = threads ? 'views,likes,replies,reposts,quotes'
    : instagram ? 'reach,views,likes,comments,saved,shares' : 'post_media_view';
  const fields = instagram ? 'like_count,comments_count'
    : 'shares,reactions.limit(0).summary(true),comments.limit(0).summary(true)';

  async function get(path, params, stage) {
    const response = await fetchImpl(buildGraphUrl(base, path, { ...params, access_token: token }),
      { signal: AbortSignal.timeout(15000) });
    const stageLabel = stage === 'insights' ? 'insights' : 'postingan';
    const httpStatus = Number.isInteger(response?.status) ? response.status : null;
    if (!response?.ok) {
      const errPayload = await response.json().catch(() => null);
      throw buildSafeMetaApiError({ platform, stage, httpStatus, payload: errPayload });
    }
    let payload;
    try {
      payload = await response.json();
    } catch {
      throw new MetaInsightsError(
        `Respons ${stageLabel} ${platformLabel} dari Meta tidak valid.`,
        { code: 'META_INVALID_RESPONSE', httpStatus }
      );
    }
    if (payload?.error) {
      throw buildSafeMetaApiError({ platform, stage, httpStatus, payload });
    }
    return payload;
  }

  const [insightsJson, objectJson] = await Promise.all([
    get(`${id}/insights`, { metric }, 'insights'),
    threads ? null : get(id, { fields }, 'object'),
  ]);
  const insights = extractInsightsMap(insightsJson);
  const missingFields = [];
  if (threads) {
    for (const key of ['likes', 'replies', 'reposts', 'quotes', 'views']) {
      if (!isNonNegNumber(insights.get(key))) missingFields.push(key);
    }
  } else if (instagram) {
    if (!isNonNegNumber(objectJson?.like_count)) missingFields.push('like_count');
    if (!isNonNegNumber(objectJson?.comments_count)) missingFields.push('comments_count');
    if (!isNonNegNumber(insights.get('views'))) missingFields.push('views');
  } else {
    if (!isNonNegNumber(objectJson?.reactions?.summary?.total_count)) missingFields.push('reactions');
    if (!isNonNegNumber(objectJson?.comments?.summary?.total_count)) missingFields.push('comments');
    if (!isNonNegNumber(insights.get('post_media_view'))) missingFields.push('post_media_view');
  }
  if (missingFields.length > 0) {
    throw new MetaInsightsError(
      `Data metrik ${platformLabel} dari Meta tidak lengkap (hilang: ${missingFields.join(', ')}).`,
      { code: 'META_INCOMPLETE_METRICS' }
    );
  }
  return normalizeMetaMetrics(platform, { insightsJson, objectJson });
}

function upsertTargetMetrics(db, targetId, metrics, recordedAt) {
  const noteText = `auto-sync meta (reach=${metrics.reach}, imp=${metrics.impressions})`.slice(0, 300);
  db.prepare(`
    INSERT INTO post_metrics (target_id, views, likes, comments, saves, shares, notes, recorded_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(target_id) DO UPDATE SET
      views = excluded.views,
      likes = excluded.likes,
      comments = excluded.comments,
      saves = excluded.saves,
      shares = excluded.shares,
      notes = excluded.notes,
      recorded_at = excluded.recorded_at
  `).run(
    targetId,
    nonNegInt(metrics.views),
    nonNegInt(metrics.likes),
    nonNegInt(metrics.comments),
    nonNegInt(metrics.saves),
    nonNegInt(metrics.shares),
    noteText,
    recordedAt
  );
}

async function syncTargetMetrics(db, config, targetId, { env = process.env, meta, fetchImpl = fetch, nowIso = nowUtcIso() } = {}) {
  const row = db.prepare(`
    SELECT pt.id, pt.status, pt.publish_mode, pt.external_post_id, pt.channel_id,
           c.platform, c.connection_mode, c.env_token_key, c.account_external_id
    FROM post_targets pt
    JOIN channels c ON c.id = pt.channel_id
    WHERE pt.id = ?
  `).get(targetId);

  if (!row) return { ok: false, skipped: true, reason: 'Target tidak ditemukan.' };
  if (!SUPPORTED_PLATFORMS.has(row.platform)) {
    return { ok: false, skipped: true, reason: `Platform ${row.platform} tidak mendukung auto-sync Meta.` };
  }
  if (row.status !== 'published' || row.publish_mode !== 'live' || !row.external_post_id) {
    return { ok: false, skipped: true, reason: 'Target belum terbit live dengan external_post_id.' };
  }

  const effectiveMeta = meta || config?.meta;
  const token = await resolveChannelToken({ ...row, id: row.channel_id }, { env, meta: effectiveMeta });
  if (!token) {
    return { ok: false, skipped: true, reason: 'Token Meta tidak tersedia untuk channel ini.' };
  }

  const metrics = await fetchMetaMetrics({
    platform: row.platform,
    externalPostId: row.external_post_id,
    token,
    graphVersion: config?.metaGraphVersion || 'v27.0',
    fetchImpl,
  });

  upsertTargetMetrics(db, row.id, metrics, nowIso);
  return {
    ok: true,
    skipped: false,
    targetId: row.id,
    platform: row.platform,
    externalPostId: row.external_post_id,
    recordedAt: nowIso,
    metrics,
  };
}

async function syncDueMetrics(db, config, {
  env = process.env,
  meta,
  fetchImpl = fetch,
  limit = 15,
  cooldownMinutes = 60,
  nowIso = nowUtcIso(),
  alertThreshold = 2,
  alertCooldownMs = 12 * 60 * 60_000,
} = {}) {
  const parsedNow = Date.parse(nowIso);
  const nowMs = Number.isFinite(parsedNow) ? parsedNow : Date.now();
  const cutoffMs = nowMs - Math.max(1, Number(cooldownMinutes) || 60) * 60_000;
  const cutoffIso = new Date(cutoffMs).toISOString();

  const candidates = db.prepare(`
    SELECT pt.id, pt.channel_id, c.platform, c.name AS channel_name, c.handle AS channel_handle
    FROM post_targets pt
    JOIN channels c ON c.id = pt.channel_id
    LEFT JOIN post_metrics pm ON pm.target_id = pt.id
    WHERE pt.status = 'published'
      AND pt.publish_mode = 'live'
      AND pt.external_post_id != ''
      AND c.platform IN ('facebook', 'instagram', 'threads')
      AND (pm.recorded_at IS NULL OR pm.recorded_at <= ?)
    ORDER BY COALESCE(pm.recorded_at, pt.published_at, pt.updated_at) ASC
    LIMIT ?
  `).all(cutoffIso, Math.max(1, Math.min(100, Number(limit) || 15)));

  const threshold = Math.max(1, Math.floor(Number(alertThreshold) || 2));
  const healthState = candidates.length ? readInsightsHealthState(db) : {};
  const tgCfg = getTelegramConfig(env);
  let stateDirty = false;
  const results = [];

  for (const cand of candidates) {
    try {
      const res = await syncTargetMetrics(db, config, cand.id, { env, meta, fetchImpl, nowIso });
      if (res.ok && healthState[cand.channel_id]) {
        delete healthState[cand.channel_id];
        stateDirty = true;
      }
      results.push(res);
    } catch (err) {
      const safeError = toSafeInsightsErrorMessage(err);
      const errorCode = err instanceof MetaInsightsError ? err.code : null;
      if (errorCode && ALERTABLE_INSIGHTS_CODES.has(errorCode)) {
        const prev = healthState[cand.channel_id];
        const count = prev && prev.code === errorCode ? (Number(prev.count) || 0) + 1 : 1;
        const entry = {
          code: errorCode,
          count,
          lastError: safeError,
          lastFailedAtMs: nowMs,
          alertedAtMs: prev?.alertedAtMs || 0,
          alertedCode: prev?.alertedCode || '',
        };
        const shouldAlert =
          count >= threshold &&
          (entry.alertedCode !== errorCode || !entry.alertedAtMs || (nowMs - entry.alertedAtMs) >= alertCooldownMs);
        if (shouldAlert) {
          const tgRes = await notifyTelegram(
            tgCfg,
            formatInsightsHealthAlert({
              channelName: cand.channel_name,
              platform: cand.platform,
              handle: cand.channel_handle,
              errorCode,
              errorMessage: safeError,
              consecutiveFailures: count,
            }),
            { fetchImpl }
          );
          if (tgRes?.ok) {
            entry.alertedAtMs = nowMs;
            entry.alertedCode = errorCode;
          }
        }
        healthState[cand.channel_id] = entry;
        stateDirty = true;
      }
      results.push({
        ok: false,
        skipped: false,
        targetId: cand.id,
        channelId: cand.channel_id,
        errorCode,
        error: safeError,
      });
    }
  }

  if (stateDirty) writeInsightsHealthState(db, healthState);
  return results;
}

module.exports = {
  SUPPORTED_PLATFORMS,
  MetaInsightsError,
  toSafeInsightsErrorMessage,
  normalizeMetaMetrics,
  resolveChannelToken,
  fetchMetaMetrics,
  upsertTargetMetrics,
  syncTargetMetrics,
  syncDueMetrics,
};
