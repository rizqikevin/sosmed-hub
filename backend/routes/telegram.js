'use strict';

const { sendJson, sendError, jsonParser } = require('../http');
const { utcToLocalParts, parseToUtcIso, nowUtcIso } = require('../../lib/config');
const { runDueTick, findNextAvailableSlot } = require('../../lib/scheduler');
const { makeId } = require('../../lib/db');
const { news } = require('../assistant-news');
const {
  getTelegramConfig,
  isAuthorizedChat,
  verifyWebhookSecret,
  escapeHtml,
  sendTelegramMessage,
} = require('../../lib/telegram');

function parseCommand(text) {
  const raw = String(text || '').trim();
  if (!raw.startsWith('/')) return { command: null, args: raw };
  const match = raw.match(/^\/([a-z0-9_]+)(?:@[a-z0-9_]+)?(?:\s+([\s\S]*))?$/i);
  if (!match) return { command: null, args: raw };
  return { command: match[1].toLowerCase(), args: (match[2] || '').trim() };
}

function buildStatusSummary(db, config) {
  const counts = db
    .prepare(
      `SELECT status, COUNT(*) AS cnt FROM post_targets GROUP BY status`
    )
    .all();
  const byStatus = Object.fromEntries(counts.map((r) => [r.status, r.cnt]));
  const activeChannels = db.prepare('SELECT COUNT(*) AS cnt FROM channels WHERE active = 1').get()?.cnt || 0;
  return [
    `<b>[SosmedHub] Status</b>`,
    `Mode: ${config.livePublishEnabled ? 'LIVE GUARD AKTIF' : 'SAFE DRY-RUN'}`,
    `Zona waktu: ${escapeHtml(config.tzLabel)}`,
    `Channel aktif: ${activeChannels}`,
    `Draft: ${byStatus.draft || 0} | Terjadwal: ${byStatus.scheduled || 0} | Terbit: ${byStatus.published || 0} | Gagal: ${byStatus.failed || 0}`,
  ].join('\n');
}

function buildQueueSummary(db, config, limit = 8) {
  const rows = db
    .prepare(
      `SELECT pt.id, pt.status, pt.scheduled_at, p.title, c.name AS channel_name, c.platform
       FROM post_targets pt
       JOIN posts p ON p.id = pt.post_id
       JOIN channels c ON c.id = pt.channel_id
       WHERE pt.status IN ('scheduled', 'draft', 'failed')
       ORDER BY COALESCE(pt.scheduled_at, pt.updated_at) ASC
       LIMIT ?`
    )
    .all(limit);
  if (!rows.length) {
    return '<b>[SosmedHub] Antrean</b>\nTidak ada item draft, terjadwal, atau gagal saat ini.';
  }
  const lines = rows.map((r, i) => {
    const lp = r.scheduled_at ? utcToLocalParts(r.scheduled_at, config.tzOffsetMinutes) : null;
    const when = lp ? `${lp.dateKey} ${lp.timeKey} ${config.tzLabel}` : 'tanpa jadwal';
    return `${i + 1}. [${escapeHtml(r.status)}] <b>${escapeHtml(r.title)}</b> — ${escapeHtml(r.channel_name)} (${when})`;
  });
  return `<b>[SosmedHub] Antrean (${rows.length})</b>\n${lines.join('\n')}`;
}

async function handleResearchCommand(fetchImpl, topic) {
  const query = String(topic || '').trim();
  if (!query) {
    return 'Format: <code>/riset &lt;topik konten&gt;</code>\nContoh: <code>/riset tips optimasi laptop bekas</code>';
  }
  const articles = await news(fetchImpl, query);
  if (!articles || !articles.length) {
    return `<b>[SosmedHub] Riset: ${escapeHtml(query)}</b>\nBelum ditemukan referensi berita RSS terbaru untuk topik ini.`;
  }
  const lines = articles.slice(0, 6).map((a, i) => {
    const title = escapeHtml(a.title || a.url || 'Artikel');
    const url = a.url ? `\n   ${escapeHtml(a.url)}` : '';
    return `${i + 1}. ${title}${url}`;
  });
  return `<b>[SosmedHub] Riset: ${escapeHtml(query)}</b>\n${lines.join('\n')}`;
}

function handleScheduleCommand(db, config, args) {
  // Format: /jadwal <judul> | <YYYY-MM-DD HH:mm> | <caption>
  // Atau tanpa waktu: /jadwal <judul> | next | <caption>
  const parts = String(args || '').split('|').map((s) => s.trim());
  if (parts.length < 2 || !parts[0]) {
    return [
      'Format:',
      '<code>/jadwal Judul | 2026-12-31 19:00 | Caption konten</code>',
      'atau pakai slot otomatis:',
      '<code>/jadwal Judul | next | Caption konten</code>',
    ].join('\n');
  }
  const [title, whenRaw, ...captionParts] = parts;
  const caption = captionParts.join(' | ').trim() || title;
  const channel = db
    .prepare('SELECT id, name, platform FROM channels WHERE active = 1 ORDER BY sort_order, id LIMIT 1')
    .get();
  if (!channel) {
    return 'Tidak ada channel aktif di SosmedHub. Tambahkan channel terlebih dahulu.';
  }

  let scheduledAt = null;
  let scheduledLabel = '';
  if (whenRaw.toLowerCase() === 'next') {
    const slot = findNextAvailableSlot(db, channel.id, config.tzOffsetMinutes, nowUtcIso());
    if (!slot) {
      return `Channel <b>${escapeHtml(channel.name)}</b> belum punya slot tersedia. Gunakan tanggal eksplisit <code>YYYY-MM-DD HH:mm</code>.`;
    }
    scheduledAt = slot.utcIso;
    scheduledLabel = `${slot.localParts.dateKey} ${slot.localParts.timeKey} ${config.tzLabel}`;
  } else {
    scheduledAt = parseToUtcIso(whenRaw, config.tzOffsetMinutes);
    if (!scheduledAt) {
      return `Format waktu tidak valid: <code>${escapeHtml(whenRaw)}</code>.\nGunakan <code>YYYY-MM-DD HH:mm</code> atau <code>next</code>.`;
    }
    const lp = utcToLocalParts(scheduledAt, config.tzOffsetMinutes);
    scheduledLabel = `${lp.dateKey} ${lp.timeKey} ${config.tzLabel}`;
  }

  const nowIso = nowUtcIso();
  const postId = makeId('post');
  const targetId = makeId('tgt');
  db.prepare(
    `INSERT INTO posts (id, title, global_caption, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?)`
  ).run(postId, title.slice(0, 180), caption.slice(0, 10000), nowIso, nowIso);
  const idempotencyKey = `${postId}:${channel.id}`;
  db.prepare(
    `INSERT INTO post_targets (id, post_id, channel_id, status, scheduled_at, idempotency_key, created_at, updated_at)
     VALUES (?, ?, ?, 'scheduled', ?, ?, ?, ?)`
  ).run(targetId, postId, channel.id, scheduledAt, idempotencyKey, nowIso, nowIso);

  return [
    '<b>[SosmedHub] Jadwal Dibuat</b>',
    `Judul: ${escapeHtml(title.slice(0, 180))}`,
    `Channel: ${escapeHtml(channel.name)} (${escapeHtml(channel.platform)})`,
    `Waktu: ${escapeHtml(scheduledLabel)}`,
    `Mode: ${config.livePublishEnabled ? 'LIVE GUARD AKTIF' : 'SAFE DRY-RUN'}`,
  ].join('\n');
}

function helpMessage() {
  return [
    '<b>[SosmedHub] Perintah Bot Telegram</b>',
    '<code>/status</code> — Ringkasan mode, channel, dan jumlah antrean',
    '<code>/antrean</code> — Lihat daftar draft, jadwal, dan gagal',
    '<code>/jadwal Judul | YYYY-MM-DD HH:mm | Caption</code> — Tambah jadwal baru (bisa pakai <code>next</code>)',
    '<code>/riset &lt;topik&gt;</code> — Riset referensi berita/tren terbaru',
    '<code>/run</code> — Jalankan scheduler tick untuk jadwal yang sudah jatuh tempo',
    '<code>/help</code> — Tampilkan panduan ini',
  ].join('\n');
}

module.exports = function registerTelegram(router, { db, config, env = process.env, fetchImpl }) {
  const parser = jsonParser('128kb');

  // Status endpoint (authenticated via standard app auth)
  router.get('/api/telegram/status', (_req, res) => {
    const tg = getTelegramConfig(env);
    return sendJson(res, 200, {
      enabled: tg.enabled,
      hasToken: Boolean(tg.token),
      hasChatId: Boolean(tg.chatId),
      hasWebhookSecret: Boolean(tg.webhookSecret),
      allowedUsersCount: tg.allowedUserIds.length,
    });
  });

  // Test notification endpoint (authenticated via standard app auth)
  router.post('/api/telegram/test', parser, async (req, res) => {
    const tg = getTelegramConfig(env);
    if (!tg.enabled) {
      return sendError(res, 400, 'Telegram belum aktif. Isi TELEGRAM_BOT_TOKEN dan TELEGRAM_CHAT_ID di .env.');
    }
    const text = req.body?.text
      ? escapeHtml(String(req.body.text).slice(0, 500))
      : '<b>[SosmedHub]</b> Tes koneksi bot Telegram berhasil.';
    const result = await sendTelegramMessage(fetchImpl, tg, { text });
    if (!result.ok) {
      return sendError(res, 502, `Gagal mengirim pesan Telegram: ${result.error || result.reason || 'error tidak diketahui'}`);
    }
    return sendJson(res, 200, { ok: true, messageId: result.messageId });
  });

  // Telegram Bot Webhook endpoint (verified by X-Telegram-Bot-Api-Secret-Token)
  router.post('/api/telegram/webhook', parser, async (req, res) => {
    const tg = getTelegramConfig(env);
    if (!tg.webhookSecret) {
      return sendError(res, 503, 'TELEGRAM_WEBHOOK_SECRET belum dikonfigurasi.');
    }
    const secret = req.headers['x-telegram-bot-api-secret-token'];
    if (!verifyWebhookSecret(tg, secret)) {
      return sendError(res, 401, 'Secret token webhook Telegram tidak valid.');
    }

    const message = req.body?.message || req.body?.edited_message;
    if (!message || !message.chat) {
      return sendJson(res, 200, { ok: true, ignored: true });
    }
    const chatId = message.chat.id;
    const userId = message.from?.id;
    if (!isAuthorizedChat(tg, { chatId, userId })) {
      return sendError(res, 403, 'Chat atau user Telegram tidak diizinkan.');
    }

    const { command, args } = parseCommand(message.text);
    let reply;
    try {
      switch (command) {
        case 'start':
        case 'help':
          reply = helpMessage();
          break;
        case 'status':
          reply = buildStatusSummary(db, config);
          break;
        case 'antrean':
        case 'queue':
          reply = buildQueueSummary(db, config);
          break;
        case 'riset':
        case 'research':
          reply = await handleResearchCommand(fetchImpl, args);
          break;
        case 'jadwal':
        case 'schedule':
          reply = handleScheduleCommand(db, config, args);
          break;
        case 'run': {
          const results = await runDueTick(db, config, { env, fetchImpl });
          reply = results.length
            ? `<b>[SosmedHub] Scheduler Tick</b>\nDiproses: ${results.length} item (${results.filter((r) => r.ok).length} berhasil, ${results.filter((r) => !r.ok).length} gagal).`
            : '<b>[SosmedHub] Scheduler Tick</b>\nTidak ada jadwal yang jatuh tempo saat ini.';
          break;
        }
        default:
          reply = command
            ? `Perintah <code>/${escapeHtml(command)}</code> tidak dikenal.\n\n${helpMessage()}`
            : helpMessage();
      }
    } catch (err) {
      reply = `<b>[SosmedHub] Error</b>\n${escapeHtml(err?.message || 'Terjadi kesalahan saat memproses perintah.')}`;
    }

    if (tg.enabled) {
      await sendTelegramMessage(fetchImpl, tg, { chatId, text: reply });
    }
    return sendJson(res, 200, { ok: true, command: command || 'help', reply });
  });
};
