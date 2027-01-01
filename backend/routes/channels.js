'use strict';

const { sendJson, sendError, jsonBody } = require('../http');
const { makeId } = require('../../lib/db');
const { formatChannel } = require('../workspace');
const { getPlatform } = require('../../lib/platforms');
const { nowUtcIso } = require('../../lib/config');
const { findNextAvailableSlot } = require('../../lib/scheduler');
const { validateWebhookUrl } = require('../../lib/publishers/webhook');

module.exports = function register(router, { db, config, env }) {
  function loadChannel(req, res, next) {
    const row = db.prepare('SELECT * FROM channels WHERE id = ?').get(req.params.id);
    if (!row) return sendError(res, 404, 'Channel tidak ditemukan.');
    res.locals.channel = row;
    next();
  }

  router.get('/api/channels', (req, res) => {
    const channels = db
      .prepare('SELECT * FROM channels ORDER BY sort_order ASC, created_at ASC')
      .all()
      .map((c) => formatChannel(db, c, config, env));
    return sendJson(res, 200, { channels });
  });

  router.post('/api/channels', jsonBody, (req, res) => {
    const body = req.body ?? {};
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
    const defaultFirstComment = String(body.defaultFirstComment || '').slice(0, 2200);
    const id = makeId('ch');
    const now = nowUtcIso();
    const maxOrder = db.prepare('SELECT COALESCE(MAX(sort_order), -1) AS m FROM channels').get().m;
    db.prepare(`
      INSERT INTO channels (id, platform, name, handle, brand_group, connection_mode, env_token_key, account_external_id, webhook_url, daily_cap, active, sort_order, notes, default_first_comment, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?)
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
      defaultFirstComment,
      now,
      now
    );
    const created = db.prepare('SELECT * FROM channels WHERE id = ?').get(id);
    return sendJson(res, 201, { channel: formatChannel(db, created, config, env) });
  });

  router.put('/api/channels/:id', loadChannel, jsonBody, (req, res) => {
    const chId = req.params.id;
    const existing = res.locals.channel;
    const body = req.body ?? {};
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
    const defaultFirstComment = body.defaultFirstComment !== undefined
      ? String(body.defaultFirstComment || '').slice(0, 2200)
      : (existing.default_first_comment || '');
    db.prepare(`
      UPDATE channels
      SET name = ?, handle = ?, brand_group = ?, connection_mode = ?, env_token_key = ?,
          account_external_id = ?, webhook_url = ?, daily_cap = ?, active = ?, notes = ?,
          default_first_comment = ?, updated_at = ?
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
      defaultFirstComment,
      nowUtcIso(),
      chId
    );
    const updated = db.prepare('SELECT * FROM channels WHERE id = ?').get(chId);
    return sendJson(res, 200, { channel: formatChannel(db, updated, config, env) });
  });

  router.delete('/api/channels/:id', loadChannel, (req, res) => {
    const chId = req.params.id;
    db.prepare('DELETE FROM channels WHERE id = ?').run(chId);
    db.prepare('DELETE FROM meta_vault WHERE slot=?').run('channel:'+chId);
    return sendJson(res, 200, { deleted: true });
  });

  router.post('/api/channels/:id/slots', loadChannel, jsonBody, (req, res) => {
    const chId = req.params.id;
    const body = req.body ?? {};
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
  });

  router.delete('/api/slots/:id', (req, res) => {
    db.prepare('DELETE FROM slot_rules WHERE id = ?').run(req.params.id);
    return sendJson(res, 200, { deleted: true });
  });

  router.get('/api/channels/:id/next-slot', (req, res) => {
    const { searchParams } = new URL(req.originalUrl, 'http://localhost');
    const chId = req.params.id;
    const slot = findNextAvailableSlot(db, chId, config.tzOffsetMinutes, searchParams.get('after') || nowUtcIso());
    if (!slot) return sendError(res, 404, 'Tidak ada slot aktif tersedia untuk channel ini dalam 60 hari ke depan.');
    return sendJson(res, 200, { slot });
  });
};
