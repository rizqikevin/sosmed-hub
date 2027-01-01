'use strict';

const fs = require('node:fs');
const express = require('express');
const { sendJson, sendError, jsonParser } = require('../http');
const { signedMedia } = require('../middleware/auth');
const {
  saveMediaBuffer, deleteMediaAsset, resolveSafeMediaPath, getSigningSecret,
  verifyPublicMediaSignature, parseByteRange, ensureVideoThumbnail,
} = require('../../lib/media');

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

function mediaDetails(m) {
  return {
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
    thumbnailUrl: m.media_kind === 'video' && m.thumbnail_name ? `/api/media/${encodeURIComponent(m.id)}/thumbnail` : null,
    createdAt: m.created_at,
  };
}

module.exports = function register(router, { db, config, env }) {
  router.get('/api/media', (req, res) => {
    const rows = db.prepare(`
      SELECT m.*, (SELECT COUNT(*) FROM post_media pm WHERE pm.media_id = m.id) AS usage_count
      FROM media_assets m ORDER BY m.created_at DESC
    `).all();
    return sendJson(res, 200, { media: rows.map(m => ({ ...mediaDetails(m), usageCount: Number(m.usage_count) })) });
  });

  const isJsonUpload = req => String(req.headers['content-type'] || '').includes('application/json');
  const jsonUpload = jsonParser(Math.ceil(config.maxUploadBytes * 1.4));
  const rawUpload = express.raw({ type: () => true, limit: config.maxUploadBytes, inflate: false });
  router.post('/api/media/upload', (req, res, next) => {
    return (isJsonUpload(req) ? jsonUpload : rawUpload)(req, res, next);
  }, (req, res) => {
    let buffer, originalName, altText = '';
    if (isJsonUpload(req)) {
      const body = req.body ?? {};
      if (!body.dataBase64 || typeof body.dataBase64 !== 'string') {
        return sendError(res, 400, 'dataBase64 wajib diisi.');
      }
      buffer = Buffer.from(body.dataBase64.replace(/^data:[^;]+;base64,/, ''), 'base64');
      originalName = String(body.originalName || 'media');
      altText = String(body.altText || '');
    } else {
      buffer = req.body;
      originalName = req.headers['x-filename'] ? decodeURIComponent(String(req.headers['x-filename'])) : 'media';
    }
    const { asset, deduplicated } = saveMediaBuffer(db, config, { buffer, originalName, altText });
    return sendJson(res, deduplicated ? 200 : 201, { deduplicated, media: mediaDetails(asset) });
  });

  function serveAsset(req, res, m) {
    const fp = resolveSafeMediaPath(config.mediaDir, m.stored_name);
    if (!fp || !fs.existsSync(fp)) return sendError(res, 404, 'File media hilang di disk.');
    return serveMediaFile(req, res, fp, m);
  }

  function serveThumbnail(req, res, m) {
    if (m.media_kind !== 'video') return sendError(res, 404, 'Thumbnail hanya tersedia untuk media video.');
    const thumbName = ensureVideoThumbnail(db, config, m);
    if (!thumbName) return sendError(res, 404, 'Thumbnail video belum tersedia.');
    const fp = resolveSafeMediaPath(config.mediaDir, thumbName);
    if (!fp || !fs.existsSync(fp)) return sendError(res, 404, 'File thumbnail hilang di disk.');
    return serveMediaFile(req, res, fp, { mime_type: 'image/jpeg' });
  }

  router.get(signedMedia, (req, res) => {
    // Express already decoded each regex capture once.
    const { 0: mediaId, 1: exp, 2: sig, 3: filename } = req.params;
    if (filename.includes('/') || filename.includes('\\') || filename.includes('..')) {
      return sendError(res, 403, 'Akses path media ditolak.');
    }
    const check = verifyPublicMediaSignature({ mediaId, exp, sig, filename, secret: getSigningSecret(env) });
    if (!check.ok) return sendError(res, 403, check.error);
    const m = db.prepare('SELECT * FROM media_assets WHERE id = ?').get(mediaId);
    if (!m) return sendError(res, 404, 'Media tidak ditemukan.');
    if (m.stored_name === filename) {
      return serveAsset(req, res, m);
    }
    if (m.media_kind === 'video' && m.thumbnail_name && m.thumbnail_name === filename) {
      return serveThumbnail(req, res, m);
    }
    return sendError(res, 404, 'Media tidak ditemukan.');
  });

  router.get('/api/media/:id/file', (req, res) => {
    const m = db.prepare('SELECT * FROM media_assets WHERE id = ?').get(req.params.id);
    if (!m) return sendError(res, 404, 'Media tidak ditemukan.');
    return serveAsset(req, res, m);
  });

  router.get('/api/media/:id/thumbnail', (req, res) => {
    const m = db.prepare('SELECT * FROM media_assets WHERE id = ?').get(req.params.id);
    if (!m) return sendError(res, 404, 'Media tidak ditemukan.');
    return serveThumbnail(req, res, m);
  });

  router.delete('/api/media/:id', (req, res) => {
    const out = deleteMediaAsset(db, config, req.params.id);
    if (!out.found) return sendError(res, 404, 'Media tidak ditemukan.');
    if (out.blocked) return sendError(res, 409, out.error);
    return sendJson(res, 200, { deleted: true });
  });
};
