'use strict';

const crypto = require('node:crypto');

function isAllowedLocalHost(hostname) {
  const h = String(hostname || '').toLowerCase();
  if (
    h === 'localhost' ||
    h === '127.0.0.1' ||
    h === '[::1]' ||
    h === '::1' ||
    h === 'host.docker.internal' ||
    h === 'sosmedhub-n8n'
  ) {
    return true;
  }
  if (h.endsWith('.local') || h.endsWith('.ts.net')) {
    return true;
  }
  const ipv4 = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!ipv4) return false;
  const octets = ipv4.slice(1).map(Number);
  if (octets.some((n) => n < 0 || n > 255)) return false;
  const [a, b] = octets;
  // RFC1918 private networks
  if (a === 10) return true;
  if (a === 192 && b === 168) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  // Tailscale CGNAT 100.64.0.0/10
  if (a === 100 && b >= 64 && b <= 127) return true;
  // Loopback 127.0.0.0/8
  if (a === 127) return true;
  return false;
}

function validateWebhookUrl(rawUrl, { allowLocal = false } = {}) {
  if (!rawUrl || typeof rawUrl !== 'string') return { ok: false, error: 'URL webhook kosong.' };
  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { ok: false, error: 'Format URL webhook tidak valid.' };
  }
  const host = parsed.hostname.toLowerCase();

  if (parsed.protocol === 'https:') {
    if (!allowLocal && (['localhost', '0.0.0.0', '127.0.0.1', '[::1]'].includes(host) || host.endsWith('.local'))) {
      return { ok: false, error: 'Hostname webhook tidak diizinkan.' };
    }
    if (host === '0.0.0.0') {
      return { ok: false, error: 'Hostname webhook tidak diizinkan.' };
    }
    return { ok: true, url: parsed.toString() };
  }

  if (allowLocal && parsed.protocol === 'http:' && isAllowedLocalHost(host)) {
    return { ok: true, url: parsed.toString(), local: true };
  }

  if (parsed.protocol !== 'https:') {
    return {
      ok: false,
      error: allowLocal
        ? 'Webhook HTTP hanya diizinkan untuk localhost/Docker/LAN/Tailscale. Host publik wajib HTTPS.'
        : 'Webhook wajib menggunakan protokol HTTPS yang aman (atau aktifkan ALLOW_LOCAL_WEBHOOKS=true untuk n8n lokal).',
    };
  }
  return { ok: false, error: 'URL webhook tidak diizinkan.' };
}

async function publishWebhook({ webhookUrl, secret = '', payload, allowLocal = false, fetchImpl = globalThis.fetch }) {
  const checked = validateWebhookUrl(webhookUrl, { allowLocal });
  if (!checked.ok) throw new Error(checked.error);
  if (typeof fetchImpl !== 'function') throw new Error('fetch tidak tersedia di runtime Node.');

  const body = JSON.stringify(payload);
  const timestamp = String(Math.floor(Date.now() / 1000));
  const headers = {
    'Content-Type': 'application/json',
    'X-SosmedHub-Event': 'post.publish',
    'X-SosmedHub-Idempotency': String(payload.idempotencyKey || ''),
    'X-SosmedHub-Timestamp': timestamp,
  };
  if (secret) {
    const sig = crypto.createHmac('sha256', secret).update(body).digest('hex');
    headers['X-SosmedHub-Signature'] = `sha256=${sig}`;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30_000);
  try {
    const res = await fetchImpl(checked.url, { method: 'POST', headers, body, signal: controller.signal });
    const text = await res.text().catch(() => '');
    if (!res.ok) {
      const err = new Error(`Webhook gagal (${res.status}): ${text.slice(0, 240)}`);
      if (Number.isInteger(res?.status)) err.httpStatus = res.status;
      throw err;
    }
    let parsedJson = null;
    try {
      parsedJson = text ? JSON.parse(text) : null;
    } catch {
      parsedJson = null;
    }
    const remoteId = parsedJson?.externalId || parsedJson?.id || '';
    return {
      externalId: remoteId
        ? String(remoteId).slice(0, 120)
        : `wh_${crypto.createHash('sha256').update(body).digest('hex').slice(0, 10)}`,
      response: {
        httpStatus: res.status,
        remoteId: remoteId ? String(remoteId).slice(0, 120) : null,
        duplicated: Boolean(parsedJson?.duplicated),
        snippet: text.slice(0, 200),
      },
    };
  } finally {
    clearTimeout(timer);
  }
}

module.exports = {
  isAllowedLocalHost,
  validateWebhookUrl,
  publishWebhook,
};
