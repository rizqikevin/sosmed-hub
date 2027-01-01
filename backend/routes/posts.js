'use strict';

const { sendJson, sendError, jsonBody } = require('../http');
const { makeId } = require('../../lib/db');
const { hydratePost } = require('../workspace');
const { validateForPlatform, normalizePostFormat, isValidPostFormat } = require('../../lib/platforms');
const { nowUtcIso, parseToUtcIso } = require('../../lib/config');
const { findNextAvailableSlot, processTarget } = require('../../lib/scheduler');
const { resolveEffectiveMode } = require('../../lib/publishers');

module.exports = function register(router, { db, config, env, fetchImpl }) {
  function loadPost(req, res, next) {
    const row = db.prepare('SELECT * FROM posts WHERE id = ?').get(req.params.id);
    if (!row) return sendError(res, 404, 'Post tidak ditemukan.');
    res.locals.post = row;
    next();
  }

  router.get('/api/posts', (req, res) => {
    const { searchParams } = new URL(req.originalUrl, 'http://localhost');
    const statusFilter = searchParams.get('status') || '';
    const channelFilter = searchParams.get('channelId') || '';
    const platformFilter = searchParams.get('platform') || '';
    const search = (searchParams.get('q') || '').trim().toLowerCase();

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
  });

  router.post('/api/posts', jsonBody, async (req, res) => {
    const body = req.body ?? {};
    const targetsInput = Array.isArray(body.targets) ? body.targets : [];
    if (!targetsInput.length) return sendError(res, 400, 'Pilih minimal 1 akun/channel tujuan.');

    const title = String(body.title || '').trim().slice(0, 180);
    const globalCaption = String(body.globalCaption || '');
    const firstComment = String(body.firstComment || '');
    const pillar = String(body.pillar || 'Umum').trim().slice(0, 60) || 'Umum';
    const tags = Array.isArray(body.tags) ? body.tags.map((t) => String(t).trim()).filter(Boolean).slice(0, 12) : [];
    const mediaIds = Array.isArray(body.mediaIds) ? [...new Set(body.mediaIds.map(String))] : [];
    const action = ['draft', 'schedule', 'next_slot', 'publish_now'].includes(body.action) ? body.action : 'draft';
    if (!isValidPostFormat(body.postFormat)) {
      return sendError(res, 400, 'Format postingan tidak valid. Gunakan: auto, feed, carousel, atau stories.');
    }
    const defaultPostFormat = normalizePostFormat(body.postFormat);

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
      if (!isValidPostFormat(ti.postFormat)) {
        return sendError(res, 400, `Format postingan tidak valid untuk ${ch.name}. Gunakan: auto, feed, carousel, atau stories.`);
      }
      const postFormat = ti.postFormat !== undefined && ti.postFormat !== null && ti.postFormat !== ''
        ? normalizePostFormat(ti.postFormat)
        : defaultPostFormat;
      const captionOverride = ti.captionOverride !== undefined && ti.captionOverride !== null && ti.captionOverride !== '' ? String(ti.captionOverride) : null;
      const titleOverride = ti.titleOverride !== undefined && ti.titleOverride !== null && ti.titleOverride !== '' ? String(ti.titleOverride) : null;
      const fcOverride = ti.firstCommentOverride !== undefined && ti.firstCommentOverride !== null && ti.firstCommentOverride !== '' ? String(ti.firstCommentOverride) : null;

      const val = validateForPlatform(ch.platform, {
        caption: captionOverride ?? globalCaption,
        title: titleOverride ?? title,
        firstComment: fcOverride ?? (firstComment || ch.default_first_comment || ''),
        mediaCount: mediaIds.length,
        postFormat,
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
        postFormat,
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
        INSERT INTO post_targets (id, post_id, channel_id, caption_override, title_override, first_comment_override, status, scheduled_at, idempotency_key, publish_mode, post_format, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'dry_run', ?, ?, ?)
      `);
      for (const pt of preparedTargets) {
        insT.run(pt.id, postId, pt.channelId, pt.captionOverride, pt.titleOverride, pt.fcOverride, pt.status, pt.scheduledAt, makeId('idem'), pt.postFormat, now, now);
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
        publishResults.push(await processTarget(db, config, pt.id, { env, fetchImpl }));
      }
    }

    const created = hydratePost(db, db.prepare('SELECT * FROM posts WHERE id = ?').get(postId), config.tzOffsetMinutes);
    return sendJson(res, 201, { post: created, publishResults });
  });

  router.post('/api/posts/:id/duplicate', (req, res) => {
    const src = db.prepare('SELECT * FROM posts WHERE id = ?').get(req.params.id);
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
          INSERT INTO post_targets (id, post_id, channel_id, caption_override, title_override, first_comment_override, status, scheduled_at, idempotency_key, publish_mode, post_format, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, 'draft', NULL, ?, 'dry_run', ?, ?, ?)
        `).run(makeId('tgt'), newPostId, t.channel_id, t.caption_override, t.title_override, t.first_comment_override, makeId('idem'), normalizePostFormat(t.post_format), now, now);
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
    return sendJson(res, 201, { post: hydratePost(db, db.prepare('SELECT * FROM posts WHERE id = ?').get(newPostId), config.tzOffsetMinutes) });
  });

  router.get('/api/posts/:id', loadPost, (req, res) => {
    const existing = res.locals.post;
    return sendJson(res, 200, { post: hydratePost(db, existing, config.tzOffsetMinutes) });
  });

  router.put('/api/posts/:id', loadPost, jsonBody, (req, res) => {
    const postId = req.params.id;
    const existing = res.locals.post;
    const body = req.body ?? {};
    const title = body.title !== undefined ? String(body.title).trim().slice(0, 180) : existing.title;
    const globalCaption = body.globalCaption !== undefined ? String(body.globalCaption) : existing.global_caption;
    const firstComment = body.firstComment !== undefined ? String(body.firstComment) : existing.first_comment;
    const pillar = body.pillar !== undefined ? String(body.pillar).trim().slice(0, 60) || 'Umum' : existing.pillar;
    const tagsJson = Array.isArray(body.tags) ? JSON.stringify(body.tags.map(String).slice(0, 12)) : existing.tags_json;
    const mediaIds = Array.isArray(body.mediaIds) ? [...new Set(body.mediaIds.map(String))] : null;
    const targetsInput = Array.isArray(body.targets) ? body.targets : null;
    const now = nowUtcIso();
    if (!isValidPostFormat(body.postFormat)) {
      return sendError(res, 400, 'Format postingan tidak valid. Gunakan: auto, feed, carousel, atau stories.');
    }
    const hasDefaultPostFormat = body.postFormat !== undefined && body.postFormat !== null && body.postFormat !== '';
    const defaultPostFormat = hasDefaultPostFormat ? normalizePostFormat(body.postFormat) : null;

    if (mediaIds) {
      for (const mid of mediaIds) {
        if (!db.prepare('SELECT id FROM media_assets WHERE id = ?').get(mid)) {
          return sendError(res, 400, `Media tidak ditemukan: ${mid}`);
        }
      }
    }

    const effectiveMediaCount = mediaIds
      ? mediaIds.length
      : db.prepare('SELECT COUNT(*) AS c FROM post_media WHERE post_id = ?').get(postId).c;

    if (targetsInput) {
      const errs = [];
      for (const ti of targetsInput) {
        const ch = db.prepare('SELECT * FROM channels WHERE id = ?').get(String(ti.channelId || ''));
        if (!ch) return sendError(res, 400, `Channel tidak ditemukan: ${ti.channelId}`);
        if (!isValidPostFormat(ti.postFormat)) {
          return sendError(res, 400, `Format postingan tidak valid untuk ${ch.name}. Gunakan: auto, feed, carousel, atau stories.`);
        }
        const curTarget = ti.id
          ? db.prepare('SELECT * FROM post_targets WHERE id = ? AND post_id = ?').get(String(ti.id), postId)
          : null;
        const postFormat = ti.postFormat !== undefined && ti.postFormat !== null && ti.postFormat !== ''
          ? normalizePostFormat(ti.postFormat)
          : (defaultPostFormat ?? normalizePostFormat(curTarget?.post_format));
        const cap = ti.captionOverride !== undefined && ti.captionOverride !== null && ti.captionOverride !== '' ? String(ti.captionOverride) : globalCaption;
        const tit = ti.titleOverride !== undefined && ti.titleOverride !== null && ti.titleOverride !== '' ? String(ti.titleOverride) : title;
        const fc = ti.firstCommentOverride !== undefined && ti.firstCommentOverride !== null && ti.firstCommentOverride !== ''
          ? String(ti.firstCommentOverride)
          : (firstComment || ch.default_first_comment || '');
        const val = validateForPlatform(ch.platform, { caption: cap, title: tit, firstComment: fc, mediaCount: effectiveMediaCount, postFormat });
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
          db.prepare('INSERT INTO post_media (post_id, media_id, position) VALUES (?, ?, ?)').run(postId, mid, idx);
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
              const nextFormat = ti.postFormat !== undefined && ti.postFormat !== null && ti.postFormat !== ''
                ? normalizePostFormat(ti.postFormat)
                : (defaultPostFormat ?? normalizePostFormat(cur.post_format));
              db.prepare(`
                UPDATE post_targets
                SET caption_override = ?, title_override = ?, first_comment_override = ?,
                    status = ?, scheduled_at = ?, post_format = ?, updated_at = ?
                WHERE id = ?
              `).run(
                ti.captionOverride === '' ? null : ti.captionOverride ?? cur.caption_override,
                ti.titleOverride === '' ? null : ti.titleOverride ?? cur.title_override,
                ti.firstCommentOverride === '' ? null : ti.firstCommentOverride ?? cur.first_comment_override,
                nextStatus,
                nextSched,
                nextFormat,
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
            const nextFormat = ti.postFormat !== undefined && ti.postFormat !== null && ti.postFormat !== ''
              ? normalizePostFormat(ti.postFormat)
              : (defaultPostFormat ?? 'auto');
            db.prepare(`
              INSERT INTO post_targets (id, post_id, channel_id, caption_override, title_override, first_comment_override, status, scheduled_at, idempotency_key, publish_mode, post_format, created_at, updated_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'dry_run', ?, ?, ?)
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
              nextFormat,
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
  });

  router.delete('/api/posts/:id', loadPost, (req, res) => {
    const postId = req.params.id;
    db.prepare('DELETE FROM posts WHERE id = ?').run(postId);
    return sendJson(res, 200, { deleted: true });
  });
};
