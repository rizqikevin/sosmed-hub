'use strict';

const { sendJson, sendError, jsonBody } = require('../http');
const { makeId } = require('../../lib/db');
const { nowUtcIso } = require('../../lib/config');
const {
  TEMPLATE_KINDS,
  normalizeTemplateInput,
  formatTemplateRow,
  validateTargetUrl,
  normalizeLinkInput,
  formatLinkRow,
  isValidPublicSlug,
} = require('../../lib/templates');

module.exports = function register(router, { db, config }) {
  // --- Content Templates ---
  router.get('/api/templates', (req, res) => {
    const { searchParams } = new URL(req.originalUrl, 'http://localhost');
    const kind = String(searchParams.get('kind') || '').trim().toLowerCase();
    const niche = String(searchParams.get('niche') || '').trim();
    const platform = String(searchParams.get('platform') || '').trim().toLowerCase();
    const q = String(searchParams.get('q') || '').trim().toLowerCase();

    const clauses = [];
    const params = [];
    if (kind && kind !== 'all' && TEMPLATE_KINDS.includes(kind)) {
      clauses.push('kind = ?');
      params.push(kind);
    }
    if (niche && niche !== 'all') {
      clauses.push('LOWER(niche) = LOWER(?)');
      params.push(niche);
    }
    if (platform && platform !== 'all') {
      clauses.push("(platform = 'all' OR platform = ?)");
      params.push(platform);
    }

    const sql = `SELECT * FROM content_templates ${clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''} ORDER BY usage_count DESC, updated_at DESC`;
    let rows = db.prepare(sql).all(...params).map(formatTemplateRow);
    if (q) {
      rows = rows.filter((item) =>
        `${item.name} ${item.niche} ${item.content} ${item.tags.join(' ')}`.toLowerCase().includes(q)
      );
    }
    const niches = db
      .prepare('SELECT DISTINCT niche FROM content_templates WHERE TRIM(niche) != \'\' ORDER BY niche COLLATE NOCASE ASC')
      .all()
      .map((r) => r.niche);
    return sendJson(res, 200, { templates: rows, niches });
  });

  router.post('/api/templates', jsonBody, (req, res) => {
    const parsed = normalizeTemplateInput(req.body ?? {});
    if (!parsed.ok) return sendError(res, 400, parsed.error);
    const id = makeId('tpl');
    const now = nowUtcIso();
    const v = parsed.value;
    db.prepare(`
      INSERT INTO content_templates (id, kind, name, niche, platform, content, tags_json, usage_count, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
    `).run(id, v.kind, v.name, v.niche, v.platform, v.content, v.tagsJson, now, now);
    const created = db.prepare('SELECT * FROM content_templates WHERE id = ?').get(id);
    return sendJson(res, 201, { template: formatTemplateRow(created) });
  });

  router.put('/api/templates/:id', jsonBody, (req, res) => {
    const existing = db.prepare('SELECT * FROM content_templates WHERE id = ?').get(req.params.id);
    if (!existing) return sendError(res, 404, 'Template tidak ditemukan.');
    const parsed = normalizeTemplateInput(req.body ?? {}, existing);
    if (!parsed.ok) return sendError(res, 400, parsed.error);
    const v = parsed.value;
    const now = nowUtcIso();
    db.prepare(`
      UPDATE content_templates
      SET kind = ?, name = ?, niche = ?, platform = ?, content = ?, tags_json = ?, updated_at = ?
      WHERE id = ?
    `).run(v.kind, v.name, v.niche, v.platform, v.content, v.tagsJson, now, existing.id);
    const updated = db.prepare('SELECT * FROM content_templates WHERE id = ?').get(existing.id);
    return sendJson(res, 200, { template: formatTemplateRow(updated) });
  });

  router.delete('/api/templates/:id', (req, res) => {
    const existing = db.prepare('SELECT id FROM content_templates WHERE id = ?').get(req.params.id);
    if (!existing) return sendError(res, 404, 'Template tidak ditemukan.');
    db.prepare('DELETE FROM content_templates WHERE id = ?').run(existing.id);
    return sendJson(res, 200, { deleted: true });
  });

  router.post('/api/templates/:id/use', (req, res) => {
    const existing = db.prepare('SELECT id FROM content_templates WHERE id = ?').get(req.params.id);
    if (!existing) return sendError(res, 404, 'Template tidak ditemukan.');
    db.prepare('UPDATE content_templates SET usage_count = usage_count + 1, updated_at = ? WHERE id = ?').run(
      nowUtcIso(),
      existing.id
    );
    const updated = db.prepare('SELECT * FROM content_templates WHERE id = ?').get(existing.id);
    return sendJson(res, 200, { template: formatTemplateRow(updated) });
  });

  // --- UTM & Short Links ---
  router.get('/api/links', (req, res) => {
    const { searchParams } = new URL(req.originalUrl, 'http://localhost');
    const niche = String(searchParams.get('niche') || '').trim();
    const active = searchParams.get('active');
    const q = String(searchParams.get('q') || '').trim().toLowerCase();

    const clauses = [];
    const params = [];
    if (niche && niche !== 'all') {
      clauses.push('LOWER(niche) = LOWER(?)');
      params.push(niche);
    }
    if (active === '1' || active === 'true') {
      clauses.push('active = 1');
    } else if (active === '0' || active === 'false') {
      clauses.push('active = 0');
    }

    const sql = `SELECT * FROM short_links ${clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''} ORDER BY updated_at DESC`;
    let rows = db.prepare(sql).all(...params).map((row) => formatLinkRow(row, config));
    if (q) {
      rows = rows.filter((item) =>
        `${item.label} ${item.slug} ${item.niche} ${item.targetUrl} ${item.utmCampaign}`.toLowerCase().includes(q)
      );
    }
    const niches = db
      .prepare('SELECT DISTINCT niche FROM short_links WHERE TRIM(niche) != \'\' ORDER BY niche COLLATE NOCASE ASC')
      .all()
      .map((r) => r.niche);
    return sendJson(res, 200, { links: rows, niches });
  });

  router.post('/api/links', jsonBody, (req, res) => {
    const parsed = normalizeLinkInput(req.body ?? {});
    if (!parsed.ok) return sendError(res, 400, parsed.error);
    const id = makeId('lnk');
    const now = nowUtcIso();
    const v = parsed.value;
    try {
      db.prepare(`
        INSERT INTO short_links (
          id, slug, label, niche, target_url, utm_source, utm_medium, utm_campaign, utm_content,
          final_url, click_count, last_clicked_at, active, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, ?, ?, ?)
      `).run(
        id,
        v.slug,
        v.label,
        v.niche,
        v.targetUrl,
        v.utmSource,
        v.utmMedium,
        v.utmCampaign,
        v.utmContent,
        v.finalUrl,
        v.active,
        now,
        now
      );
    } catch (err) {
      if (String(err.message).includes('UNIQUE')) {
        return sendError(res, 409, `Slug "${v.slug}" sudah dipakai. Gunakan slug lain.`);
      }
      throw err;
    }
    const created = db.prepare('SELECT * FROM short_links WHERE id = ?').get(id);
    return sendJson(res, 201, { link: formatLinkRow(created, config) });
  });

  router.put('/api/links/:id', jsonBody, (req, res) => {
    const existing = db.prepare('SELECT * FROM short_links WHERE id = ?').get(req.params.id);
    if (!existing) return sendError(res, 404, 'Short link tidak ditemukan.');
    const parsed = normalizeLinkInput(req.body ?? {}, existing);
    if (!parsed.ok) return sendError(res, 400, parsed.error);
    const v = parsed.value;
    try {
      db.prepare(`
        UPDATE short_links
        SET slug = ?, label = ?, niche = ?, target_url = ?, utm_source = ?, utm_medium = ?,
            utm_campaign = ?, utm_content = ?, final_url = ?, active = ?, updated_at = ?
        WHERE id = ?
      `).run(
        v.slug,
        v.label,
        v.niche,
        v.targetUrl,
        v.utmSource,
        v.utmMedium,
        v.utmCampaign,
        v.utmContent,
        v.finalUrl,
        v.active,
        nowUtcIso(),
        existing.id
      );
    } catch (err) {
      if (String(err.message).includes('UNIQUE')) {
        return sendError(res, 409, `Slug "${v.slug}" sudah dipakai. Gunakan slug lain.`);
      }
      throw err;
    }
    const updated = db.prepare('SELECT * FROM short_links WHERE id = ?').get(existing.id);
    return sendJson(res, 200, { link: formatLinkRow(updated, config) });
  });

  router.delete('/api/links/:id', (req, res) => {
    const existing = db.prepare('SELECT id FROM short_links WHERE id = ?').get(req.params.id);
    if (!existing) return sendError(res, 404, 'Short link tidak ditemukan.');
    db.prepare('DELETE FROM short_links WHERE id = ?').run(existing.id);
    return sendJson(res, 200, { deleted: true });
  });

  // --- Public Short Link Redirect (auth bypassed strictly for GET/HEAD /r/:slug) ---
  function handleShortRedirect(req, res) {
    const slug = String(req.params.slug || '');
    if (!isValidPublicSlug(slug)) {
      return sendError(res, 404, 'Tautan pendek tidak ditemukan.');
    }
    const row = db.prepare('SELECT id, final_url, active FROM short_links WHERE slug = ?').get(slug);
    if (!row || !row.active) {
      return sendError(res, 404, 'Tautan pendek tidak ditemukan atau tidak aktif.');
    }
    const check = validateTargetUrl(row.final_url);
    if (!check.ok) {
      return sendError(res, 400, 'Tautan tujuan tidak valid.');
    }
    if (req.method === 'GET') {
      db.prepare('UPDATE short_links SET click_count = click_count + 1, last_clicked_at = ? WHERE id = ?').run(
        nowUtcIso(),
        row.id
      );
    }
    res.set({
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
    });
    return res.redirect(302, check.url);
  }

  router.get('/r/:slug', handleShortRedirect);
  router.head('/r/:slug', handleShortRedirect);
};
