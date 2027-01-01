'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { makeId } = require('./db');
const { nowUtcIso } = require('./config');

/**
 * Inspect magic bytes to prevent spoofing extension/MIME type (INV-05).
 */
function sniffMediaType(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) return null;

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) {
    return { mime: 'image/png', ext: 'png', kind: 'image' };
  }
  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { mime: 'image/jpeg', ext: 'jpg', kind: 'image' };
  }
  // WebP: RIFF....WEBP
  if (
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return { mime: 'image/webp', ext: 'webp', kind: 'image' };
  }
  // GIF: GIF87a / GIF89a
  if (buffer.subarray(0, 6).toString('ascii').match(/^GIF8[79]a$/)) {
    return { mime: 'image/gif', ext: 'gif', kind: 'image' };
  }
  // MP4 / MOV: ....ftyp
  if (buffer.subarray(4, 8).toString('ascii') === 'ftyp') {
    const brand = buffer.subarray(8, 12).toString('ascii').toLowerCase();
    if (brand.startsWith('qt')) {
      return { mime: 'video/quicktime', ext: 'mov', kind: 'video' };
    }
    return { mime: 'video/mp4', ext: 'mp4', kind: 'video' };
  }
  return null;
}

function probeMediaMetadata(filePath) {
  try {
    const out = execFileSync(
      'ffprobe',
      ['-v', 'quiet', '-print_format', 'json', '-show_format', '-show_streams', filePath],
      { timeout: 5000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }
    );
    const json = JSON.parse(out);
    const vStream = (json.streams || []).find((s) => s.codec_type === 'video');
    const width = vStream?.width ? Number(vStream.width) : null;
    const height = vStream?.height ? Number(vStream.height) : null;
    const durRaw = vStream?.duration ?? json.format?.duration;
    const durationSec = durRaw && Number.isFinite(Number(durRaw)) ? Number(Number(durRaw).toFixed(2)) : null;
    return { width, height, durationSec };
  } catch {
    return { width: null, height: null, durationSec: null };
  }
}

function extractVideoThumbnail(videoPath, thumbPath) {
  if (!videoPath || !thumbPath || !fs.existsSync(videoPath)) return false;
  for (const ss of ['0.5', '0']) {
    try {
      execFileSync(
        'ffmpeg',
        [
          '-y',
          '-ss',
          ss,
          '-i',
          videoPath,
          '-frames:v',
          '1',
          '-vf',
          'scale=trunc(iw/2)*2:trunc(ih/2)*2',
          '-q:v',
          '3',
          thumbPath,
        ],
        { timeout: 10000, stdio: ['ignore', 'ignore', 'ignore'] }
      );
      if (fs.existsSync(thumbPath) && fs.statSync(thumbPath).size > 0) {
        return true;
      }
    } catch {
      // Coba ulang pada timestamp berikutnya (0 detik) untuk video pendek.
    }
  }
  return false;
}

function ensureVideoThumbnail(db, config, asset) {
  if (!asset || asset.media_kind !== 'video') return '';
  if (asset.thumbnail_name) {
    const existingPath = resolveSafeMediaPath(config.mediaDir, asset.thumbnail_name);
    if (existingPath && fs.existsSync(existingPath)) {
      return asset.thumbnail_name;
    }
  }
  const videoPath = resolveSafeMediaPath(config.mediaDir, asset.stored_name);
  if (!videoPath || !fs.existsSync(videoPath)) return '';
  const thumbName = `${asset.id}.thumb.jpg`;
  const thumbPath = resolveSafeMediaPath(config.mediaDir, thumbName);
  if (!thumbPath) return '';
  if (!extractVideoThumbnail(videoPath, thumbPath)) return '';
  db.prepare('UPDATE media_assets SET thumbnail_name = ? WHERE id = ?').run(thumbName, asset.id);
  return thumbName;
}

function resolveSafeMediaPath(mediaDir, storedName) {
  if (!storedName || typeof storedName !== 'string') return null;
  if (storedName.includes('/') || storedName.includes('\\') || storedName.includes('..')) return null;
  const resolvedBase = path.resolve(mediaDir);
  const full = path.resolve(resolvedBase, path.basename(storedName));
  if (!full.startsWith(resolvedBase + path.sep)) return null;
  return full;
}

function sanitizeDisplayName(name) {
  const base = path.basename(String(name || 'media'));
  return base.replace(/[\r\n\t\0<>:"|?*]/g, '_').slice(0, 120) || 'media';
}

function normalizeBaseUrl(rawUrl, { requireHttps = true, allowLocal = false } = {}) {
  if (!rawUrl || typeof rawUrl !== 'string') return { ok: false, error: 'Base URL kosong.' };
  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { ok: false, error: 'Format Base URL tidak valid.' };
  }
  const host = parsed.hostname.toLowerCase();
  if (requireHttps && parsed.protocol !== 'https:') {
    return { ok: false, error: 'PUBLIC_BASE_URL wajib HTTPS untuk Meta Graph API.' };
  }
  if (!['https:', 'http:'].includes(parsed.protocol)) {
    return { ok: false, error: 'Protokol Base URL harus HTTP/HTTPS.' };
  }
  if (!allowLocal && (host === 'localhost' || host === '0.0.0.0' || host === '127.0.0.1' || host === '[::1]' || host.endsWith('.local'))) {
    return { ok: false, error: 'PUBLIC_BASE_URL tidak boleh menunjuk localhost/private host.' };
  }
  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  return { ok: true, baseUrl: `${parsed.origin}${cleanPath}`, origin: parsed.origin };
}

function getSigningSecret(env = process.env) {
  const direct = String(env.PUBLIC_MEDIA_SECRET || '').trim();
  if (direct) return direct;
  return String(env.WEBHOOK_SECRET || '').trim();
}

function computePublicMediaSignature({ mediaId, exp, filename, secret }) {
  const msg = `media:${mediaId}:${exp}:${filename}`;
  return crypto.createHmac('sha256', secret).update(msg).digest('hex');
}

function signPublicMediaUrl({ baseUrl, media, secret, ttlSec = 3600, nowSec = Math.floor(Date.now() / 1000) }) {
  const safeFilename = path.basename(String(media.stored_name || `${media.id}.bin`));
  const exp = nowSec + Math.max(60, Math.floor(Number(ttlSec) || 3600));
  const sig = computePublicMediaSignature({ mediaId: media.id, exp, filename: safeFilename, secret });
  return `${baseUrl}/api/public/media/${encodeURIComponent(media.id)}/${exp}/${sig}/${encodeURIComponent(safeFilename)}`;
}

function verifyPublicMediaSignature({ mediaId, exp, sig, filename, secret, nowSec = Math.floor(Date.now() / 1000) }) {
  if (!secret || typeof secret !== 'string') return { ok: false, error: 'PUBLIC_MEDIA_SECRET belum dikonfigurasi.' };
  const expNum = Number(exp);
  if (!Number.isInteger(expNum) || expNum < nowSec) {
    return { ok: false, error: 'Tautan media sudah kedaluwarsa.' };
  }
  if (!sig || !/^[a-f0-9]{64}$/i.test(String(sig))) {
    return { ok: false, error: 'Signature media tidak valid.' };
  }
  const expected = computePublicMediaSignature({ mediaId, exp: expNum, filename, secret });
  const a = Buffer.from(expected, 'hex');
  const b = Buffer.from(String(sig).toLowerCase(), 'hex');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { ok: false, error: 'Signature media tidak cocok.' };
  }
  return { ok: true, exp: expNum };
}

/**
 * Resolve HTTPS public URLs (for Meta/external crawlers) and optional local URLs (for self-hosted Docker n8n).
 * Never returns http://localhost in `publicMediaUrls`.
 */
function buildMediaUrlsForDispatch({ mediaList = [], config, env = process.env, nowSec } = {}) {
  const warnings = [];
  const secret = getSigningSecret(env);
  const publicBaseRaw = config?.publicBaseUrl || String(env.PUBLIC_BASE_URL || '').trim();
  const localBaseRaw = config?.webhookLocalMediaBase || String(env.WEBHOOK_LOCAL_MEDIA_BASE || '').trim();

  let validPublicBase = null;
  if (publicBaseRaw) {
    const chk = normalizeBaseUrl(publicBaseRaw, { requireHttps: true, allowLocal: false });
    if (chk.ok) validPublicBase = chk.baseUrl;
    else warnings.push(chk.error);
  }

  let validLocalBase = null;
  if (localBaseRaw && config?.allowLocalWebhooks) {
    const chk = normalizeBaseUrl(localBaseRaw, { requireHttps: false, allowLocal: true });
    if (chk.ok) validLocalBase = chk.baseUrl;
    else warnings.push(`WEBHOOK_LOCAL_MEDIA_BASE diabaikan: ${chk.error}`);
  }

  if (validPublicBase && !secret && mediaList.length > 0) {
    warnings.push('PUBLIC_MEDIA_SECRET / WEBHOOK_SECRET kosong; tautan /api/media/:id/file tidak bertanda tangan.');
  }

  const items = mediaList.map((m) => {
    let publicUrl = '';
    let thumbnailUrl = '';
    if (validPublicBase) {
      publicUrl = secret
        ? signPublicMediaUrl({
            baseUrl: validPublicBase,
            media: m,
            secret,
            ttlSec: config?.publicMediaTtlSec || 3600,
            nowSec,
          })
        : `${validPublicBase}/api/media/${encodeURIComponent(m.id)}/file`;
      if (m.media_kind === 'video' && m.thumbnail_name) {
        thumbnailUrl = secret
          ? signPublicMediaUrl({
              baseUrl: validPublicBase,
              media: { id: m.id, stored_name: m.thumbnail_name },
              secret,
              ttlSec: config?.publicMediaTtlSec || 3600,
              nowSec,
            })
          : `${validPublicBase}/api/media/${encodeURIComponent(m.id)}/thumbnail`;
      }
    }
    const localUrl = validLocalBase ? `${validLocalBase}/api/media/${encodeURIComponent(m.id)}/file` : '';
    const localThumbnailUrl =
      validLocalBase && m.media_kind === 'video' && m.thumbnail_name
        ? `${validLocalBase}/api/media/${encodeURIComponent(m.id)}/thumbnail`
        : '';
    return {
      id: m.id,
      name: m.original_name,
      mimeType: m.mime_type,
      kind: m.media_kind,
      sizeBytes: m.size_bytes,
      width: m.width ?? null,
      height: m.height ?? null,
      durationSec: m.duration_sec ?? null,
      altText: m.alt_text || '',
      url: publicUrl || null,
      localUrl: localUrl || null,
      thumbnailUrl: thumbnailUrl || null,
      localThumbnailUrl: localThumbnailUrl || null,
      signed: Boolean(validPublicBase && secret),
    };
  });

  const publicMediaItems = items.filter((it) => Boolean(it.url));
  const publicMediaUrls = publicMediaItems.map((it) => it.url);
  const localMediaUrls = items.map((it) => it.localUrl).filter(Boolean);

  return {
    items,
    publicMediaItems,
    publicMediaUrls,
    localMediaUrls,
    publicBaseReady: Boolean(validPublicBase),
    signed: Boolean(validPublicBase && secret),
    warnings,
  };
}

/**
 * Parse single HTTP byte Range header ("bytes=start-end", "bytes=start-", "bytes=-suffix").
 */
function parseByteRange(rangeHeader, totalSize) {
  if (!rangeHeader || typeof rangeHeader !== 'string') return null;
  const m = rangeHeader.trim().match(/^bytes=(\d*)-(\d*)$/i);
  if (!m) return { invalid: true };
  const [, startStr, endStr] = m;
  if (startStr === '' && endStr === '') return { invalid: true };
  if (totalSize <= 0) return { invalid: true };

  let start;
  let end;
  if (startStr === '') {
    const suffix = Number(endStr);
    if (!Number.isFinite(suffix) || suffix <= 0) return { invalid: true };
    start = Math.max(0, totalSize - suffix);
    end = totalSize - 1;
  } else {
    start = Number(startStr);
    end = endStr === '' ? totalSize - 1 : Number(endStr);
  }
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || start >= totalSize || end < start) {
    return { invalid: true };
  }
  return { start, end: Math.min(end, totalSize - 1) };
}

function saveMediaBuffer(db, config, { buffer, originalName, altText = '', tags = [] }) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new Error('File media kosong.');
  }
  if (buffer.length > config.maxUploadBytes) {
    const err = new Error(`Ukuran file melebihi batas ${Math.round(config.maxUploadBytes / (1024 * 1024))} MB.`);
    err.statusCode = 413;
    throw err;
  }
  const sniffed = sniffMediaType(buffer);
  if (!sniffed) {
    const err = new Error('Format file tidak didukung. Gunakan PNG, JPG, WebP, GIF, MP4, atau MOV yang valid.');
    err.statusCode = 415;
    throw err;
  }

  const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');
  const existing = db.prepare('SELECT * FROM media_assets WHERE sha256 = ?').get(sha256);
  if (existing) {
    if (existing.media_kind === 'video' && !existing.thumbnail_name) {
      ensureVideoThumbnail(db, config, existing);
      return { asset: db.prepare('SELECT * FROM media_assets WHERE id = ?').get(existing.id), deduplicated: true };
    }
    return { asset: existing, deduplicated: true };
  }

  const id = makeId('med');
  const storedName = `${id}.${sniffed.ext}`;
  const destPath = resolveSafeMediaPath(config.mediaDir, storedName);
  if (!destPath) throw new Error('Gagal menentukan path penyimpanan aman.');

  fs.mkdirSync(config.mediaDir, { recursive: true });
  fs.writeFileSync(destPath, buffer);

  const meta = probeMediaMetadata(destPath);
  const now = nowUtcIso();
  const safeName = sanitizeDisplayName(originalName || storedName);
  const tagsJson = JSON.stringify(Array.isArray(tags) ? tags.map(String).slice(0, 12) : []);

  db.prepare(`
    INSERT INTO media_assets (id, original_name, stored_name, mime_type, media_kind, size_bytes, sha256, width, height, duration_sec, alt_text, tags_json, thumbnail_name, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?)
  `).run(
    id,
    safeName,
    storedName,
    sniffed.mime,
    sniffed.kind,
    buffer.length,
    sha256,
    meta.width,
    meta.height,
    meta.durationSec,
    String(altText || '').slice(0, 300),
    tagsJson,
    now
  );

  if (sniffed.kind === 'video') {
    ensureVideoThumbnail(db, config, {
      id,
      stored_name: storedName,
      media_kind: 'video',
      thumbnail_name: '',
    });
  }

  return { asset: db.prepare('SELECT * FROM media_assets WHERE id = ?').get(id), deduplicated: false };
}

function deleteMediaAsset(db, config, mediaId) {
  const asset = db.prepare('SELECT * FROM media_assets WHERE id = ?').get(mediaId);
  if (!asset) return { found: false };

  const activeRefs = db
    .prepare(
      `SELECT COUNT(*) AS c FROM post_media pm
       JOIN post_targets pt ON pt.post_id = pm.post_id
       WHERE pm.media_id = ? AND pt.status IN ('scheduled', 'publishing', 'published')`
    )
    .get(mediaId).c;

  if (activeRefs > 0) {
    return {
      found: true,
      blocked: true,
      error: `Media masih terpasang pada ${activeRefs} jadwal/postingan aktif. Lepaskan dari post terlebih dahulu.`,
    };
  }

  db.prepare('DELETE FROM post_media WHERE media_id = ?').run(mediaId);
  db.prepare('DELETE FROM media_assets WHERE id = ?').run(mediaId);

  const full = resolveSafeMediaPath(config.mediaDir, asset.stored_name);
  if (full && fs.existsSync(full)) {
    fs.unlinkSync(full);
  }
  if (asset.thumbnail_name) {
    const thumbFull = resolveSafeMediaPath(config.mediaDir, asset.thumbnail_name);
    if (thumbFull && fs.existsSync(thumbFull)) {
      fs.unlinkSync(thumbFull);
    }
  }
  return { found: true, deleted: true };
}

module.exports = {
  sniffMediaType,
  extractVideoThumbnail,
  ensureVideoThumbnail,
  resolveSafeMediaPath,
  sanitizeDisplayName,
  normalizeBaseUrl,
  getSigningSecret,
  signPublicMediaUrl,
  verifyPublicMediaSignature,
  buildMediaUrlsForDispatch,
  parseByteRange,
  saveMediaBuffer,
  deleteMediaAsset,
};
