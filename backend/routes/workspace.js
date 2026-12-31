'use strict';

const { nowUtcIso, utcToLocalParts } = require('../../lib/config');
const { listPlatforms } = require('../../lib/platforms');
const { aiSetupHint } = require('../ai');
const { scanReadyBundles, readSafeBundle } = require('../../lib/importer');
const { exportTargetsCsv, exportWorkspaceJson, importWorkspaceJson } = require('../../lib/export');
const { buildRuntimeSummary, formatChannel, buildAnalytics, loadDemoDrafts } = require('../workspace');
const { sendJson, jsonBody, jsonParser } = require('../http');

module.exports = function registerWorkspace(router, { db, config, env, meta }) {
  router.get('/api/health', (req, res) => {
    return sendJson(res, 200, {
      ok: true,
      tzLabel: config.tzLabel,
      tzOffsetMinutes: config.tzOffsetMinutes,
      livePublishEnabled: config.livePublishEnabled,
      runtime: buildRuntimeSummary(config, env, meta),
      nowUtc: nowUtcIso(),
      nowLocal: utcToLocalParts(new Date(), config.tzOffsetMinutes),
      counts: {
        channels: db.prepare('SELECT COUNT(*) AS c FROM channels').get().c,
        posts: db.prepare('SELECT COUNT(*) AS c FROM posts').get().c,
        targets: db.prepare('SELECT COUNT(*) AS c FROM post_targets').get().c,
        media: db.prepare('SELECT COUNT(*) AS c FROM media_assets').get().c,
      },
    });
  });

  router.get('/api/bootstrap', (req, res) => {
    const channels = db
      .prepare('SELECT * FROM channels ORDER BY sort_order ASC, created_at ASC')
      .all()
      .map((c) => formatChannel(db, c, config, env));
    return sendJson(res, 200, {
      tzLabel: config.tzLabel,
      tzOffsetMinutes: config.tzOffsetMinutes,
      livePublishEnabled: config.livePublishEnabled,
      runtime: buildRuntimeSummary(config, env, meta),
      aiSetupHint: aiSetupHint(config.ai),
      importBaseDir: config.importBaseDir,
      nowLocal: utcToLocalParts(new Date(), config.tzOffsetMinutes),
      meta: meta.status(),
      platforms: listPlatforms(),
      channels,
      analytics: buildAnalytics(db, config),
    });
  });

  router.get('/api/importer/scan', (req, res) => {
    return sendJson(res, 200, scanReadyBundles(config));
  });

  router.post('/api/importer/load', jsonBody, (req, res) => {
    const body = req.body ?? {};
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
  });

  router.get('/api/analytics', (req, res) => {
    return sendJson(res, 200, buildAnalytics(db, config));
  });

  router.get('/api/logs', (req, res) => {
    const limit = Math.max(1, Math.min(200, Number(res.locals.url.searchParams.get('limit')) || 80));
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
  });

  router.get('/api/export', (req, res) => {
    const format = (res.locals.url.searchParams.get('format') || 'json').toLowerCase();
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
  });

  router.post('/api/import', jsonParser(10 * 1024 * 1024), (req, res) => {
    const body = req.body ?? {};
    const counts = importWorkspaceJson(db, body);
    return sendJson(res, 200, { imported: counts });
  });

  router.post('/api/demo/load', (req, res) => {
    return sendJson(res, 200, loadDemoDrafts(db, config));
  });
  router.delete('/api/demo', (req, res) => {
    const resDel = db.prepare('DELETE FROM posts WHERE is_demo = 1').run();
    return sendJson(res, 200, { deletedPosts: resDel.changes });
  });
};
