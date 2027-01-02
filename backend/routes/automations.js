'use strict';

const express = require('express');
const { sendJson, sendError, jsonBody } = require('../http');
const { makeId } = require('../../lib/db');
const { nowUtcIso } = require('../../lib/config');
const {
  ensureAutomationTables,
  verifyWebhookChallenge,
  verifyMetaSignature,
  getWebhookVerifyToken,
  getWebhookAppSecret,
  getThreadsWebhookVerifyToken,
  getThreadsWebhookAppSecret,
  parseMetaWebhookEvents,
  parseThreadsWebhookEvents,
  processCommentEvent,
  getAutomationStatus,
  validateRuleInput,
  formatRule,
  formatLog,
} = require('../../lib/automations');

module.exports = function registerAutomations(router, { db, config, env, meta, fetchImpl }) {
  ensureAutomationTables(db);

  // Meta Webhook Verification (public route, verified via META_WEBHOOK_VERIFY_TOKEN)
  router.get('/api/meta/webhook', (req, res) => {
    const check = verifyWebhookChallenge(res.locals.url.searchParams, getWebhookVerifyToken(env));
    if (!check.ok) {
      console.warn(`[Meta Webhook] GET verify rejected (${check.status}): ${check.error}`);
      return sendError(res, check.status, check.error);
    }
    res.set({
      'Content-Type': 'text/plain; charset=utf-8',
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
    });
    return res.status(200).send(check.challenge);
  });

  // Meta Webhook Receiver (public route, verified via X-Hub-Signature-256 on raw body)
  const rawWebhookBody = express.raw({ type: () => true, limit: '2mb', inflate: false });
  router.post('/api/meta/webhook', rawWebhookBody, async (req, res) => {
    const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.from(req.body || '', 'utf8');
    const sigCheck = verifyMetaSignature(
      rawBody,
      req.headers['x-hub-signature-256'],
      getWebhookAppSecret(env, meta)
    );
    if (!sigCheck.ok) {
      console.warn(`[Meta Webhook] POST signature rejected (${sigCheck.status}): ${sigCheck.error}`);
      return sendError(res, sigCheck.status, sigCheck.error);
    }

    let payload;
    try {
      payload = JSON.parse(rawBody.toString('utf8'));
    } catch {
      console.warn('[Meta Webhook] POST rejected (400): payload JSON tidak valid');
      return sendError(res, 400, 'Payload JSON webhook Meta tidak valid.');
    }

    const events = parseMetaWebhookEvents(payload);
    if (events.length === 0) {
      const obj = String(payload?.object || 'unknown').slice(0, 40);
      console.info(`[Meta Webhook] POST ignored (object=${obj}, received=0)`);
    }
    const results = [];
    for (const event of events) {
      try {
        const outcome = await processCommentEvent({
          db,
          config,
          env,
          fetchImpl: fetchImpl || globalThis.fetch,
          event,
          source: 'webhook',
        });
        if (outcome.status !== 'matched') {
          console.info(
            `[Meta Webhook] skipped ${event.eventKey}: ${outcome.status} (${outcome.reason || '-'})`
          );
        }
        results.push({ eventKey: event.eventKey, status: outcome.status });
      } catch (err) {
        console.error(
          `[Meta Webhook] error ${event.eventKey}: ${String(err?.message || err).slice(0, 200)}`
        );
        results.push({ eventKey: event.eventKey, status: 'error' });
      }
    }

    return sendJson(res, 200, {
      ok: true,
      received: events.length,
      results,
    });
  });

  // Threads Webhook Verification (public route, verified via THREADS_WEBHOOK_VERIFY_TOKEN or META_WEBHOOK_VERIFY_TOKEN)
  router.get('/api/threads/webhook', (req, res) => {
    const check = verifyWebhookChallenge(res.locals.url.searchParams, getThreadsWebhookVerifyToken(env));
    if (!check.ok) {
      console.warn(`[Threads Webhook] GET verify rejected (${check.status}): ${check.error}`);
      return sendError(res, check.status, check.error);
    }
    res.set({
      'Content-Type': 'text/plain; charset=utf-8',
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
    });
    return res.status(200).send(check.challenge);
  });

  // Threads Webhook Receiver (public route, verified via X-Hub-Signature-256 with Threads App Secret)
  router.post('/api/threads/webhook', rawWebhookBody, async (req, res) => {
    const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.from(req.body || '', 'utf8');
    const sigCheck = verifyMetaSignature(
      rawBody,
      req.headers['x-hub-signature-256'],
      getThreadsWebhookAppSecret(env, meta)
    );
    if (!sigCheck.ok) {
      const msg =
        sigCheck.status === 503
          ? 'App Secret Threads untuk verifikasi webhook belum dikonfigurasi.'
          : sigCheck.error.replace(/Meta/g, 'Threads');
      console.warn(`[Threads Webhook] POST signature rejected (${sigCheck.status}): ${msg}`);
      return sendError(res, sigCheck.status, msg);
    }

    let payload;
    try {
      payload = JSON.parse(rawBody.toString('utf8'));
    } catch {
      console.warn('[Threads Webhook] POST rejected (400): payload JSON tidak valid');
      return sendError(res, 400, 'Payload JSON webhook Threads tidak valid.');
    }

    const events = parseThreadsWebhookEvents(payload);
    if (events.length === 0) {
      const topic = String(payload?.topic || 'unknown').slice(0, 40);
      console.info(`[Threads Webhook] POST ignored (topic=${topic}, received=0)`);
    }
    const results = [];
    for (const event of events) {
      try {
        const outcome = await processCommentEvent({
          db,
          config,
          env,
          fetchImpl: fetchImpl || globalThis.fetch,
          event,
          source: 'webhook',
        });
        if (outcome.status !== 'matched') {
          console.info(
            `[Threads Webhook] skipped ${event.eventKey}: ${outcome.status} (${outcome.reason || '-'})`
          );
        }
        results.push({ eventKey: event.eventKey, status: outcome.status });
      } catch (err) {
        console.error(
          `[Threads Webhook] error ${event.eventKey}: ${String(err?.message || err).slice(0, 200)}`
        );
        results.push({ eventKey: event.eventKey, status: 'error' });
      }
    }

    return sendJson(res, 200, {
      ok: true,
      received: events.length,
      results,
    });
  });

  // Owner-authenticated Automation Management APIs
  router.get('/api/automations/status', (req, res) => {
    return sendJson(res, 200, getAutomationStatus({ db, config, env, meta }));
  });

  router.get('/api/automations/rules', (req, res) => {
    const rows = db
      .prepare('SELECT * FROM auto_reply_rules ORDER BY priority DESC, created_at DESC')
      .all();
    return sendJson(res, 200, { rules: rows.map(formatRule) });
  });

  router.post('/api/automations/rules', jsonBody, (req, res) => {
    const checked = validateRuleInput(req.body ?? {});
    if (!checked.ok) return sendError(res, 400, checked.error);
    const v = checked.value;
    if (v.channelId) {
      const ch = db.prepare('SELECT id FROM channels WHERE id = ?').get(v.channelId);
      if (!ch) return sendError(res, 400, 'Channel yang dipilih tidak ditemukan.');
    }
    const id = makeId('ar');
    const now = nowUtcIso();
    db.prepare(
      `INSERT INTO auto_reply_rules (
        id, name, platform, channel_id, target_media_id, keywords_json, match_mode,
        top_level_only, reply_comment_enabled, reply_comment_text, dm_enabled, dm_text,
        dm_link_url, cooldown_minutes, priority, enabled, hit_count, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`
    ).run(
      id,
      v.name,
      v.platform,
      v.channelId,
      v.targetMediaId,
      JSON.stringify(v.keywords),
      v.matchMode,
      v.topLevelOnly,
      v.replyCommentEnabled,
      v.replyCommentText,
      v.dmEnabled,
      v.dmText,
      v.dmLinkUrl,
      v.cooldownMinutes,
      v.priority,
      v.enabled,
      now,
      now
    );
    const created = db.prepare('SELECT * FROM auto_reply_rules WHERE id = ?').get(id);
    return sendJson(res, 201, { rule: formatRule(created) });
  });

  router.put('/api/automations/rules/:id', jsonBody, (req, res) => {
    const existing = db.prepare('SELECT * FROM auto_reply_rules WHERE id = ?').get(req.params.id);
    if (!existing) return sendError(res, 404, 'Aturan tidak ditemukan.');
    const checked = validateRuleInput(req.body ?? {}, existing);
    if (!checked.ok) return sendError(res, 400, checked.error);
    const v = checked.value;
    if (v.channelId) {
      const ch = db.prepare('SELECT id FROM channels WHERE id = ?').get(v.channelId);
      if (!ch) return sendError(res, 400, 'Channel yang dipilih tidak ditemukan.');
    }
    db.prepare(
      `UPDATE auto_reply_rules
       SET name = ?, platform = ?, channel_id = ?, target_media_id = ?, keywords_json = ?,
           match_mode = ?, top_level_only = ?, reply_comment_enabled = ?, reply_comment_text = ?,
           dm_enabled = ?, dm_text = ?, dm_link_url = ?, cooldown_minutes = ?, priority = ?,
           enabled = ?, updated_at = ?
       WHERE id = ?`
    ).run(
      v.name,
      v.platform,
      v.channelId,
      v.targetMediaId,
      JSON.stringify(v.keywords),
      v.matchMode,
      v.topLevelOnly,
      v.replyCommentEnabled,
      v.replyCommentText,
      v.dmEnabled,
      v.dmText,
      v.dmLinkUrl,
      v.cooldownMinutes,
      v.priority,
      v.enabled,
      nowUtcIso(),
      existing.id
    );
    const updated = db.prepare('SELECT * FROM auto_reply_rules WHERE id = ?').get(existing.id);
    return sendJson(res, 200, { rule: formatRule(updated) });
  });

  router.delete('/api/automations/rules/:id', (req, res) => {
    const info = db.prepare('DELETE FROM auto_reply_rules WHERE id = ?').run(req.params.id);
    if (info.changes === 0) return sendError(res, 404, 'Aturan tidak ditemukan.');
    return sendJson(res, 200, { deleted: true });
  });

  router.get('/api/automations/logs', (req, res) => {
    const limitRaw = Number(res.locals.url.searchParams.get('limit'));
    const limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(200, Math.floor(limitRaw))) : 60;
    const platform = String(res.locals.url.searchParams.get('platform') || '').toLowerCase();
    const source = String(res.locals.url.searchParams.get('source') || '').toLowerCase();

    const where = [];
    const params = [];
    if (platform === 'instagram' || platform === 'facebook' || platform === 'threads') {
      where.push('platform = ?');
      params.push(platform);
    }
    if (source === 'webhook' || source === 'simulator') {
      where.push('source = ?');
      params.push(source);
    }
    const sql = `SELECT * FROM auto_reply_logs${where.length ? ' WHERE ' + where.join(' AND ') : ''} ORDER BY created_at DESC LIMIT ?`;
    params.push(limit);
    const rows = db.prepare(sql).all(...params);
    return sendJson(res, 200, { logs: rows.map(formatLog) });
  });

  // Dry-run simulator so owner can test keywords & templates safely without calling Meta API
  router.post('/api/automations/simulate', jsonBody, async (req, res) => {
    const body = req.body ?? {};
    const platform = String(body.platform || 'instagram').toLowerCase();
    if (!['instagram', 'facebook', 'threads'].includes(platform)) {
      return sendError(res, 400, 'Platform simulasi wajib instagram, facebook, atau threads.');
    }
    const text = String(body.commentText || '').trim();
    if (!text) return sendError(res, 400, 'Teks komentar uji wajib diisi.');
    const rawName = String(body.commenterName || 'budi').trim().slice(0, 80);
    const isHandlePlatform = platform === 'instagram' || platform === 'threads';
    const username = isHandlePlatform ? rawName.replace(/^@+/, '') : '';
    const displayName = isHandlePlatform && username ? `@${username}` : rawName;

    const outcome = await processCommentEvent({
      db,
      config,
      env,
      fetchImpl: fetchImpl || globalThis.fetch,
      source: 'simulator',
      forceDryRun: true,
      event: {
        platform,
        channelId: String(body.channelId || '').trim(),
        commentId: `sim_${Date.now()}`,
        mediaId: String(body.mediaId || '').trim(),
        commenterId: `sim_user_${username || rawName}`.toLowerCase(),
        commenterUsername: username,
        commenterName: displayName,
        text,
        isNestedReply: Boolean(body.isNestedReply),
      },
    });
    return sendJson(res, 200, outcome);
  });
};
