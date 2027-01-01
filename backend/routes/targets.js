'use strict';

const { sendJson, sendError, jsonBody } = require('../http');
const { utcToLocalParts, parseToUtcIso, nowUtcIso } = require('../../lib/config');
const { findNextAvailableSlot, processTarget, runDueTick } = require('../../lib/scheduler');
const { syncTargetMetrics, syncDueMetrics } = require('../../lib/insights');

module.exports = function register(router, { db, config, env, fetchImpl }) {
  router.put('/api/targets/:id/reschedule', jsonBody, (req, res) => {
    const targetId = req.params.id;
    const tgt = db.prepare('SELECT * FROM post_targets WHERE id = ?').get(targetId);
    if (!tgt) return sendError(res, 404, 'Target tidak ditemukan.');
    if (tgt.status === 'published' || tgt.status === 'publishing') {
      return sendError(res, 409, 'Target yang sudah terbit atau sedang diproses tidak bisa dijadwal ulang.');
    }
    const body = req.body ?? {};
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
  });

  router.post('/api/targets/:id/next-slot', (req, res) => {
    const targetId = req.params.id;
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
  });

  router.post('/api/targets/:id/publish-now', async (req, res) => {
    const result = await processTarget(db, config, req.params.id, {
      env,
      fetchImpl,
      forceFromDraft: true,
    });
    if (!result.claimed) return sendError(res, 409, result.reason);
    return sendJson(res, result.ok ? 200 : 502, result);
  });

  router.post('/api/targets/:id/retry', async (req, res) => {
    const tgt = db.prepare('SELECT * FROM post_targets WHERE id = ?').get(req.params.id);
    if (!tgt) return sendError(res, 404, 'Target tidak ditemukan.');
    if (tgt.status !== 'failed') return sendError(res, 409, 'Hanya target gagal yang bisa diulang.');
    const newAt = nowUtcIso();
    db.prepare("UPDATE post_targets SET status = 'scheduled', scheduled_at = ?, last_error = '', updated_at = ? WHERE id = ?").run(
      newAt,
      newAt,
      tgt.id
    );
    const out = await processTarget(db, config, tgt.id, { env, fetchImpl });
    return sendJson(res, out.ok ? 200 : 502, out);
  });

  router.put('/api/targets/:id/metrics', jsonBody, (req, res) => {
    const targetId = req.params.id;
    if (!db.prepare('SELECT id FROM post_targets WHERE id = ?').get(targetId)) return sendError(res, 404, 'Target tidak ditemukan.');
    const body = req.body ?? {};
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
  });

  router.delete('/api/targets/:id', (req, res) => {
    const tgt = db.prepare('SELECT * FROM post_targets WHERE id = ?').get(req.params.id);
    if (!tgt) return sendError(res, 404, 'Target tidak ditemukan.');
    db.prepare('DELETE FROM post_targets WHERE id = ?').run(tgt.id);
    const left = db.prepare('SELECT COUNT(*) AS c FROM post_targets WHERE post_id = ?').get(tgt.post_id).c;
    if (left === 0) db.prepare('DELETE FROM posts WHERE id = ?').run(tgt.post_id);
    return sendJson(res, 200, { deleted: true });
  });

  router.post('/api/targets/:id/sync-metrics', async (req, res) => {
    try {
      const out = await syncTargetMetrics(db, config, req.params.id, { env, fetchImpl });
      if (!out.ok && out.skipped) return sendError(res, 400, out.reason);
      return sendJson(res, out.ok ? 200 : 502, out);
    } catch (err) {
      const msg = String(err?.message || 'Gagal sinkronisasi metrik.')
        .replace(/access_token=[^&\s"']+/gi, 'access_token=[redacted]')
        .slice(0, 300);
      return sendError(res, 502, msg);
    }
  });

  router.post('/api/metrics/sync', jsonBody, async (req, res) => {
    const body = req.body ?? {};
    const results = await syncDueMetrics(db, config, {
      env,
      fetchImpl,
      limit: body.limit,
      cooldownMinutes: body.cooldownMinutes,
    });
    return sendJson(res, 200, { processed: results.length, results });
  });

  // SCHEDULER TICK
  router.post('/api/scheduler/tick', async (req, res) => {
    const results = await runDueTick(db, config, { env, fetchImpl });
    return sendJson(res, 200, { processed: results.length, results });
  });
};
