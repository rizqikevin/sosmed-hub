'use strict';

const { makeId } = require('./db');
const { utcToLocalParts, nowUtcIso } = require('./config');
const { isValidPublicSlug, validateTargetUrl, normalizePlatform, TEMPLATE_KINDS } = require('./templates');
const { normalizePostFormat } = require('./platforms');

/**
 * Neutralize spreadsheet formula injection (INV-07) and properly quote RFC-4180 CSV cells.
 */
function csvCell(value) {
  let str = value === null || value === undefined ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\r\n]/.test(str)) {
    str = `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function exportWorkspaceJson(db) {
  return {
    schema: 'sosmed-hub-backup-v1',
    exportedAt: nowUtcIso(),
    channels: db.prepare('SELECT * FROM channels ORDER BY sort_order, name').all(),
    slotRules: db.prepare('SELECT * FROM slot_rules ORDER BY channel_id, day_of_week, time_hhmm').all(),
    posts: db.prepare('SELECT * FROM posts ORDER BY created_at DESC').all(),
    postTargets: db.prepare('SELECT * FROM post_targets ORDER BY created_at DESC').all(),
    postMedia: db.prepare('SELECT * FROM post_media').all(),
    metrics: db.prepare('SELECT * FROM post_metrics').all(),
    templates: db.prepare('SELECT * FROM content_templates ORDER BY kind, niche, name').all(),
    shortLinks: db.prepare('SELECT * FROM short_links ORDER BY slug').all(),
  };
}

function exportTargetsCsv(db, tzOffsetMinutes = 420) {
  const rows = db
    .prepare(
      `SELECT pt.id, pt.status, pt.scheduled_at, pt.published_at, pt.publish_mode, pt.post_format,
              COALESCE(pt.title_override, p.title) AS title,
              COALESCE(pt.caption_override, p.global_caption) AS caption,
              p.pillar, p.is_demo,
              c.platform, c.name AS channel_name, c.handle,
              COALESCE(pm.views, 0) AS views,
              COALESCE(pm.likes, 0) AS likes,
              COALESCE(pm.comments, 0) AS comments,
              COALESCE(pm.saves, 0) AS saves,
              COALESCE(pm.shares, 0) AS shares
       FROM post_targets pt
       JOIN posts p ON p.id = pt.post_id
       JOIN channels c ON c.id = pt.channel_id
       LEFT JOIN post_metrics pm ON pm.target_id = pt.id
       ORDER BY COALESCE(pt.scheduled_at, pt.created_at) ASC`
    )
    .all();

  const header = [
    'target_id',
    'status',
    'platform',
    'channel_name',
    'handle',
    'scheduled_wib',
    'published_wib',
    'publish_mode',
    'post_format',
    'pillar',
    'title',
    'caption',
    'views',
    'likes',
    'comments',
    'saves',
    'shares',
    'is_demo',
  ];

  const lines = [header.map(csvCell).join(',')];
  for (const r of rows) {
    const sched = r.scheduled_at ? utcToLocalParts(r.scheduled_at, tzOffsetMinutes) : null;
    const pub = r.published_at ? utcToLocalParts(r.published_at, tzOffsetMinutes) : null;
    lines.push(
      [
        r.id,
        r.status,
        r.platform,
        r.channel_name,
        r.handle,
        sched ? `${sched.dateKey} ${sched.timeKey}` : '',
        pub ? `${pub.dateKey} ${pub.timeKey}` : '',
        r.publish_mode,
        normalizePostFormat(r.post_format),
        r.pillar,
        r.title,
        r.caption,
        r.views,
        r.likes,
        r.comments,
        r.saves,
        r.shares,
        r.is_demo ? 'YA' : 'TIDAK',
      ]
        .map(csvCell)
        .join(',')
    );
  }
  return lines.join('\r\n') + '\r\n';
}

function importWorkspaceJson(db, payload) {
  if (!payload || typeof payload !== 'object' || payload.schema !== 'sosmed-hub-backup-v1') {
    throw new Error('Format file backup tidak valid (schema wajib sosmed-hub-backup-v1).');
  }
  const channels = Array.isArray(payload.channels) ? payload.channels : [];
  const slotRules = Array.isArray(payload.slotRules) ? payload.slotRules : [];
  const posts = Array.isArray(payload.posts) ? payload.posts : [];
  const postTargets = Array.isArray(payload.postTargets) ? payload.postTargets : [];
  const metrics = Array.isArray(payload.metrics) ? payload.metrics : [];
  const templates = Array.isArray(payload.templates) ? payload.templates : [];
  const shortLinks = Array.isArray(payload.shortLinks) ? payload.shortLinks : [];

  const insCh = db.prepare(`
    INSERT OR IGNORE INTO channels (id, platform, name, handle, brand_group, connection_mode, env_token_key, account_external_id, webhook_url, daily_cap, active, sort_order, notes, default_first_comment, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const insSlot = db.prepare(`
    INSERT OR IGNORE INTO slot_rules (id, channel_id, day_of_week, time_hhmm, label, enabled)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  const insPost = db.prepare(`
    INSERT OR IGNORE INTO posts (id, title, global_caption, first_comment, pillar, tags_json, is_demo, source_ref, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const insTarget = db.prepare(`
    INSERT OR IGNORE INTO post_targets (id, post_id, channel_id, caption_override, title_override, first_comment_override, status, scheduled_at, published_at, attempts, last_error, external_post_id, idempotency_key, publish_mode, post_format, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const insMetric = db.prepare(`
    INSERT OR IGNORE INTO post_metrics (target_id, views, likes, comments, saves, shares, notes, recorded_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const insTemplate = db.prepare(`
    INSERT OR IGNORE INTO content_templates (id, kind, name, niche, platform, content, tags_json, usage_count, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const insLink = db.prepare(`
    INSERT OR IGNORE INTO short_links (id, slug, label, niche, target_url, utm_source, utm_medium, utm_campaign, utm_content, final_url, click_count, last_clicked_at, active, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const now = nowUtcIso();
  const counts = { channels: 0, slotRules: 0, posts: 0, postTargets: 0, metrics: 0, templates: 0, shortLinks: 0 };

  db.exec('BEGIN');
  try {
    for (const c of channels) {
      if (!c.id || !c.platform || !c.name) continue;
      // Enforce safe dry_run on imported channels so untrusted backups can't trigger live posts
      const r = insCh.run(
        String(c.id),
        String(c.platform),
        String(c.name),
        String(c.handle || ''),
        String(c.brand_group || 'Utama'),
        'dry_run',
        String(c.env_token_key || ''),
        String(c.account_external_id || ''),
        String(c.webhook_url || ''),
        Math.max(1, Math.min(25, Number(c.daily_cap) || 3)),
        c.active ? 1 : 0,
        Number(c.sort_order) || 0,
        String(c.notes || ''),
        String(c.default_first_comment || '').slice(0, 2200),
        String(c.created_at || now),
        String(c.updated_at || now)
      );
      counts.channels += r.changes;
    }
    for (const s of slotRules) {
      if (!s.channel_id || !s.time_hhmm) continue;
      const r = insSlot.run(
        String(s.id || makeId('sl')),
        String(s.channel_id),
        Number(s.day_of_week) || 0,
        String(s.time_hhmm),
        String(s.label || ''),
        s.enabled === 0 ? 0 : 1
      );
      counts.slotRules += r.changes;
    }
    for (const p of posts) {
      if (!p.id) continue;
      const r = insPost.run(
        String(p.id),
        String(p.title || ''),
        String(p.global_caption || ''),
        String(p.first_comment || ''),
        String(p.pillar || 'Umum'),
        typeof p.tags_json === 'string' ? p.tags_json : '[]',
        p.is_demo ? 1 : 0,
        String(p.source_ref || ''),
        String(p.created_at || now),
        String(p.updated_at || now)
      );
      counts.posts += r.changes;
    }
    for (const t of postTargets) {
      if (!t.id || !t.post_id || !t.channel_id) continue;
      const allowedStatus = ['draft', 'scheduled', 'published', 'failed'].includes(t.status) ? t.status : 'draft';
      const r = insTarget.run(
        String(t.id),
        String(t.post_id),
        String(t.channel_id),
        t.caption_override ?? null,
        t.title_override ?? null,
        t.first_comment_override ?? null,
        allowedStatus,
        t.scheduled_at ?? null,
        t.published_at ?? null,
        Number(t.attempts) || 0,
        String(t.last_error || ''),
        String(t.external_post_id || ''),
        String(t.idempotency_key || makeId('idem')),
        String(t.publish_mode || 'dry_run'),
        normalizePostFormat(t.post_format),
        String(t.created_at || now),
        String(t.updated_at || now)
      );
      counts.postTargets += r.changes;
    }
    for (const m of metrics) {
      if (!m.target_id) continue;
      const r = insMetric.run(
        String(m.target_id),
        Math.max(0, Number(m.views) || 0),
        Math.max(0, Number(m.likes) || 0),
        Math.max(0, Number(m.comments) || 0),
        Math.max(0, Number(m.saves) || 0),
        Math.max(0, Number(m.shares) || 0),
        String(m.notes || ''),
        String(m.recorded_at || now)
      );
      counts.metrics += r.changes;
    }
    for (const tpl of templates) {
      if (!tpl || !tpl.name || !tpl.content) continue;
      const kind = String(tpl.kind || 'caption').trim().toLowerCase();
      if (!TEMPLATE_KINDS.includes(kind)) continue;
      let tagsJson = '[]';
      if (typeof tpl.tags_json === 'string') {
        try {
          const parsed = JSON.parse(tpl.tags_json);
          if (Array.isArray(parsed)) tagsJson = JSON.stringify(parsed.map((t) => String(t).trim()).filter(Boolean).slice(0, 12));
        } catch {
          tagsJson = '[]';
        }
      }
      const r = insTemplate.run(
        String(tpl.id || makeId('tpl')),
        kind,
        String(tpl.name).trim().slice(0, 100),
        String(tpl.niche || 'Umum').trim().slice(0, 60) || 'Umum',
        normalizePlatform(tpl.platform) || 'all',
        String(tpl.content).slice(0, 10000),
        tagsJson,
        Math.max(0, Number(tpl.usage_count) || 0),
        String(tpl.created_at || now),
        String(tpl.updated_at || now)
      );
      counts.templates += r.changes;
    }
    for (const lnk of shortLinks) {
      if (!lnk || !lnk.slug || !lnk.label) continue;
      const slug = String(lnk.slug).trim().toLowerCase();
      if (!isValidPublicSlug(slug)) continue;
      const targetChk = validateTargetUrl(lnk.target_url);
      const finalChk = validateTargetUrl(lnk.final_url || lnk.target_url);
      if (!targetChk.ok || !finalChk.ok) continue;
      const r = insLink.run(
        String(lnk.id || makeId('lnk')),
        slug,
        String(lnk.label).trim().slice(0, 120),
        String(lnk.niche || 'Umum').trim().slice(0, 60) || 'Umum',
        targetChk.url,
        String(lnk.utm_source || '').trim().slice(0, 120),
        String(lnk.utm_medium || '').trim().slice(0, 120),
        String(lnk.utm_campaign || '').trim().slice(0, 120),
        String(lnk.utm_content || '').trim().slice(0, 120),
        finalChk.url,
        Math.max(0, Number(lnk.click_count) || 0),
        lnk.last_clicked_at ? String(lnk.last_clicked_at) : null,
        lnk.active === 0 ? 0 : 1,
        String(lnk.created_at || now),
        String(lnk.updated_at || now)
      );
      counts.shortLinks += r.changes;
    }
    db.exec('COMMIT');
    return counts;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

module.exports = {
  csvCell,
  exportWorkspaceJson,
  exportTargetsCsv,
  importWorkspaceJson,
};
