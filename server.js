'use strict';

const { createAuth, signedMedia } = require('./lib/auth');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { URL } = require('node:url');

const { getConfig, utcToLocalParts, parseToUtcIso, nowUtcIso } = require('./lib/config');
const { openDatabase, makeId } = require('./lib/db');
const { listPlatforms, getPlatform, validateForPlatform } = require('./lib/platforms');
const { findNextAvailableSlot, processTarget, runDueTick } = require('./lib/scheduler');
const { resolveEffectiveMode } = require('./lib/publishers');
const { validateWebhookUrl } = require('./lib/publishers/webhook');
const {
  saveMediaBuffer,
  deleteMediaAsset,
  resolveSafeMediaPath,
  normalizeBaseUrl,
  getSigningSecret,
  verifyPublicMediaSignature,
  parseByteRange,
} = require('./lib/media');
const { scanReadyBundles, readSafeBundle } = require('./lib/importer');
const { exportWorkspaceJson, exportTargetsCsv, importWorkspaceJson } = require('./lib/export');

const STATIC_MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function sendError(res, status, message, details) {
  const payload = { error: message };
  if (details) payload.details = details;
  sendJson(res, status, payload);
}

function buildRuntimeSummary(config, env = process.env) {
  const pubChk = config.publicBaseUrl
    ? normalizeBaseUrl(config.publicBaseUrl, { requireHttps: true, allowLocal: false })
    : { ok: false };
  const secretConfigured = Boolean(getSigningSecret(env));
  return {
    publicBaseUrlConfigured: pubChk.ok,
    publicBaseUrlOrigin: pubChk.ok ? pubChk.origin : null,
    publicMediaSigned: Boolean(pubChk.ok && secretConfigured),
    webhookSecretConfigured: Boolean(String(env.WEBHOOK_SECRET || '').trim()),
    allowLocalWebhooks: Boolean(config.allowLocalWebhooks),
    metaGraphVersion: config.metaGraphVersion || 'v27.0',
  };
}

function serveMediaFile(req, res, fp, m, { cacheControl = 'private, no-store' } = {}) {
  const stat = fs.statSync(fp);
  const total = stat.size;
  const baseHeaders = {
    'Content-Type': m.mime_type,
    'Accept-Ranges': 'bytes',
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': cacheControl,
  };
  const rangeHeader = req.headers.range;
  if (rangeHeader) {
    const parsed = parseByteRange(rangeHeader, total);
    if (!parsed || parsed.invalid) {
      res.writeHead(416, { ...baseHeaders, 'Content-Range': `bytes */${total}` });
      res.end();
      return;
    }
    const len = parsed.end - parsed.start + 1;
    res.writeHead(206, {
      ...baseHeaders,
      'Content-Range': `bytes ${parsed.start}-${parsed.end}/${total}`,
      'Content-Length': len,
    });
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    fs.createReadStream(fp, { start: parsed.start, end: parsed.end }).pipe(res);
    return;
  }

  res.writeHead(200, { ...baseHeaders, 'Content-Length': total });
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  fs.createReadStream(fp).pipe(res);
}

function readRawBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        const err = new Error(`Ukuran request melebihi batas ${Math.round(maxBytes / (1024 * 1024))} MB.`);
        err.statusCode = 413;
        req.destroy(err);
        reject(err);
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function readJsonBody(req, maxBytes = 2 * 1024 * 1024) {
  const buf = await readRawBody(req, maxBytes);
  if (!buf.length) return {};
  try {
    return JSON.parse(buf.toString('utf8'));
  } catch {
    const err = new Error('JSON body tidak valid.');
    err.statusCode = 400;
    throw err;
  }
}

function formatChannel(db, channel, config, env = process.env) {
  const slots = db
    .prepare('SELECT id, day_of_week, time_hhmm, label, enabled FROM slot_rules WHERE channel_id = ? ORDER BY day_of_week, time_hhmm')
    .all(channel.id);
  const spec = getPlatform(channel.platform) || { label: channel.platform, shortLabel: channel.platform.slice(0, 2).toUpperCase(), color: '#444' };
  const resolved = resolveEffectiveMode(channel, config, env);
  const tokenKey = channel.env_token_key || '';
  const tokenConfigured = Boolean(tokenKey && /^[A-Z0-9_]+$/i.test(tokenKey) && env[tokenKey]);
  const counts = db
    .prepare(
      `SELECT
        SUM(CASE WHEN status='scheduled' THEN 1 ELSE 0 END) AS scheduled,
        SUM(CASE WHEN status='draft' THEN 1 ELSE 0 END) AS draft,
        SUM(CASE WHEN status='published' AND publish_mode='live' THEN 1 ELSE 0 END) AS published,
        SUM(CASE WHEN status='failed' THEN 1 ELSE 0 END) AS failed
       FROM post_targets WHERE channel_id = ?`
    )
    .get(channel.id);
  // INV-08: Never return secret token values!
  return {
    id: channel.id,
    platform: channel.platform,
    platformLabel: spec.label,
    shortLabel: spec.shortLabel,
    color: spec.color,
    softBg: spec.softBg,
    name: channel.name,
    handle: channel.handle,
    brandGroup: channel.brand_group,
    connectionMode: channel.connection_mode,
    effectiveMode: resolved.mode,
    effectiveReason: resolved.reason,
    envTokenKey: tokenKey,
    tokenConfigured: tokenKey === 'META_OAUTH' ? !!config.meta.account(channel) : tokenConfigured,
    accountExternalId: channel.account_external_id,
    webhookUrl: channel.webhook_url,
    dailyCap: channel.daily_cap,
    active: Boolean(channel.active),
    sortOrder: channel.sort_order,
    notes: channel.notes,
    slots: slots.map((s) => ({
      id: s.id,
      dayOfWeek: s.day_of_week,
      timeHhmm: s.time_hhmm,
      label: s.label,
      enabled: Boolean(s.enabled),
    })),
    counts: {
      scheduled: Number(counts?.scheduled || 0),
      draft: Number(counts?.draft || 0),
      published: Number(counts?.published || 0),
      failed: Number(counts?.failed || 0),
    },
  };
}

function hydratePost(db, post, tzOffsetMinutes) {
  const media = db
    .prepare(
      `SELECT m.id, m.original_name, m.mime_type, m.media_kind, m.size_bytes, m.width, m.height, m.duration_sec, m.alt_text
       FROM media_assets m
       JOIN post_media pm ON pm.media_id = m.id
       WHERE pm.post_id = ?
       ORDER BY pm.position ASC`
    )
    .all(post.id)
    .map((m) => ({ ...m, url: `/api/media/${encodeURIComponent(m.id)}/file` }));

  const targets = db
    .prepare(
      `SELECT pt.*, c.platform, c.name AS channel_name, c.handle AS channel_handle,
              COALESCE(pm.views, 0) AS m_views, COALESCE(pm.likes, 0) AS m_likes,
              COALESCE(pm.comments, 0) AS m_comments, COALESCE(pm.saves, 0) AS m_saves,
              COALESCE(pm.shares, 0) AS m_shares, pm.notes AS m_notes, pm.recorded_at AS m_recorded_at
       FROM post_targets pt
       JOIN channels c ON c.id = pt.channel_id
       LEFT JOIN post_metrics pm ON pm.target_id = pt.id
       WHERE pt.post_id = ?
       ORDER BY c.sort_order ASC, pt.created_at ASC`
    )
    .all(post.id)
    .map((t) => {
      const schedLocal = t.scheduled_at ? utcToLocalParts(t.scheduled_at, tzOffsetMinutes) : null;
      const pubLocal = t.published_at ? utcToLocalParts(t.published_at, tzOffsetMinutes) : null;
      const spec = getPlatform(t.platform);
      const effectiveCaption = t.caption_override !== null && t.caption_override !== undefined ? t.caption_override : post.global_caption;
      const effectiveTitle = t.title_override !== null && t.title_override !== undefined ? t.title_override : post.title;
      const effectiveFirstComment =
        t.first_comment_override !== null && t.first_comment_override !== undefined ? t.first_comment_override : post.first_comment;
      const validation = validateForPlatform(t.platform, {
        caption: effectiveCaption,
        title: effectiveTitle,
        firstComment: effectiveFirstComment,
        mediaCount: media.length,
      });
      return {
        id: t.id,
        postId: t.post_id,
        channelId: t.channel_id,
        platform: t.platform,
        platformLabel: spec?.label || t.platform,
        shortLabel: spec?.shortLabel || t.platform.slice(0, 2).toUpperCase(),
        color: spec?.color || '#444',
        softBg: spec?.softBg || '#eee',
        channelName: t.channel_name,
        channelHandle: t.channel_handle,
        captionOverride: t.caption_override,
        titleOverride: t.title_override,
        firstCommentOverride: t.first_comment_override,
        effectiveCaption,
        effectiveTitle,
        effectiveFirstComment,
        status: t.status,
        scheduledAt: t.scheduled_at,
        scheduledLocal: schedLocal,
        publishedAt: t.published_at,
        publishedLocal: pubLocal,
        attempts: t.attempts,
        lastError: t.last_error,
        externalPostId: t.external_post_id,
        publishMode: t.publish_mode,
        validation,
        metrics: {
          views: Number(t.m_views || 0),
          likes: Number(t.m_likes || 0),
          comments: Number(t.m_comments || 0),
          saves: Number(t.m_saves || 0),
          shares: Number(t.m_shares || 0),
          notes: t.m_notes || '',
          recordedAt: t.m_recorded_at || null,
        },
      };
    });

  let tags = [];
  try {
    tags = JSON.parse(post.tags_json || '[]');
  } catch {
    tags = [];
  }

  return {
    id: post.id,
    title: post.title,
    globalCaption: post.global_caption,
    firstComment: post.first_comment,
    pillar: post.pillar,
    tags: Array.isArray(tags) ? tags : [],
    isDemo: Boolean(post.is_demo),
    sourceRef: post.source_ref,
    media,
    targets,
    createdAt: post.created_at,
    updatedAt: post.updated_at,
  };
}

function buildAnalytics(db, config) {
  const statusRows = db.prepare('SELECT status, COUNT(*) AS c FROM post_targets GROUP BY status').all();
  const byStatus = { draft: 0, scheduled: 0, publishing: 0, published: 0, failed: 0 };
  for (const r of statusRows) {
    if (r.status in byStatus) byStatus[r.status] = Number(r.c);
  }

  byStatus.simulated = db.prepare("SELECT COUNT(*) n FROM post_targets WHERE status='published' AND publish_mode='dry_run'").get().n;
  byStatus.forwarded = db.prepare("SELECT COUNT(*) n FROM post_targets WHERE status='published' AND publish_mode='webhook'").get().n;
  byStatus.published -= byStatus.simulated + byStatus.forwarded;
  const platformRows = db
    .prepare(
      `SELECT c.platform,
              COUNT(pt.id) AS total,
              SUM(CASE WHEN pt.status='published' AND pt.publish_mode='live' THEN 1 ELSE 0 END) AS published,
              SUM(CASE WHEN pt.status='scheduled' THEN 1 ELSE 0 END) AS scheduled,
              SUM(CASE WHEN pt.status='draft' THEN 1 ELSE 0 END) AS draft,
              SUM(CASE WHEN pt.status='failed' THEN 1 ELSE 0 END) AS failed,
              COALESCE(SUM(pm.views), 0) AS views,
              COALESCE(SUM(pm.likes), 0) AS likes,
              COALESCE(SUM(pm.comments), 0) AS comments,
              COALESCE(SUM(pm.saves), 0) AS saves,
              COALESCE(SUM(pm.shares), 0) AS shares
       FROM channels c
       LEFT JOIN post_targets pt ON pt.channel_id = c.id
       LEFT JOIN post_metrics pm ON pm.target_id = pt.id
       GROUP BY c.platform
       ORDER BY total DESC, c.platform ASC`
    )
    .all()
    .map((r) => {
      const views = Number(r.views || 0);
      const engagements = Number(r.likes || 0) + Number(r.comments || 0) + Number(r.saves || 0) + Number(r.shares || 0);
      const spec = getPlatform(r.platform);
      return {
        platform: r.platform,
        label: spec?.label || r.platform,
        color: spec?.color || '#444',
        total: Number(r.total || 0),
        published: Number(r.published || 0),
        scheduled: Number(r.scheduled || 0),
        draft: Number(r.draft || 0),
        failed: Number(r.failed || 0),
        views,
        likes: Number(r.likes || 0),
        comments: Number(r.comments || 0),
        saves: Number(r.saves || 0),
        shares: Number(r.shares || 0),
        engagements,
        engagementRate: views > 0 ? Number(((engagements / views) * 100).toFixed(2)) : null,
      };
    });

  // Next 7 days coverage in WIB (computed strictly from DB)
  const todayLocal = utcToLocalParts(new Date(), config.tzOffsetMinutes);
  const next7 = [];
  const allSched = db
    .prepare("SELECT scheduled_at, status FROM post_targets WHERE scheduled_at IS NOT NULL AND status IN ('scheduled','published')")
    .all();
  const countByDate = new Map();
  for (const row of allSched) {
    const lp = utcToLocalParts(row.scheduled_at, config.tzOffsetMinutes);
    if (!lp) continue;
    countByDate.set(lp.dateKey, (countByDate.get(lp.dateKey) || 0) + 1);
  }
  const dayNames = ['Min', 'Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab'];
  for (let i = 0; i < 7; i++) {
    const dt = new Date(Date.UTC(todayLocal.year, todayLocal.month - 1, todayLocal.day + i, 5, 0, 0));
    const lp = utcToLocalParts(dt, config.tzOffsetMinutes);
    next7.push({
      dateKey: lp.dateKey,
      label: `${dayNames[lp.dow]} ${lp.day}`,
      count: countByDate.get(lp.dateKey) || 0,
    });
  }

  const demoCount = db.prepare('SELECT COUNT(*) AS c FROM posts WHERE is_demo = 1').get().c;
  const totals = platformRows.reduce(
    (acc, r) => ({
      views: acc.views + r.views,
      engagements: acc.engagements + r.engagements,
    }),
    { views: 0, engagements: 0 }
  );

  return {
    byStatus,
    byPlatform: platformRows,
    next7Days: next7,
    demoPostCount: Number(demoCount || 0),
    mediaCount: Number(db.prepare('SELECT COUNT(*) AS c FROM media_assets').get().c),
    channelCount: Number(db.prepare('SELECT COUNT(*) AS c FROM channels WHERE active = 1').get().c),
    totalViews: totals.views,
    totalEngagements: totals.engagements,
    overallEngagementRate: totals.views > 0 ? Number(((totals.engagements / totals.views) * 100).toFixed(2)) : null,
  };
}

function loadDemoDrafts(db, config) {
  const existing = db.prepare('SELECT COUNT(*) AS c FROM posts WHERE is_demo = 1').get().c;
  if (existing > 0) return { alreadyLoaded: true, created: 0 };

  const channels = db.prepare('SELECT * FROM channels WHERE active = 1 ORDER BY sort_order').all();
  if (!channels.length) return { alreadyLoaded: false, created: 0 };

  const byPlat = {};
  for (const c of channels) {
    if (!byPlat[c.platform]) byPlat[c.platform] = c;
  }
  const pick = (plat) => byPlat[plat] || channels[0];

  const today = utcToLocalParts(new Date(), config.tzOffsetMinutes);
  const offsetIso = (days, hhmm) => {
    const [hh, mm] = hhmm.split(':').map(Number);
    return new Date(Date.UTC(today.year, today.month - 1, today.day + days, hh, mm, 0) - config.tzOffsetMinutes * 60_000).toISOString();
  };

  const samples = [
    {
      title: '[CONTOH] Bongkar Mitos Fast Charging Malam Hari',
      pillar: 'Edukasi Teknologi',
      caption: 'Apakah mengecas laptop semalaman benar-benar merusak baterai?\n\n① Chip BMS modern memutus arus saat baterai 100%.\n② Yang mempercepat degradasi justru panas berlebih di atas 40 C.\n③ Mode conservation 80% ideal bila sering dicolok di meja.\n\nSimpan biar tidak bingung lagi. #EdukasiTech #TipsLaptop #Teknologi',
      firstComment: 'Kalau laptop kamu biasanya dicolok terus atau cabut-pasang?',
      targets: [
        { channel: pick('instagram'), status: 'scheduled', at: offsetIso(1, '19:00') },
        { channel: pick('facebook'), status: 'scheduled', at: offsetIso(2, '12:00') },
      ],
    },
    {
      title: '[CONTOH] Stok ThinkPad Bekas Bisnis Siap COD',
      pillar: 'Promosi Unit',
      caption: 'Cari laptop kerja ringan untuk kuliah dan remote?\n\nCek unit grade bisnis (baterai teruji, keyboard empuk, layar jernih). Bisa cek fisik langsung sebelum deal.\n\nKetik "LIST" di komentar atau kirim pesan untuk katalog terbaru. #ThinkPad #LaptopBekas #Serang',
      firstComment: 'Tersedia opsi COD area lokal dengan cek unit langsung.',
      targets: [
        { channel: pick('threads'), status: 'draft', at: null },
        { channel: pick('facebook'), status: 'scheduled', at: offsetIso(3, '19:30') },
      ],
    },
    {
      title: '[CONTOH] Kenapa Kartu RFID Bisa Dibaca Tanpa Baterai?',
      pillar: 'Edutech Shorts',
      caption: 'Kok kartu tol dan akses kantor bisa langsung terbaca padahal tidak punya baterai?\n\nAntena di dalam kartu menangkap gelombang elektromagnetik dari reader (induksi magnetik), lalu memantulkan ID uniknya dalam hitungan milidetik.\n\n#RFID #TeknikElektro #Edutech',
      firstComment: '',
      targets: [
        { channel: pick('tiktok'), status: 'scheduled', at: offsetIso(1, '20:00') },
        { channel: pick('youtube'), status: 'draft', at: null, titleOverride: 'Cara Kerja Kartu RFID Tanpa Baterai (30 Detik)' },
      ],
    },
  ];

  const now = nowUtcIso();
  const insPost = db.prepare(`
    INSERT INTO posts (id, title, global_caption, first_comment, pillar, tags_json, is_demo, source_ref, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, 1, 'demo_seed', ?, ?)
  `);
  const insTarget = db.prepare(`
    INSERT INTO post_targets (id, post_id, channel_id, caption_override, title_override, first_comment_override, status, scheduled_at, idempotency_key, publish_mode, created_at, updated_at)
    VALUES (?, ?, ?, NULL, ?, NULL, ?, ?, ?, 'dry_run', ?, ?)
  `);

  db.exec('BEGIN');
  try {
    let created = 0;
    for (const s of samples) {
      const pid = makeId('post');
      insPost.run(pid, s.title, s.caption, s.firstComment, s.pillar, JSON.stringify(['contoh']), now, now);
      for (const t of s.targets) {
        const tid = makeId('tgt');
        insTarget.run(tid, pid, t.channel.id, t.titleOverride ?? null, t.status, t.at, makeId('idem'), now, now);
      }
      created++;
    }
    db.exec('COMMIT');
    return { alreadyLoaded: false, created };
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

function createApp(overrides = {}) {
  const config = getConfig(overrides);
  const { GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, META_VAULT_KEY, META_APP_ID, META_APP_SECRET, THREADS_APP_ID, THREADS_APP_SECRET, META_CONFIG_ID, ...env } = overrides.env || process.env;
  const db = openDatabase(config);
  const meta = require('./lib/meta-connect').metaConnect(db, config, {
    META_VAULT_KEY, META_APP_ID, META_APP_SECRET, THREADS_APP_ID, THREADS_APP_SECRET, META_CONFIG_ID
  }, overrides.metaFetch);
  config.meta = meta;

  async function handleApi(req, res, urlObj) {
    const pathname = urlObj.pathname;
    const method = req.method || 'GET';

    if (pathname.startsWith('/api/meta/') || pathname.startsWith('/auth/meta/')) {
      return meta.route(req, res, urlObj, readJsonBody, sendJson);
    }
    // GET /api/health
    if (method === 'GET' && pathname === '/api/health') {
      return sendJson(res, 200, {
        ok: true,
        tzLabel: config.tzLabel,
        tzOffsetMinutes: config.tzOffsetMinutes,
        livePublishEnabled: config.livePublishEnabled,
        runtime: buildRuntimeSummary(config, env),
        nowUtc: nowUtcIso(),
        nowLocal: utcToLocalParts(new Date(), config.tzOffsetMinutes),
        counts: {
          channels: db.prepare('SELECT COUNT(*) AS c FROM channels').get().c,
          posts: db.prepare('SELECT COUNT(*) AS c FROM posts').get().c,
          targets: db.prepare('SELECT COUNT(*) AS c FROM post_targets').get().c,
          media: db.prepare('SELECT COUNT(*) AS c FROM media_assets').get().c,
        },
      });
    }

    // GET /api/bootstrap
    if (method === 'GET' && pathname === '/api/bootstrap') {
      const channels = db
        .prepare('SELECT * FROM channels ORDER BY sort_order ASC, created_at ASC')
        .all()
        .map((c) => formatChannel(db, c, config, env));
      return sendJson(res, 200, {
        tzLabel: config.tzLabel,
        tzOffsetMinutes: config.tzOffsetMinutes,
        livePublishEnabled: config.livePublishEnabled,
        runtime: buildRuntimeSummary(config, env),
        importBaseDir: config.importBaseDir,
        nowLocal: utcToLocalParts(new Date(), config.tzOffsetMinutes),
        meta: meta.status(),
        platforms: listPlatforms(),
        channels,
        analytics: buildAnalytics(db, config),
      });
    }

    // CHANNELS
    if (method === 'GET' && pathname === '/api/channels') {
      const channels = db
        .prepare('SELECT * FROM channels ORDER BY sort_order ASC, created_at ASC')
        .all()
        .map((c) => formatChannel(db, c, config, env));
      return sendJson(res, 200, { channels });
    }

    if (method === 'POST' && pathname === '/api/channels') {
      const body = await readJsonBody(req);
      const spec = getPlatform(body.platform);
      if (!spec) return sendError(res, 400, 'Platform tidak valid.');
      const name = String(body.name || '').trim();
      if (!name) return sendError(res, 400, 'Nama channel wajib diisi.');
      const connMode = ['dry_run', 'live', 'webhook'].includes(body.connectionMode) ? body.connectionMode : 'dry_run';
      const webhookUrl = String(body.webhookUrl || '').trim();
      if (connMode === 'webhook' && webhookUrl) {
        const chk = validateWebhookUrl(webhookUrl, { allowLocal: config.allowLocalWebhooks });
        if (!chk.ok) return sendError(res, 400, chk.error);
      }
      const envTokenKey = String(body.envTokenKey || '').trim();
      if (envTokenKey && !/^[A-Z0-9_]+$/i.test(envTokenKey)) {
        return sendError(res, 400, 'Nama environment variable hanya boleh huruf, angka, dan underscore.');
      }
      const dailyCap = Math.max(1, Math.min(25, Number(body.dailyCap) || 3));
      const id = makeId('ch');
      const now = nowUtcIso();
      const maxOrder = db.prepare('SELECT COALESCE(MAX(sort_order), -1) AS m FROM channels').get().m;
      db.prepare(`
        INSERT INTO channels (id, platform, name, handle, brand_group, connection_mode, env_token_key, account_external_id, webhook_url, daily_cap, active, sort_order, notes, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)
      `).run(
        id,
        spec.id,
        name.slice(0, 80),
        String(body.handle || '').trim().slice(0, 80),
        String(body.brandGroup || 'Utama').trim().slice(0, 60),
        connMode,
        envTokenKey,
        String(body.accountExternalId || '').trim().slice(0, 120),
        webhookUrl,
        dailyCap,
        Number(maxOrder) + 1,
        String(body.notes || '').slice(0, 400),
        now,
        now
      );
      const created = db.prepare('SELECT * FROM channels WHERE id = ?').get(id);
      return sendJson(res, 201, { channel: formatChannel(db, created, config, env) });
    }

    const chMatch = pathname.match(/^\/api\/channels\/([a-zA-Z0-9_-]+)$/);
    if (chMatch) {
      const chId = chMatch[1];
      const existing = db.prepare('SELECT * FROM channels WHERE id = ?').get(chId);
      if (!existing) return sendError(res, 404, 'Channel tidak ditemukan.');

      if (method === 'PUT') {
        const body = await readJsonBody(req);
        const connMode = ['dry_run', 'live', 'webhook'].includes(body.connectionMode)
          ? body.connectionMode
          : existing.connection_mode;
        const webhookUrl = body.webhookUrl !== undefined ? String(body.webhookUrl || '').trim() : existing.webhook_url;
        if (connMode === 'webhook' && webhookUrl) {
          const chk = validateWebhookUrl(webhookUrl, { allowLocal: config.allowLocalWebhooks });
          if (!chk.ok) return sendError(res, 400, chk.error);
        }
        const envTokenKey = body.envTokenKey !== undefined ? String(body.envTokenKey || '').trim() : existing.env_token_key;
        if (envTokenKey && !/^[A-Z0-9_]+$/i.test(envTokenKey)) {
          return sendError(res, 400, 'Nama environment variable tidak valid.');
        }
        if (existing.env_token_key === 'META_OAUTH' &&
            (envTokenKey !== existing.env_token_key || connMode !== existing.connection_mode ||
            (body.accountExternalId !== undefined && body.accountExternalId !== existing.account_external_id))) {
          return sendError(res, 400, 'Gunakan Hubungkan Meta untuk mengubah koneksi OAuth.');
        }
        const name = body.name !== undefined ? String(body.name).trim() : existing.name;
        if (!name) return sendError(res, 400, 'Nama channel wajib diisi.');
        db.prepare(`
          UPDATE channels
          SET name = ?, handle = ?, brand_group = ?, connection_mode = ?, env_token_key = ?,
              account_external_id = ?, webhook_url = ?, daily_cap = ?, active = ?, notes = ?, updated_at = ?
          WHERE id = ?
        `).run(
          name.slice(0, 80),
          body.handle !== undefined ? String(body.handle).trim().slice(0, 80) : existing.handle,
          body.brandGroup !== undefined ? String(body.brandGroup).trim().slice(0, 60) : existing.brand_group,
          connMode,
          envTokenKey,
          body.accountExternalId !== undefined ? String(body.accountExternalId).trim().slice(0, 120) : existing.account_external_id,
          webhookUrl,
          body.dailyCap !== undefined ? Math.max(1, Math.min(25, Number(body.dailyCap) || 3)) : existing.daily_cap,
          body.active !== undefined ? (body.active ? 1 : 0) : existing.active,
          body.notes !== undefined ? String(body.notes).slice(0, 400) : existing.notes,
          nowUtcIso(),
          chId
        );
        const updated = db.prepare('SELECT * FROM channels WHERE id = ?').get(chId);
        return sendJson(res, 200, { channel: formatChannel(db, updated, config, env) });
      }

      if (method === 'DELETE') {
        db.prepare('DELETE FROM channels WHERE id = ?').run(chId);
        db.prepare('DELETE FROM meta_vault WHERE slot=?').run('channel:'+chId);
        return sendJson(res, 200, { deleted: true });
      }
    }

    // CHANNEL SLOTS
    const slotAddMatch = pathname.match(/^\/api\/channels\/([a-zA-Z0-9_-]+)\/slots$/);
    if (method === 'POST' && slotAddMatch) {
      const chId = slotAddMatch[1];
      if (!db.prepare('SELECT id FROM channels WHERE id = ?').get(chId)) return sendError(res, 404, 'Channel tidak ditemukan.');
      const body = await readJsonBody(req);
      const dow = Number(body.dayOfWeek);
      const hhmm = String(body.timeHhmm || '').trim();
      if (!Number.isInteger(dow) || dow < 0 || dow > 6) return sendError(res, 400, 'Hari tidak valid (0=Minggu .. 6=Sabtu).');
      if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(hhmm)) return sendError(res, 400, 'Format jam wajib HH:mm (contoh 19:00).');
      const id = makeId('sl');
      try {
        db.prepare('INSERT INTO slot_rules (id, channel_id, day_of_week, time_hhmm, label, enabled) VALUES (?, ?, ?, ?, ?, 1)').run(
          id,
          chId,
          dow,
          hhmm,
          String(body.label || '').slice(0, 50)
        );
      } catch (err) {
        if (String(err.message).includes('UNIQUE')) {
          return sendError(res, 409, 'Slot pada hari dan jam tersebut sudah ada.');
        }
        throw err;
      }
      return sendJson(res, 201, { slot: { id, dayOfWeek: dow, timeHhmm: hhmm, label: String(body.label || ''), enabled: true } });
    }

    const slotDelMatch = pathname.match(/^\/api\/slots\/([a-zA-Z0-9_-]+)$/);
    if (method === 'DELETE' && slotDelMatch) {
      db.prepare('DELETE FROM slot_rules WHERE id = ?').run(slotDelMatch[1]);
      return sendJson(res, 200, { deleted: true });
    }

    const nextSlotMatch = pathname.match(/^\/api\/channels\/([a-zA-Z0-9_-]+)\/next-slot$/);
    if (method === 'GET' && nextSlotMatch) {
      const chId = nextSlotMatch[1];
      const slot = findNextAvailableSlot(db, chId, config.tzOffsetMinutes, urlObj.searchParams.get('after') || nowUtcIso());
      if (!slot) return sendError(res, 404, 'Tidak ada slot aktif tersedia untuk channel ini dalam 60 hari ke depan.');
      return sendJson(res, 200, { slot });
    }

    // POSTS
    if (method === 'GET' && pathname === '/api/posts') {
      const statusFilter = urlObj.searchParams.get('status') || '';
      const channelFilter = urlObj.searchParams.get('channelId') || '';
      const platformFilter = urlObj.searchParams.get('platform') || '';
      const search = (urlObj.searchParams.get('q') || '').trim().toLowerCase();

      const rows = db.prepare('SELECT * FROM posts ORDER BY created_at DESC').all();
      let posts = rows.map((p) => hydratePost(db, p, config.tzOffsetMinutes));
      if (search) {
        posts = posts.filter(
          (p) =>
            p.title.toLowerCase().includes(search) ||
            p.globalCaption.toLowerCase().includes(search) ||
            p.pillar.toLowerCase().includes(search) ||
            p.targets.some((t) => (t.effectiveCaption || '').toLowerCase().includes(search))
        );
      }
      if (statusFilter && statusFilter !== 'all') {
        posts = posts.filter((p) => p.targets.some((t) => t.status === statusFilter));
      }
      if (channelFilter && channelFilter !== 'all') {
        posts = posts.filter((p) => p.targets.some((t) => t.channelId === channelFilter));
      }
      if (platformFilter && platformFilter !== 'all') {
        posts = posts.filter((p) => p.targets.some((t) => t.platform === platformFilter));
      }
      return sendJson(res, 200, { posts });
    }

    if (method === 'POST' && pathname === '/api/posts') {
      const body = await readJsonBody(req);
      const targetsInput = Array.isArray(body.targets) ? body.targets : [];
      if (!targetsInput.length) return sendError(res, 400, 'Pilih minimal 1 akun/channel tujuan.');

      const title = String(body.title || '').trim().slice(0, 180);
      const globalCaption = String(body.globalCaption || '');
      const firstComment = String(body.firstComment || '');
      const pillar = String(body.pillar || 'Umum').trim().slice(0, 60) || 'Umum';
      const tags = Array.isArray(body.tags) ? body.tags.map((t) => String(t).trim()).filter(Boolean).slice(0, 12) : [];
      const mediaIds = Array.isArray(body.mediaIds) ? [...new Set(body.mediaIds.map(String))] : [];
      const action = ['draft', 'schedule', 'next_slot', 'publish_now'].includes(body.action) ? body.action : 'draft';

      // Verify all media exist
      for (const mid of mediaIds) {
        if (!db.prepare('SELECT id FROM media_assets WHERE id = ?').get(mid)) {
          return sendError(res, 400, `Media tidak ditemukan: ${mid}`);
        }
      }

      // Validate targets & platform constraints (INV-04)
      const preparedTargets = [];
      const validationErrors = [];
      for (const ti of targetsInput) {
        const ch = db.prepare('SELECT * FROM channels WHERE id = ?').get(String(ti.channelId || ''));
        if (!ch) return sendError(res, 400, `Channel tidak ditemukan: ${ti.channelId}`);
        if (action !== 'draft' && (!ch.active || (ch.connection_mode === 'live' && resolveEffectiveMode(ch,config,env).mode !== 'live'))) {
          return sendError(res,400,'Hubungkan akun aktif terlebih dahulu: '+ch.name);
        }
        const captionOverride = ti.captionOverride !== undefined && ti.captionOverride !== null && ti.captionOverride !== '' ? String(ti.captionOverride) : null;
        const titleOverride = ti.titleOverride !== undefined && ti.titleOverride !== null && ti.titleOverride !== '' ? String(ti.titleOverride) : null;
        const fcOverride = ti.firstCommentOverride !== undefined && ti.firstCommentOverride !== null && ti.firstCommentOverride !== '' ? String(ti.firstCommentOverride) : null;

        const val = validateForPlatform(ch.platform, {
          caption: captionOverride ?? globalCaption,
          title: titleOverride ?? title,
          firstComment: fcOverride ?? firstComment,
          mediaCount: mediaIds.length,
        });
        if (val.errors.length) {
          validationErrors.push(...val.errors);
        }

        let scheduledAt = null;
        let status = 'draft';
        if (action === 'schedule') {
          const rawDt = ti.scheduledLocal || ti.scheduledAt || body.scheduledLocal || body.scheduledAt;
          scheduledAt = parseToUtcIso(rawDt, config.tzOffsetMinutes);
          if (!scheduledAt) {
            return sendError(res, 400, `Waktu jadwal tidak valid (${config.tzLabel}): ${rawDt || '(kosong)'}`);
          }
          status = 'scheduled';
        } else if (action === 'next_slot') {
          const slot = findNextAvailableSlot(db, ch.id, config.tzOffsetMinutes, nowUtcIso());
          if (!slot) {
            return sendError(res, 400, `Channel ${ch.name} belum memiliki slot jadwal aktif.`);
          }
          scheduledAt = slot.utcIso;
          status = 'scheduled';
        } else if (action === 'publish_now') {
          scheduledAt = nowUtcIso();
          status = 'scheduled';
        }

        preparedTargets.push({
          id: makeId('tgt'),
          channelId: ch.id,
          captionOverride,
          titleOverride,
          fcOverride,
          status,
          scheduledAt,
        });
      }

      if (validationErrors.length) {
        return sendError(res, 400, 'Validasi konten gagal.', validationErrors);
      }

      const postId = makeId('post');
      const now = nowUtcIso();
      db.exec('BEGIN');
      try {
        db.prepare(`
          INSERT INTO posts (id, title, global_caption, first_comment, pillar, tags_json, is_demo, source_ref, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?)
        `).run(postId, title, globalCaption, firstComment, pillar, JSON.stringify(tags), String(body.sourceRef || ''), now, now);

        mediaIds.forEach((mid, idx) => {
          db.prepare('INSERT INTO post_media (post_id, media_id, position) VALUES (?, ?, ?)').run(postId, mid, idx);
        });

        const insT = db.prepare(`
          INSERT INTO post_targets (id, post_id, channel_id, caption_override, title_override, first_comment_override, status, scheduled_at, idempotency_key, publish_mode, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'dry_run', ?, ?)
        `);
        for (const pt of preparedTargets) {
          insT.run(pt.id, postId, pt.channelId, pt.captionOverride, pt.titleOverride, pt.fcOverride, pt.status, pt.scheduledAt, makeId('idem'), now, now);
        }
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }

      // Execute immediately if publish_now
      const publishResults = [];
      if (action === 'publish_now') {
        for (const pt of preparedTargets) {
          publishResults.push(await processTarget(db, config, pt.id, { env, fetchImpl: overrides.fetchImpl }));
        }
      }

      const created = hydratePost(db, db.prepare('SELECT * FROM posts WHERE id = ?').get(postId), config.tzOffsetMinutes);
      return sendJson(res, 201, { post: created, publishResults });
    }

    const postDupMatch = pathname.match(/^\/api\/posts\/([a-zA-Z0-9_-]+)\/duplicate$/);
    if (method === 'POST' && postDupMatch) {
      const src = db.prepare('SELECT * FROM posts WHERE id = ?').get(postDupMatch[1]);
      if (!src) return sendError(res, 404, 'Post tidak ditemukan.');
      const srcMedia = db.prepare('SELECT media_id, position FROM post_media WHERE post_id = ?').all(src.id);
      const srcTargets = db.prepare('SELECT * FROM post_targets WHERE post_id = ?').all(src.id);
      const newPostId = makeId('post');
      const now = nowUtcIso();
      db.exec('BEGIN');
      try {
        db.prepare(`
          INSERT INTO posts (id, title, global_caption, first_comment, pillar, tags_json, is_demo, source_ref, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(newPostId, src.title ? `${src.title} (Salinan)` : 'Salinan Draft', src.global_caption, src.first_comment, src.pillar, src.tags_json, src.is_demo, src.source_ref, now, now);
        for (const m of srcMedia) {
          db.prepare('INSERT INTO post_media (post_id, media_id, position) VALUES (?, ?, ?)').run(newPostId, m.media_id, m.position);
        }
        for (const t of srcTargets) {
          db.prepare(`
            INSERT INTO post_targets (id, post_id, channel_id, caption_override, title_override, first_comment_override, status, scheduled_at, idempotency_key, publish_mode, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, 'draft', NULL, ?, 'dry_run', ?, ?)
          `).run(makeId('tgt'), newPostId, t.channel_id, t.caption_override, t.title_override, t.first_comment_override, makeId('idem'), now, now);
        }
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
      return sendJson(res, 201, { post: hydratePost(db, db.prepare('SELECT * FROM posts WHERE id = ?').get(newPostId), config.tzOffsetMinutes) });
    }

    const postMatch = pathname.match(/^\/api\/posts\/([a-zA-Z0-9_-]+)$/);
    if (postMatch) {
      const postId = postMatch[1];
      const existing = db.prepare('SELECT * FROM posts WHERE id = ?').get(postId);
      if (!existing) return sendError(res, 404, 'Post tidak ditemukan.');

      if (method === 'GET') {
        return sendJson(res, 200, { post: hydratePost(db, existing, config.tzOffsetMinutes) });
      }

      if (method === 'PUT') {
        const body = await readJsonBody(req);
        const title = body.title !== undefined ? String(body.title).trim().slice(0, 180) : existing.title;
        const globalCaption = body.globalCaption !== undefined ? String(body.globalCaption) : existing.global_caption;
        const firstComment = body.firstComment !== undefined ? String(body.firstComment) : existing.first_comment;
        const pillar = body.pillar !== undefined ? String(body.pillar).trim().slice(0, 60) || 'Umum' : existing.pillar;
        const tagsJson = Array.isArray(body.tags) ? JSON.stringify(body.tags.map(String).slice(0, 12)) : existing.tags_json;
        const mediaIds = Array.isArray(body.mediaIds) ? [...new Set(body.mediaIds.map(String))] : null;
        const targetsInput = Array.isArray(body.targets) ? body.targets : null;
        const now = nowUtcIso();

        const effectiveMediaCount = mediaIds
          ? mediaIds.length
          : db.prepare('SELECT COUNT(*) AS c FROM post_media WHERE post_id = ?').get(postId).c;

        if (targetsInput) {
          const errs = [];
          for (const ti of targetsInput) {
            const ch = db.prepare('SELECT * FROM channels WHERE id = ?').get(String(ti.channelId || ''));
            if (!ch) return sendError(res, 400, `Channel tidak ditemukan: ${ti.channelId}`);
            const cap = ti.captionOverride !== undefined && ti.captionOverride !== null && ti.captionOverride !== '' ? String(ti.captionOverride) : globalCaption;
            const tit = ti.titleOverride !== undefined && ti.titleOverride !== null && ti.titleOverride !== '' ? String(ti.titleOverride) : title;
            const fc = ti.firstCommentOverride !== undefined && ti.firstCommentOverride !== null && ti.firstCommentOverride !== '' ? String(ti.firstCommentOverride) : firstComment;
            const val = validateForPlatform(ch.platform, { caption: cap, title: tit, firstComment: fc, mediaCount: effectiveMediaCount });
            if (val.errors.length) errs.push(...val.errors);
          }
          if (errs.length) return sendError(res, 400, 'Validasi konten gagal.', errs);
        }

        db.exec('BEGIN');
        try {
          db.prepare('UPDATE posts SET title = ?, global_caption = ?, first_comment = ?, pillar = ?, tags_json = ?, updated_at = ? WHERE id = ?').run(
            title,
            globalCaption,
            firstComment,
            pillar,
            tagsJson,
            now,
            postId
          );

          if (mediaIds) {
            db.prepare('DELETE FROM post_media WHERE post_id = ?').run(postId);
            mediaIds.forEach((mid, idx) => {
              if (db.prepare('SELECT id FROM media_assets WHERE id = ?').get(mid)) {
                db.prepare('INSERT INTO post_media (post_id, media_id, position) VALUES (?, ?, ?)').run(postId, mid, idx);
              }
            });
          }

          if (targetsInput) {
            for (const ti of targetsInput) {
              if (ti.id) {
                const cur = db.prepare('SELECT * FROM post_targets WHERE id = ? AND post_id = ?').get(String(ti.id), postId);
                if (cur && cur.status !== 'published') {
                  let nextSched = cur.scheduled_at;
                  let nextStatus = cur.status;
                  if (ti.scheduledLocal || ti.scheduledAt) {
                    const parsed = parseToUtcIso(ti.scheduledLocal || ti.scheduledAt, config.tzOffsetMinutes);
                    if (!parsed) throw Object.assign(new Error('Waktu jadwal tidak valid.'), { statusCode: 400 });
                    nextSched = parsed;
                    if (ti.status === 'scheduled' || cur.status === 'draft') nextStatus = 'scheduled';
                  }
                  if (['draft', 'scheduled'].includes(ti.status)) {
                    nextStatus = ti.status;
                    if (nextStatus === 'draft' && ti.clearSchedule) nextSched = null;
                  }
                  db.prepare(`
                    UPDATE post_targets
                    SET caption_override = ?, title_override = ?, first_comment_override = ?,
                        status = ?, scheduled_at = ?, updated_at = ?
                    WHERE id = ?
                  `).run(
                    ti.captionOverride === '' ? null : ti.captionOverride ?? cur.caption_override,
                    ti.titleOverride === '' ? null : ti.titleOverride ?? cur.title_override,
                    ti.firstCommentOverride === '' ? null : ti.firstCommentOverride ?? cur.first_comment_override,
                    nextStatus,
                    nextSched,
                    now,
                    cur.id
                  );
                }
              } else if (ti.channelId) {
                let sched = null;
                let st = 'draft';
                if (ti.scheduledLocal || ti.scheduledAt) {
                  sched = parseToUtcIso(ti.scheduledLocal || ti.scheduledAt, config.tzOffsetMinutes);
                  if (sched) st = 'scheduled';
                }
                db.prepare(`
                  INSERT INTO post_targets (id, post_id, channel_id, caption_override, title_override, first_comment_override, status, scheduled_at, idempotency_key, publish_mode, created_at, updated_at)
                  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'dry_run', ?, ?)
                `).run(
                  makeId('tgt'),
                  postId,
                  String(ti.channelId),
                  ti.captionOverride ? String(ti.captionOverride) : null,
                  ti.titleOverride ? String(ti.titleOverride) : null,
                  ti.firstCommentOverride ? String(ti.firstCommentOverride) : null,
                  st,
                  sched,
                  makeId('idem'),
                  now,
                  now
                );
              }
            }
          }
          db.exec('COMMIT');
        } catch (err) {
          db.exec('ROLLBACK');
          throw err;
        }
        return sendJson(res, 200, { post: hydratePost(db, db.prepare('SELECT * FROM posts WHERE id = ?').get(postId), config.tzOffsetMinutes) });
      }

      if (method === 'DELETE') {
        db.prepare('DELETE FROM posts WHERE id = ?').run(postId);
        return sendJson(res, 200, { deleted: true });
      }
    }

    // TARGET ACTIONS
    const tgtRescheduleMatch = pathname.match(/^\/api\/targets\/([a-zA-Z0-9_-]+)\/reschedule$/);
    if (method === 'PUT' && tgtRescheduleMatch) {
      const targetId = tgtRescheduleMatch[1];
      const tgt = db.prepare('SELECT * FROM post_targets WHERE id = ?').get(targetId);
      if (!tgt) return sendError(res, 404, 'Target tidak ditemukan.');
      if (tgt.status === 'published' || tgt.status === 'publishing') {
        return sendError(res, 409, 'Target yang sudah terbit atau sedang diproses tidak bisa dijadwal ulang.');
      }
      const body = await readJsonBody(req);
      let newUtc = null;
      if (body.dateKey) {
        // Keep existing local time if only dragging to another day on calendar
        const curLocal = tgt.scheduled_at ? utcToLocalParts(tgt.scheduled_at, config.tzOffsetMinutes) : null;
        const hhmm = body.timeHhmm || curLocal?.timeKey || '19:00';
        newUtc = parseToUtcIso(`${body.dateKey}T${hhmm}`, config.tzOffsetMinutes);
      } else {
        newUtc = parseToUtcIso(body.scheduledLocal || body.scheduledAt, config.tzOffsetMinutes);
      }
      if (!newUtc) return sendError(res, 400, 'Tanggal/waktu jadwal tidak valid.');
      db.prepare("UPDATE post_targets SET scheduled_at = ?, status = 'scheduled', last_error = '', updated_at = ? WHERE id = ?").run(
        newUtc,
        nowUtcIso(),
        targetId
      );
      return sendJson(res, 200, {
        targetId,
        status: 'scheduled',
        scheduledAt: newUtc,
        scheduledLocal: utcToLocalParts(newUtc, config.tzOffsetMinutes),
      });
    }

    const tgtNextSlotMatch = pathname.match(/^\/api\/targets\/([a-zA-Z0-9_-]+)\/next-slot$/);
    if (method === 'POST' && tgtNextSlotMatch) {
      const targetId = tgtNextSlotMatch[1];
      const tgt = db.prepare('SELECT * FROM post_targets WHERE id = ?').get(targetId);
      if (!tgt) return sendError(res, 404, 'Target tidak ditemukan.');
      if (tgt.status === 'published') return sendError(res, 409, 'Target sudah terbit.');
      const slot = findNextAvailableSlot(db, tgt.channel_id, config.tzOffsetMinutes, nowUtcIso());
      if (!slot) return sendError(res, 400, 'Belum ada slot aktif untuk channel ini.');
      db.prepare("UPDATE post_targets SET scheduled_at = ?, status = 'scheduled', last_error = '', updated_at = ? WHERE id = ?").run(
        slot.utcIso,
        nowUtcIso(),
        targetId
      );
      return sendJson(res, 200, { targetId, scheduledAt: slot.utcIso, scheduledLocal: slot.localParts });
    }

    const tgtPubMatch = pathname.match(/^\/api\/targets\/([a-zA-Z0-9_-]+)\/publish-now$/);
    if (method === 'POST' && tgtPubMatch) {
      const result = await processTarget(db, config, tgtPubMatch[1], {
        env,
        fetchImpl: overrides.fetchImpl,
        forceFromDraft: true,
      });
      if (!result.claimed) return sendError(res, 409, result.reason);
      return sendJson(res, result.ok ? 200 : 502, result);
    }

    const tgtRetryMatch = pathname.match(/^\/api\/targets\/([a-zA-Z0-9_-]+)\/retry$/);
    if (method === 'POST' && tgtRetryMatch) {
      const tgt = db.prepare('SELECT * FROM post_targets WHERE id = ?').get(tgtRetryMatch[1]);
      if (!tgt) return sendError(res, 404, 'Target tidak ditemukan.');
      if (tgt.status !== 'failed') return sendError(res, 409, 'Hanya target gagal yang bisa diulang.');
      const newAt = nowUtcIso();
      db.prepare("UPDATE post_targets SET status = 'scheduled', scheduled_at = ?, last_error = '', updated_at = ? WHERE id = ?").run(
        newAt,
        newAt,
        tgt.id
      );
      const out = await processTarget(db, config, tgt.id, { env, fetchImpl: overrides.fetchImpl });
      return sendJson(res, out.ok ? 200 : 502, out);
    }

    const tgtMetricsMatch = pathname.match(/^\/api\/targets\/([a-zA-Z0-9_-]+)\/metrics$/);
    if (method === 'PUT' && tgtMetricsMatch) {
      const targetId = tgtMetricsMatch[1];
      if (!db.prepare('SELECT id FROM post_targets WHERE id = ?').get(targetId)) return sendError(res, 404, 'Target tidak ditemukan.');
      const body = await readJsonBody(req);
      const nonNegInt = (v) => Math.max(0, Math.floor(Number(v) || 0));
      const now = nowUtcIso();
      db.prepare(`
        INSERT INTO post_metrics (target_id, views, likes, comments, saves, shares, notes, recorded_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(target_id) DO UPDATE SET
          views=excluded.views, likes=excluded.likes, comments=excluded.comments,
          saves=excluded.saves, shares=excluded.shares, notes=excluded.notes, recorded_at=excluded.recorded_at
      `).run(
        targetId,
        nonNegInt(body.views),
        nonNegInt(body.likes),
        nonNegInt(body.comments),
        nonNegInt(body.saves),
        nonNegInt(body.shares),
        String(body.notes || '').slice(0, 300),
        now
      );
      return sendJson(res, 200, { saved: true, recordedAt: now });
    }

    const tgtDelMatch = pathname.match(/^\/api\/targets\/([a-zA-Z0-9_-]+)$/);
    if (method === 'DELETE' && tgtDelMatch) {
      const tgt = db.prepare('SELECT * FROM post_targets WHERE id = ?').get(tgtDelMatch[1]);
      if (!tgt) return sendError(res, 404, 'Target tidak ditemukan.');
      db.prepare('DELETE FROM post_targets WHERE id = ?').run(tgt.id);
      const left = db.prepare('SELECT COUNT(*) AS c FROM post_targets WHERE post_id = ?').get(tgt.post_id).c;
      if (left === 0) db.prepare('DELETE FROM posts WHERE id = ?').run(tgt.post_id);
      return sendJson(res, 200, { deleted: true });
    }

    // SCHEDULER TICK
    if (method === 'POST' && pathname === '/api/scheduler/tick') {
      const results = await runDueTick(db, config, { env, fetchImpl: overrides.fetchImpl });
      return sendJson(res, 200, { processed: results.length, results });
    }

    // MEDIA
    if (method === 'GET' && pathname === '/api/media') {
      const assets = db
        .prepare(
          `SELECT m.*,
                  (SELECT COUNT(*) FROM post_media pm WHERE pm.media_id = m.id) AS usage_count
           FROM media_assets m
           ORDER BY m.created_at DESC`
        )
        .all()
        .map((m) => ({
          id: m.id,
          originalName: m.original_name,
          mimeType: m.mime_type,
          mediaKind: m.media_kind,
          sizeBytes: m.size_bytes,
          width: m.width,
          height: m.height,
          durationSec: m.duration_sec,
          altText: m.alt_text,
          usageCount: Number(m.usage_count || 0),
          url: `/api/media/${encodeURIComponent(m.id)}/file`,
          createdAt: m.created_at,
        }));
      return sendJson(res, 200, { media: assets });
    }

    if (method === 'POST' && pathname === '/api/media/upload') {
      const contentType = String(req.headers['content-type'] || '');
      let buffer;
      let originalName = 'upload';
      let altText = '';
      if (contentType.includes('application/json')) {
        const body = await readJsonBody(req, Math.ceil(config.maxUploadBytes * 1.4));
        if (!body.dataBase64 || typeof body.dataBase64 !== 'string') {
          return sendError(res, 400, 'dataBase64 wajib diisi.');
        }
        const rawB64 = body.dataBase64.replace(/^data:[^;]+;base64,/, '');
        buffer = Buffer.from(rawB64, 'base64');
        originalName = String(body.originalName || 'media');
        altText = String(body.altText || '');
      } else {
        buffer = await readRawBody(req, config.maxUploadBytes);
        originalName = String(req.headers['x-filename'] ? decodeURIComponent(String(req.headers['x-filename'])) : 'media');
      }
      const saved = saveMediaBuffer(db, config, { buffer, originalName, altText });
      const m = saved.asset;
      return sendJson(res, saved.deduplicated ? 200 : 201, {
        deduplicated: saved.deduplicated,
        media: {
          id: m.id,
          originalName: m.original_name,
          mimeType: m.mime_type,
          mediaKind: m.media_kind,
          sizeBytes: m.size_bytes,
          width: m.width,
          height: m.height,
          durationSec: m.duration_sec,
          altText: m.alt_text,
          url: `/api/media/${encodeURIComponent(m.id)}/file`,
          createdAt: m.created_at,
        },
      });
    }

    const publicMediaMatch = pathname.match(signedMedia);
    if ((method === 'GET' || method === 'HEAD') && publicMediaMatch) {
      const [, mediaId, exp, sig, rawFilename] = publicMediaMatch;
      let filename;
      try {
        filename = decodeURIComponent(rawFilename);
      } catch {
        return sendError(res, 400, 'Nama file media tidak valid.');
      }
      if (filename.includes('/') || filename.includes('\\') || filename.includes('..')) {
        return sendError(res, 403, 'Akses path media ditolak.');
      }
      const secret = getSigningSecret(env);
      const check = verifyPublicMediaSignature({ mediaId, exp, sig, filename, secret });
      if (!check.ok) return sendError(res, 403, check.error);
      const m = db.prepare('SELECT * FROM media_assets WHERE id = ?').get(mediaId);
      if (!m || m.stored_name !== filename) return sendError(res, 404, 'Media tidak ditemukan.');
      const fp = resolveSafeMediaPath(config.mediaDir, m.stored_name);
      if (!fp || !fs.existsSync(fp)) return sendError(res, 404, 'File media hilang di disk.');
      serveMediaFile(req, res, fp, m, { cacheControl: 'private, no-store' });
      return;
    }

    const mediaFileMatch = pathname.match(/^\/api\/media\/([a-zA-Z0-9_-]+)\/file$/);
    if ((method === 'GET' || method === 'HEAD') && mediaFileMatch) {
      const m = db.prepare('SELECT * FROM media_assets WHERE id = ?').get(mediaFileMatch[1]);
      if (!m) return sendError(res, 404, 'Media tidak ditemukan.');
      const fp = resolveSafeMediaPath(config.mediaDir, m.stored_name);
      if (!fp || !fs.existsSync(fp)) return sendError(res, 404, 'File media hilang di disk.');
      serveMediaFile(req, res, fp, m, { cacheControl: 'private, no-store' });
      return;
    }

    const mediaDelMatch = pathname.match(/^\/api\/media\/([a-zA-Z0-9_-]+)$/);
    if (method === 'DELETE' && mediaDelMatch) {
      const out = deleteMediaAsset(db, config, mediaDelMatch[1]);
      if (!out.found) return sendError(res, 404, 'Media tidak ditemukan.');
      if (out.blocked) return sendError(res, 409, out.error);
      return sendJson(res, 200, { deleted: true });
    }

    // IMPORTER (Read-only Siap Upload/ scanner)
    if (method === 'GET' && pathname === '/api/importer/scan') {
      return sendJson(res, 200, scanReadyBundles(config));
    }

    if (method === 'POST' && pathname === '/api/importer/load') {
      const body = await readJsonBody(req);
      const bundle = readSafeBundle(db, config, body.relFolder);
      return sendJson(res, 200, {
        title: bundle.title,
        caption: bundle.caption,
        sourceRef: bundle.sourceRef,
        skipped: bundle.skipped,
        media: bundle.media.map((m) => ({
          id: m.id,
          originalName: m.original_name,
          mimeType: m.mime_type,
          mediaKind: m.media_kind,
          sizeBytes: m.size_bytes,
          url: `/api/media/${encodeURIComponent(m.id)}/file`,
        })),
      });
    }

    // ANALYTICS & LOGS
    if (method === 'GET' && pathname === '/api/analytics') {
      return sendJson(res, 200, buildAnalytics(db, config));
    }

    if (method === 'GET' && pathname === '/api/logs') {
      const limit = Math.max(1, Math.min(200, Number(urlObj.searchParams.get('limit')) || 80));
      const logs = db
        .prepare('SELECT * FROM publish_logs ORDER BY created_at DESC LIMIT ?')
        .all(limit)
        .map((l) => ({
          id: l.id,
          targetId: l.target_id,
          postId: l.post_id,
          channelId: l.channel_id,
          platform: l.platform,
          mode: l.mode,
          status: l.status,
          payloadHash: l.payload_hash,
          message: l.message,
          createdAt: l.created_at,
          createdLocal: utcToLocalParts(l.created_at, config.tzOffsetMinutes),
        }));
      return sendJson(res, 200, { logs });
    }

    // EXPORT / IMPORT
    if (method === 'GET' && pathname === '/api/export') {
      const format = (urlObj.searchParams.get('format') || 'json').toLowerCase();
      if (format === 'csv') {
        const csv = exportTargetsCsv(db, config.tzOffsetMinutes);
        res.writeHead(200, {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': 'attachment; filename="sosmed-hub-kalender.csv"',
          'X-Content-Type-Options': 'nosniff',
        });
        res.end(csv);
        return;
      }
      const backup = exportWorkspaceJson(db);
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': 'attachment; filename="sosmed-hub-backup.json"',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(JSON.stringify(backup, null, 2));
      return;
    }

    if (method === 'POST' && pathname === '/api/import') {
      const body = await readJsonBody(req, 10 * 1024 * 1024);
      const counts = importWorkspaceJson(db, body);
      return sendJson(res, 200, { imported: counts });
    }

    // DEMO HELPERS (explicitly tagged [CONTOH] / is_demo=1)
    if (method === 'POST' && pathname === '/api/demo/load') {
      return sendJson(res, 200, loadDemoDrafts(db, config));
    }
    if (method === 'DELETE' && pathname === '/api/demo') {
      const resDel = db.prepare('DELETE FROM posts WHERE is_demo = 1').run();
      return sendJson(res, 200, { deletedPosts: resDel.changes });
    }

    return sendError(res, 404, `Endpoint tidak ditemukan: ${method} ${pathname}`);
  }

  function serveStatic(req, res, pathname) {
    const cleanPath = pathname === '/' ? '/index.html' : pathname;
    const resolved = path.resolve(config.publicDir, '.' + path.normalize(cleanPath));
    if (!resolved.startsWith(config.publicDir + path.sep) || !fs.existsSync(resolved) || fs.statSync(resolved).isDirectory()) {
      const fallback = path.join(config.publicDir, 'index.html');
      if (fs.existsSync(fallback) && !cleanPath.startsWith('/api/')) {
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'X-Content-Type-Options': 'nosniff',
          'X-Frame-Options': 'DENY',
          'Referrer-Policy': 'same-origin',
        });
        fs.createReadStream(fallback).pipe(res);
        return;
      }
      return sendError(res, 404, 'File tidak ditemukan.');
    }
    const ext = path.extname(resolved).toLowerCase();
    res.writeHead(200, {
      'Content-Type': STATIC_MIME[ext] || 'application/octet-stream',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'same-origin',
      'Cache-Control': 'private, no-store',
    });
    fs.createReadStream(resolved).pipe(res);
  }

  const authorize = createAuth({ GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET }, overrides.googleFetch);
  const server = http.createServer(async (req, res) => {
    try {
      const urlObj = new URL(req.url || '/', `http://localhost:${config.port}`);
      res.setHeader('Cache-Control', 'private, no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Referrer-Policy', 'same-origin');
      res.setHeader('X-Frame-Options', 'DENY');
      if (!(await authorize(req, res, urlObj))) return;
      if (urlObj.pathname.startsWith('/api/') || urlObj.pathname.startsWith('/auth/meta/')) {
        await handleApi(req, res, urlObj);
      } else {
        serveStatic(req, res, urlObj.pathname);
      }
    } catch (err) {
      const code = Number(err?.statusCode) || 500;
      if (code >= 500) console.error('[SosmedHub Error]', err);
      if (!res.headersSent) {
        sendError(res, code, err?.message || 'Terjadi kesalahan server.');
      } else {
        res.end();
      }
    }
  });

  let timer = null;
  function startScheduler() {
    if (timer) return;
    timer = setInterval(() => {
      runDueTick(db, config, { env, fetchImpl: overrides.fetchImpl }).catch((e) =>
        console.error('[Scheduler Tick Error]', e)
      );
    }, config.schedulerIntervalMs);
    timer.unref?.();
  }

  function stop() {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
    return new Promise((resolve) => {
      server.close(() => {
        try { db.close(); } catch { /* noop */ }
        resolve();
      });
    });
  }

  return { server, db, config, startScheduler, stop };
}

if (require.main === module) {
  const app = createApp();
  app.server.listen(app.config.port, app.config.host, () => {
    app.startScheduler();
    console.log(
      `SosmedHub berjalan di http://localhost:${app.config.port} | TZ: ${app.config.tzLabel} | Mode: ${app.config.livePublishEnabled ? 'LIVE GUARD AKTIF' : 'SAFE DRY-RUN'}`
    );
  });
  const shutdown = () => {
    app.stop().then(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

module.exports = { createApp };
