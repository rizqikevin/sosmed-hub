'use strict';

const fs = require('node:fs/promises');
const { resolveSafeMediaPath, sniffMediaType } = require('../lib/media');

const maxImageBytes = 12 * 1024 * 1024;

class ImageError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function readImage(db, config, id) {
  const asset = db.prepare('SELECT * FROM media_assets WHERE id = ?').get(id);
  const path = asset && resolveSafeMediaPath(config.mediaDir, asset.stored_name);
  if (!path || !['image/png', 'image/jpeg', 'image/webp'].includes(asset.mime_type)) {
    throw new ImageError(422, 'Pilih gambar PNG, JPG, atau WebP dari pustaka.');
  }
  try {
    if ((await fs.stat(path)).size > maxImageBytes) throw new ImageError(422, 'Gambar referensi melebihi 12 MB.');
    return { buffer: await fs.readFile(path), asset };
  } catch (error) {
    if (error instanceof ImageError) throw error;
    throw new ImageError(422, 'File gambar tidak ditemukan di penyimpanan.');
  }
}

async function readProviderJson(response) {
  const limit = 17 * 1024 * 1024;
  const reader = response.body.getReader();
  const chunks = [];
  let bytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.length;
      if (bytes > limit) throw new ImageError(502, 'Respons gambar melebihi batas ukuran.');
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } finally {
    await reader.cancel().catch(() => {});
  }
}

async function generateImage(ai, fetchImpl, { prompt, ratio, inputs }) {
  if (!ai.apiKey || !ai.model) throw new ImageError(503, 'Atur IMAGE_AI_API_KEY dan IMAGE_AI_MODEL di server.');
  if (inputs.length && !ai.edits) throw new ImageError(422, 'Provider gambar ini belum mendukung edit atau referensi.');
  const base = URL.parse(ai.baseUrl.replace(/\/+$/, '') + '/');
  if (!base || base.username || base.password || base.search || base.hash ||
      (base.protocol !== 'https:' && !(base.protocol === 'http:' &&
        ['localhost', '127.0.0.1', '[::1]'].includes(base.hostname)))) {
    throw new ImageError(503, 'IMAGE_AI_BASE_URL harus HTTPS atau HTTP loopback.');
  }
  const params = { model: ai.model, prompt, size: ratio === '4:5' ? '1024x1536' : '1024x1024', n: 1 };
  const headers = { Authorization: 'Bearer ' + ai.apiKey };
  let body;
  if (inputs.length) {
    body = new FormData();
    for (const [key, value] of Object.entries(params)) body.append(key, String(value));
    for (const { asset, buffer } of inputs) {
      body.append('image[]', new Blob([buffer], { type: asset.mime_type }), asset.stored_name);
    }
  } else {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(params);
  }

  try {
    const response = await fetchImpl(new URL(inputs.length ? 'images/edits' : 'images/generations', base).href, {
      method: 'POST', headers, body, redirect: 'error',
      signal: AbortSignal.timeout(Math.max(1000, Math.min(300000, ai.timeoutMs || 120000))),
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      if (response.status === 429) throw new ImageError(503, 'Provider gambar mencapai batas permintaan. Coba kembali.');
      if ([401, 403].includes(response.status)) throw new ImageError(502, 'Provider menolak akses. Periksa kunci dan izin model gambar.');
      if ([400, 404, 405, 422, 501].includes(response.status)) {
        throw new ImageError(502, inputs.length
          ? 'Provider menolak edit atau referensi. Periksa dukungan images/edits.'
          : 'Provider menolak generasi. Periksa model, ukuran, dan dukungan images/generations.');
      }
      throw new ImageError(502, 'Provider gagal menghasilkan gambar.');
    }
    const result = await readProviderJson(response);
    const encoded = result?.data?.[0]?.b64_json;
    const buffer = typeof encoded === 'string' && /^[A-Za-z0-9+/]+={0,2}$/.test(encoded)
      ? Buffer.from(encoded, 'base64') : null;
    const type = buffer && sniffMediaType(buffer);
    if (!type || !['png', 'jpg', 'webp'].includes(type.ext) || buffer.length > maxImageBytes) {
      throw new ImageError(502, 'Provider harus mengembalikan gambar PNG, JPG, atau WebP dalam b64_json.');
    }
    return { buffer, ext: type.ext };
  } catch (error) {
    if (error instanceof ImageError) throw error;
    if (error.name === 'TimeoutError' || error.name === 'AbortError') {
      throw new ImageError(504, 'Waktu tunggu provider gambar habis. Coba ulang slide ini.');
    }
    throw new ImageError(502, 'Gagal membaca respons provider gambar.');
  }
}

module.exports = { generateImage, ImageError, maxImageBytes, readImage };
