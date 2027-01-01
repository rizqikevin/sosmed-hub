'use strict';

const { nowUtcIso } = require('./config');

const SUPPORTED_PLATFORMS = new Set(['facebook', 'instagram', 'threads']);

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
  const views = nonNegInt(m.get('post_video_views') ?? impressions ?? reach);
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

  if (platform === 'instagram') {
    const metrics = 'reach,impressions,views,likes,comments,saved,shares';
    const [insRes, objRes] = await Promise.all([
      fetchImpl(buildGraphUrl(graphBase, `${id}/insights`, { metric: metrics, access_token: token })),
      fetchImpl(buildGraphUrl(graphBase, id, { fields: 'like_count,comments_count,media_type', access_token: token })),
    ]);
    const insightsJson = insRes.ok ? await insRes.json().catch(() => ({})) : null;
    const objectJson = objRes.ok ? await objRes.json().catch(() => ({})) : null;
    if (!insRes.ok && !objRes.ok) {
      const errBody = await insRes.text().catch(() => '');
      throw new Error(`Meta IG insights gagal (${insRes.status}): ${errBody.slice(0, 200)}`);
    }
    return normalizeMetaMetrics('instagram', { insightsJson, objectJson });
  }

  if (platform === 'threads') {
    const metrics = 'views,likes,replies,reposts,quotes';
    const insRes = await fetchImpl(buildGraphUrl(threadsBase, `${id}/insights`, { metric: metrics, access_token: token }));
    if (!insRes.ok) {
      const errBody = await insRes.text().catch(() => '');
      throw new Error(`Threads insights gagal (${insRes.status}): ${errBody.slice(0, 200)}`);
    }
    const insightsJson = await insRes.json().catch(() => ({}));
    return normalizeMetaMetrics('threads', { insightsJson });
  }

  // facebook
  const metrics = 'post_impressions,post_impressions_unique,post_video_views';
  const [insRes, objRes] = await Promise.all([
    fetchImpl(buildGraphUrl(graphBase, `${id}/insights`, { metric: metrics, access_token: token })),
    fetchImpl(buildGraphUrl(graphBase, id, {
      fields: 'shares,reactions.summary(total_count),comments.summary(total_count)',
      access_token: token,
    })),
  ]);
  const insightsJson = insRes.ok ? await insRes.json().catch(() => ({})) : null;
  const objectJson = objRes.ok ? await objRes.json().catch(() => ({})) : null;
  if (!insRes.ok && !objRes.ok) {
    const errBody = await insRes.text().catch(() => '');
    throw new Error(`Meta FB insights gagal (${insRes.status}): ${errBody.slice(0, 200)}`);
  }
  return normalizeMetaMetrics('facebook', { insightsJson, objectJson });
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
  const token = await resolveChannelToken(row, { env, meta: effectiveMeta });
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
} = {}) {
  const cutoffMs = Date.parse(nowIso) - Math.max(1, Number(cooldownMinutes) || 60) * 60_000;
  const cutoffIso = Number.isFinite(cutoffMs) ? new Date(cutoffMs).toISOString() : nowIso;

  const candidates = db.prepare(`
    SELECT pt.id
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

  const results = [];
  for (const cand of candidates) {
    try {
      const res = await syncTargetMetrics(db, config, cand.id, { env, meta, fetchImpl, nowIso });
      results.push(res);
    } catch (err) {
      results.push({
        ok: false,
        skipped: false,
        targetId: cand.id,
        error: String(err?.message || err || 'Gagal sinkronisasi metrik.'),
      });
    }
  }
  return results;
}

module.exports = {
  SUPPORTED_PLATFORMS,
  normalizeMetaMetrics,
  resolveChannelToken,
  fetchMetaMetrics,
  upsertTargetMetrics,
  syncTargetMetrics,
  syncDueMetrics,
};
