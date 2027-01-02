'use strict';

const { utcToLocalParts, nowUtcIso } = require('../lib/config');
const { makeId } = require('../lib/db');
const { getPlatform, validateForPlatform, normalizePostFormat } = require('../lib/platforms');
const { resolveEffectiveMode } = require('../lib/publishers');
const { normalizeBaseUrl, getSigningSecret } = require('../lib/media');
const {
  getWebhookVerifyToken,
  getWebhookAppSecret,
  getThreadsWebhookVerifyToken,
  getThreadsWebhookAppSecret,
} = require('../lib/automations');

function buildRuntimeSummary(config, env = process.env, meta = null) {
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
    metaWebhookVerifyTokenConfigured: Boolean(getWebhookVerifyToken(env)),
    metaWebhookAppSecretConfigured: Boolean(getWebhookAppSecret(env, meta)),
    threadsWebhookVerifyTokenConfigured: Boolean(getThreadsWebhookVerifyToken(env)),
    threadsWebhookAppSecretConfigured: Boolean(getThreadsWebhookAppSecret(env, meta)),
  };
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
    defaultFirstComment: channel.default_first_comment || '',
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
      `SELECT m.id, m.original_name, m.mime_type, m.media_kind, m.size_bytes, m.width, m.height, m.duration_sec, m.alt_text, m.thumbnail_name
       FROM media_assets m
       JOIN post_media pm ON pm.media_id = m.id
       WHERE pm.post_id = ?
       ORDER BY pm.position ASC`
    )
    .all(post.id)
    .map((m) => ({
      ...m,
      url: `/api/media/${encodeURIComponent(m.id)}/file`,
      thumbnailUrl: m.media_kind === 'video' && m.thumbnail_name ? `/api/media/${encodeURIComponent(m.id)}/thumbnail` : null,
    }));

  const targets = db
    .prepare(
      `SELECT pt.*, c.platform, c.name AS channel_name, c.handle AS channel_handle,
              c.default_first_comment AS channel_default_first_comment,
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
        t.first_comment_override !== null && t.first_comment_override !== undefined
          ? t.first_comment_override
          : (post.first_comment || t.channel_default_first_comment || '');
      const postFormat = normalizePostFormat(t.post_format);
      const validation = validateForPlatform(t.platform, {
        caption: effectiveCaption,
        title: effectiveTitle,
        firstComment: effectiveFirstComment,
        mediaCount: media.length,
        postFormat,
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
        channelDefaultFirstComment: t.channel_default_first_comment || '',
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
        postFormat,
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

  const channels = db.prepare("SELECT * FROM channels WHERE active = 1 AND connection_mode = 'dry_run' ORDER BY sort_order").all();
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

module.exports = { buildRuntimeSummary, formatChannel, hydratePost, buildAnalytics, loadDemoDrafts };
