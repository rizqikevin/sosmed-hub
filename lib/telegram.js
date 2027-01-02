'use strict';

const crypto = require('node:crypto');

const MAX_MESSAGE_LEN = 4000;

function getTelegramConfig(env = process.env) {
  const token = String(env.TELEGRAM_BOT_TOKEN || '').trim();
  const chatId = String(env.TELEGRAM_CHAT_ID || '').trim();
  const allowedUserIds = String(env.TELEGRAM_ALLOWED_USER_IDS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const webhookSecret = String(env.TELEGRAM_WEBHOOK_SECRET || '').trim();
  const enabled = String(env.TELEGRAM_ENABLED || (token ? 'true' : 'false')).toLowerCase() === 'true';
  return {
    enabled: Boolean(enabled && token),
    token,
    chatId,
    allowedUserIds,
    webhookSecret,
  };
}

function isAuthorizedChat(tgConfig, { chatId, userId } = {}) {
  if (!tgConfig) return false;
  const cid = chatId !== undefined && chatId !== null ? String(chatId).trim() : '';
  const uid = userId !== undefined && userId !== null ? String(userId).trim() : '';
  if (!cid && !uid) return false;
  if (tgConfig.allowedUserIds && tgConfig.allowedUserIds.length > 0) {
    return (uid && tgConfig.allowedUserIds.includes(uid)) || (cid && tgConfig.allowedUserIds.includes(cid));
  }
  if (tgConfig.chatId) {
    return cid === tgConfig.chatId || uid === tgConfig.chatId;
  }
  // Fail closed when no allowlist / chat ID is configured
  return false;
}

function verifyWebhookSecret(tgConfig, providedSecret) {
  const expected = String(tgConfig?.webhookSecret || '');
  if (!expected) return false;
  const actual = String(providedSecret || '');
  if (expected.length !== actual.length) return false;
  return crypto.timingSafeEqual(Buffer.from(expected, 'utf8'), Buffer.from(actual, 'utf8'));
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function truncateText(text, max = MAX_MESSAGE_LEN) {
  const str = String(text ?? '');
  if (str.length <= max) return str;
  return `${str.slice(0, max - 3)}...`;
}

async function sendTelegramMessage(fetchImpl, tgConfig, { chatId, text, parseMode = 'HTML' } = {}) {
  const targetChatId = String(chatId || tgConfig?.chatId || '').trim();
  if (!tgConfig?.token || !targetChatId) {
    return { ok: false, skipped: true, reason: 'Telegram bot token atau chat ID belum dikonfigurasi.' };
  }
  const fn = fetchImpl || globalThis.fetch;
  if (typeof fn !== 'function') {
    return { ok: false, skipped: true, reason: 'fetch tidak tersedia.' };
  }
  const url = `https://api.telegram.org/bot${tgConfig.token}/sendMessage`;
  const res = await fn(url, {
    method: 'POST',
    signal: AbortSignal.timeout(10000),
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      chat_id: targetChatId,
      text: truncateText(text),
      ...(parseMode ? { parse_mode: parseMode } : {}),
      disable_web_page_preview: true,
    }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || body.ok === false) {
    return { ok: false, status: res.status, error: body.description || `HTTP ${res.status}` };
  }
  return { ok: true, messageId: body.result?.message_id ?? null };
}

async function notifyTelegram(tgConfig, text, { fetchImpl, chatId, parseMode = 'HTML' } = {}) {
  try {
    if (!tgConfig?.enabled || !(chatId || tgConfig.chatId)) {
      return { ok: false, skipped: true };
    }
    return await sendTelegramMessage(fetchImpl, tgConfig, { chatId, text, parseMode });
  } catch (err) {
    // Non-blocking: notification failures must never break scheduling/publishing
    return { ok: false, error: String(err?.message || err) };
  }
}

function formatPublishNotification({ status, postTitle, channelName, platform, mode, error, scheduledLocal, attempt, maxAttempts, nextRetryLocal, ambiguous = false }) {
  const title = escapeHtml(postTitle || 'Tanpa judul');
  const ch = escapeHtml(channelName || platform || 'channel');
  if (status === 'published') {
    return [
      `<b>[SosmedHub] Berhasil Dipublikasikan</b>`,
      `Post: ${title}`,
      `Channel: ${ch} (${escapeHtml(platform || '')})`,
      `Mode: ${escapeHtml(mode || 'dry_run')}`,
    ].join('\n');
  }
  if (status === 'retrying') {
    const attemptLine = Number.isFinite(attempt)
      ? `Percobaan: ${escapeHtml(attempt)}${Number.isFinite(maxAttempts) ? `/${escapeHtml(maxAttempts)}` : ''}`
      : null;
    return [
      `<b>[SosmedHub] Menjadwalkan Ulang (Retry)</b>`,
      `Post: ${title}`,
      `Channel: ${ch} (${escapeHtml(platform || '')})`,
      ...(attemptLine ? [attemptLine] : []),
      ...(nextRetryLocal ? [`Coba lagi: ${escapeHtml(nextRetryLocal)}`] : []),
      `Error: ${escapeHtml(error || 'Gangguan sementara')}`,
    ].join('\n');
  }
  if (status === 'failed') {
    return [
      `<b>[SosmedHub] Gagal Publikasi</b>`,
      `Post: ${title}`,
      `Channel: ${ch} (${escapeHtml(platform || '')})`,
      ...(ambiguous ? ['Peringatan: Status publish ambigu — cek akun dulu sebelum retry manual agar tidak duplikat.'] : []),
      `Error: ${escapeHtml(error || 'Tidak diketahui')}`,
    ].join('\n');
  }
  return [
    `<b>[SosmedHub] Jadwal Baru</b>`,
    `Post: ${title}`,
    `Channel: ${ch}`,
    ...(scheduledLocal ? [`Jadwal: ${escapeHtml(scheduledLocal)}`] : []),
  ].join('\n');
}

function formatTokenHealthAlert({ channelName, platform, handle, level, reason, expiresAtLocal, daysLeft }) {
  const ch = escapeHtml(channelName || handle || platform || 'channel');
  const plat = escapeHtml(platform || 'meta');
  const header =
    level === 'invalid'
      ? '[SosmedHub] Token Meta Tidak Valid'
      : level === 'expired'
        ? '[SosmedHub] Token Meta Kedaluwarsa'
        : level === 'critical'
          ? '[SosmedHub] Token Meta Hampir Habis'
          : '[SosmedHub] Peringatan Token Meta';
  const lines = [
    `<b>${header}</b>`,
    `Channel: ${ch} (${plat})`,
  ];
  if (expiresAtLocal) {
    lines.push(`Berakhir: ${escapeHtml(expiresAtLocal)}${Number.isFinite(daysLeft) ? ` (sisa ${escapeHtml(daysLeft)} hari)` : ''}`);
  }
  lines.push(`Detail: ${escapeHtml(reason || 'Periksa koneksi akun di Akun & Integrasi.')}`);
  lines.push('Tindakan: Hubungkan ulang akun di menu Akun & Integrasi.');
  return lines.join('\n');
}

function formatInsightsHealthAlert({ channelName, platform, handle, errorCode, errorMessage, consecutiveFailures }) {
  const ch = escapeHtml(channelName || handle || platform || 'channel');
  const plat = escapeHtml(platform || 'meta');
  const lines = [
    '<b>[SosmedHub] Gangguan Sync Insights Meta</b>',
    `Channel: ${ch} (${plat})`,
    `Kode: ${escapeHtml(errorCode || 'META_INSIGHTS_ERROR')}`,
  ];
  if (Number.isFinite(consecutiveFailures)) {
    lines.push(`Gagal berturut-turut: ${escapeHtml(consecutiveFailures)}x`);
  }
  lines.push(`Detail: ${escapeHtml(errorMessage || 'Gagal menarik metrik Meta.')}`);
  lines.push('Tindakan: Periksa izin/token di menu Akun & Integrasi.');
  return lines.join('\n');
}

module.exports = {
  getTelegramConfig,
  isAuthorizedChat,
  verifyWebhookSecret,
  escapeHtml,
  truncateText,
  sendTelegramMessage,
  notifyTelegram,
  formatPublishNotification,
  formatTokenHealthAlert,
  formatInsightsHealthAlert,
};
