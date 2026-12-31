'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');

const {
  getTelegramConfig,
  isAuthorizedChat,
  verifyWebhookSecret,
  escapeHtml,
  truncateText,
  notifyTelegram,
  formatPublishNotification,
} = require('../lib/telegram');
const { openDatabase } = require('../lib/db');
const { getConfig } = require('../lib/config');
const registerTelegram = require('../backend/routes/telegram');

function createMockRouter() {
  const routes = new Map();
  return {
    get(p, ...handlers) { routes.set(`GET ${p}`, handlers); },
    post(p, ...handlers) { routes.set(`POST ${p}`, handlers); },
    async dispatch(method, p, req) {
      const handlers = routes.get(`${method} ${p}`);
      if (!handlers) throw new Error(`Route not found: ${method} ${p}`);
      const res = {
        statusCode: 200,
        headers: {},
        body: null,
        set(h) { Object.assign(this.headers, h); return this; },
        setHeader(k, v) { this.headers[k] = v; return this; },
        status(code) { this.statusCode = code; return this; },
        json(payload) { this.body = payload; return this; },
        send(payload) { this.body = payload; return this; },
        end(payload) { if (payload !== undefined) this.body = payload; return this; },
      };
      await handlers[handlers.length - 1](req, res);
      return res;
    },
  };
}

function makeTempEnv(configOverrides = {}, envOverrides = {}, fetchHandler) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sosmedhub-tg-test-'));
  const config = getConfig({ dataDir: path.join(dir, 'data'), ...configOverrides });
  const db = openDatabase(config);
  const sent = [];
  const env = {
    TELEGRAM_ENABLED: 'true',
    TELEGRAM_BOT_TOKEN: '123456:TESTTOKEN_SECRET',
    TELEGRAM_CHAT_ID: '777',
    TELEGRAM_WEBHOOK_SECRET: 'hook-secret-1',
    ...envOverrides,
  };
  const mockFetch = async (url, init) => {
    const urlStr = String(url);
    if (urlStr.includes('api.telegram.org')) {
      sent.push({ url: urlStr, body: JSON.parse(init.body) });
      return { ok: true, status: 200, json: async () => ({ ok: true, result: { message_id: sent.length } }) };
    }
    if (fetchHandler) return fetchHandler(urlStr, init);
    return { ok: true, status: 200, text: async () => '<rss><channel></channel></rss>' };
  };

  const router = createMockRouter();
  registerTelegram(router, { db, config, env, fetchImpl: mockFetch });

  const sendHook = (textOrBody, { chatId = 777, userId = 777, secret = 'hook-secret-1', updateId } = {}) => {
    const body = typeof textOrBody === 'string'
      ? {
          ...(updateId !== undefined ? { update_id: updateId } : {}),
          message: { chat: { id: chatId }, from: { id: userId }, text: textOrBody },
        }
      : textOrBody;
    return router.dispatch('POST', '/api/telegram/webhook', {
      headers: { 'x-telegram-bot-api-secret-token': secret },
      body,
    });
  };

  return {
    db,
    config,
    env,
    sent,
    router,
    sendHook,
    cleanup() {
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

test('telegram config & authorization fail closed', () => {
  const empty = getTelegramConfig({});
  assert.equal(empty.enabled, false);
  assert.equal(isAuthorizedChat(empty, { chatId: '123', userId: '123' }), false);

  const cfg = getTelegramConfig({
    TELEGRAM_ENABLED: 'true',
    TELEGRAM_BOT_TOKEN: '123456:TESTTOKEN',
    TELEGRAM_CHAT_ID: '999',
    TELEGRAM_WEBHOOK_SECRET: 'secret-abc-123',
  });
  assert.equal(cfg.enabled, true);
  assert.equal(isAuthorizedChat(cfg, { chatId: '999' }), true);
  assert.equal(isAuthorizedChat(cfg, { chatId: '111' }), false);
  assert.equal(verifyWebhookSecret(cfg, 'secret-abc-123'), true);
  assert.equal(verifyWebhookSecret(cfg, 'wrong'), false);
  assert.equal(verifyWebhookSecret(cfg, ''), false);
});

test('telegram HTML escaping and truncation invariants', () => {
  assert.equal(escapeHtml('<script>alert("&")</script>'), '&lt;script&gt;alert("&amp;")&lt;/script&gt;');
  const long = truncateText('a'.repeat(5000), 4000);
  assert.equal(long.length, 4000);
  assert.ok(long.endsWith('...'));

  const msg = formatPublishNotification({
    status: 'failed',
    postTitle: 'Post <b>X</b>',
    channelName: 'IG Main',
    platform: 'instagram',
    error: 'Token <expired>',
  });
  assert.ok(msg.includes('Post &lt;b&gt;X&lt;/b&gt;'));
  assert.ok(msg.includes('Token &lt;expired&gt;'));
});

test('notifyTelegram is non-blocking on network failure', async () => {
  const cfg = getTelegramConfig({
    TELEGRAM_ENABLED: 'true',
    TELEGRAM_BOT_TOKEN: '123456:TESTTOKEN',
    TELEGRAM_CHAT_ID: '999',
  });
  const res = await notifyTelegram(cfg, 'Halo', {
    fetchImpl: async () => {
      throw new Error('network down');
    },
  });
  assert.equal(res.ok, false);
  assert.match(res.error, /network down/);
});

test('telegram webhook rejects invalid secret and unauthorized chat, executes /status and /jadwal', async () => {
  const ctx = makeTempEnv();
  try {
    const r401 = await ctx.sendHook('/status', { secret: 'bad' });
    assert.equal(r401.statusCode, 401);

    const r403 = await ctx.sendHook('/status', { chatId: 888, userId: 888 });
    assert.equal(r403.statusCode, 403);

    const rStatus = await ctx.sendHook('/status');
    assert.equal(rStatus.statusCode, 200);
    assert.equal(rStatus.body.ok, true);
    assert.match(rStatus.body.reply, /Status/);
    assert.equal(ctx.sent.length, 1);

    ctx.db.prepare(
      `INSERT INTO channels (id, platform, name, handle, active, connection_mode, sort_order, created_at, updated_at)
       VALUES ('ch_tg_1', 'instagram', 'IG Test', '@igtest', 1, 'dry_run', 0, datetime('now'), datetime('now'))`
    ).run();

    const rBadDate = await ctx.sendHook('/jadwal Promo | 2026-02-31 19:00 | Cek');
    assert.equal(rBadDate.statusCode, 200);
    assert.match(rBadDate.body.reply, /tidak valid/i);

    const rSched = await ctx.sendHook('/jadwal Promo Laptop | 2026-12-31 19:00 | Cek stok');
    assert.equal(rSched.statusCode, 200);
    assert.match(rSched.body.reply, /Jadwal Dibuat/);
    assert.match(rSched.body.reply, /ID: <code>tgt_/);

    const count = ctx.db.prepare("SELECT COUNT(*) AS cnt FROM post_targets WHERE status = 'scheduled'").get().cnt;
    assert.equal(count, 1);
  } finally {
    ctx.cleanup();
  }
});

test('telegram /antrean ordering, /batal guards, and /hapus 2-step confirmation flow', async () => {
  const ctx = makeTempEnv();
  try {
    ctx.db.prepare(
      `INSERT INTO channels (id, platform, name, handle, active, connection_mode, sort_order, created_at, updated_at)
       VALUES ('ch_tg_1', 'instagram', 'IG Test', '@igtest', 1, 'dry_run', 0, datetime('now'), datetime('now'))`
    ).run();

    // Create two scheduled targets and one published target
    await ctx.sendHook('/jadwal Post Kedua | 2026-12-31 20:00 | Cap B');
    await ctx.sendHook('/jadwal Post Pertama | 2026-12-31 18:00 | Cap A');
    ctx.db.prepare(
      `INSERT INTO posts (id, title, global_caption, created_at, updated_at)
       VALUES ('post_done', 'Post Selesai', 'Cap Done', datetime('now'), datetime('now'))`
    ).run();
    ctx.db.prepare(
      `INSERT INTO post_targets (id, post_id, channel_id, status, scheduled_at, idempotency_key, created_at, updated_at)
       VALUES ('tgt_done_1', 'post_done', 'ch_tg_1', 'published', '2026-12-01T10:00:00.000Z', 'idem_done', datetime('now'), datetime('now'))`
    ).run();

    const rQueue = await ctx.sendHook('/antrean');
    assert.equal(rQueue.statusCode, 200);
    assert.ok(rQueue.body.reply.indexOf('Post Pertama') < rQueue.body.reply.indexOf('Post Kedua'));
    assert.ok(!rQueue.body.reply.includes('Post Selesai'));
    const idMatches = [...rQueue.body.reply.matchAll(/ID: <code>([^<]+)<\/code>/g)].map((m) => m[1]);
    assert.equal(idMatches.length, 2);
    const [firstId, secondId] = idMatches;

    // /batal 1 converts Post Pertama to draft
    const rBatal1 = await ctx.sendHook('/batal 1');
    assert.equal(rBatal1.statusCode, 200);
    assert.match(rBatal1.body.reply, /Jadwal Dibatalkan/);
    const row1 = ctx.db.prepare('SELECT status, scheduled_at FROM post_targets WHERE id = ?').get(firstId);
    assert.equal(row1.status, 'draft');
    assert.equal(row1.scheduled_at, null);

    // /batal on already-draft reports draft
    const rBatalDraft = await ctx.sendHook(`/batal ${firstId}`);
    assert.match(rBatalDraft.body.reply, /sudah berstatus draft/i);

    // /batal on published target is rejected
    const rBatalPub = await ctx.sendHook('/batal tgt_done_1');
    assert.match(rBatalPub.body.reply, /tidak bisa dibatalkan/i);
    assert.equal(ctx.db.prepare('SELECT status FROM post_targets WHERE id = ?').get('tgt_done_1').status, 'published');

    // /hapus requires 2-step confirmation with explicit 'konfirmasi'
    const rHapus = await ctx.sendHook(`/hapus ${secondId}`);
    assert.match(rHapus.body.reply, /Konfirmasi Hapus Target/);
    assert.match(rHapus.body.reply, /\/ya konfirmasi/);
    assert.ok(ctx.db.prepare('SELECT id FROM post_targets WHERE id = ?').get(secondId));

    // /ya without 'konfirmasi' must refuse
    const rYaNoAck = await ctx.sendHook('/ya');
    assert.match(rYaNoAck.body.reply, /Konfirmasi Risiko Tinggi Diperlukan/);
    assert.ok(ctx.db.prepare('SELECT id FROM post_targets WHERE id = ?').get(secondId));

    // /tidak cancels without deleting
    const rTidak = await ctx.sendHook('/tidak');
    assert.match(rTidak.body.reply, /Konfirmasi Dibatalkan/);
    assert.ok(ctx.db.prepare('SELECT id FROM post_targets WHERE id = ?').get(secondId));

    // Repeat /hapus then /ya konfirmasi deletes target and orphan parent post
    const secondPostId = ctx.db.prepare('SELECT post_id FROM post_targets WHERE id = ?').get(secondId).post_id;
    await ctx.sendHook(`/hapus ${secondId}`);
    const rYaAck = await ctx.sendHook('/ya konfirmasi');
    assert.match(rYaAck.body.reply, /EXECUTED/);
    assert.equal(ctx.db.prepare('SELECT id FROM post_targets WHERE id = ?').get(secondId), undefined);
    assert.equal(ctx.db.prepare('SELECT id FROM posts WHERE id = ?').get(secondPostId), undefined);

    // Repeating /ya konfirmasi does not re-execute
    const rYaAgain = await ctx.sendHook('/ya konfirmasi');
    assert.match(rYaAgain.body.reply, /Tidak ada aksi atau rencana/i);
  } finally {
    ctx.cleanup();
  }
});

test('telegram webhook deduplicates update_id only after authorization', async () => {
  const ctx = makeTempEnv();
  try {
    ctx.db.prepare(
      `INSERT INTO channels (id, platform, name, handle, active, connection_mode, sort_order, created_at, updated_at)
       VALUES ('ch_tg_1', 'instagram', 'IG Test', '@igtest', 1, 'dry_run', 0, datetime('now'), datetime('now'))`
    ).run();

    // Unauthorized caller must NOT consume update_id 9001
    const r403 = await ctx.sendHook('/jadwal Spoof | 2026-12-30 10:00 | X', { chatId: 999, userId: 999, updateId: 9001 });
    assert.equal(r403.statusCode, 403);
    assert.equal(ctx.db.prepare('SELECT COUNT(*) AS c FROM telegram_updates').get().c, 0);

    // Authorized delivery executes once
    const rFirst = await ctx.sendHook('/jadwal Dedupe Post | 2026-12-30 10:00 | Isi', { updateId: 9001 });
    assert.equal(rFirst.statusCode, 200);
    assert.equal(rFirst.body.duplicate, undefined);
    assert.equal(ctx.sent.length, 1);

    // Retried delivery with same update_id is ignored safely
    const rDup = await ctx.sendHook('/jadwal Dedupe Post | 2026-12-30 10:00 | Isi', { updateId: 9001 });
    assert.equal(rDup.statusCode, 200);
    assert.equal(rDup.body.duplicate, true);
    assert.equal(ctx.sent.length, 1);
    assert.equal(ctx.db.prepare('SELECT COUNT(*) AS c FROM post_targets').get().c, 1);
  } finally {
    ctx.cleanup();
  }
});

test('telegram AI integration handles plain text, action confirmation, 7-day plan, secret redaction, and /reset', async () => {
  let aiQueue = [];
  const aiCalls = [];
  const ctx = makeTempEnv(
    {
      aiBaseUrl: 'https://mock-ai.example/v1',
      aiApiKey: 'sk-mock-secret-xyz',
      aiModel: 'mock-model',
    },
    {},
    async (url, init) => {
      if (url.includes('mock-ai.example')) {
        aiCalls.push(JSON.parse(init.body));
        const nextPayload = aiQueue.shift();
        return {
          ok: true,
          status: 200,
          json: async () => ({
            choices: [{ message: { content: JSON.stringify(nextPayload) } }],
          }),
        };
      }
      return {
        ok: true,
        status: 200,
        text: async () =>
          '<rss><channel><item><title>Tren &amp; Tips Media Sosial 2026</title><link>https://example.com/berita-1</link></item></channel></rss>',
      };
    }
  );

  try {
    // Non-text message is ignored safely
    const rNonText = await ctx.sendHook({ update_id: 50, message: { chat: { id: 777 }, from: { id: 777 }, sticker: {} } });
    assert.equal(rNonText.statusCode, 200);
    assert.equal(rNonText.body.ignored, true);

    ctx.db.prepare(
      `INSERT INTO channels (id, platform, name, handle, active, connection_mode, sort_order, created_at, updated_at)
       VALUES ('ch_tg_1', 'instagram', 'IG Test', '@igtest', 1, 'dry_run', 0, datetime('now'), datetime('now'))`
    ).run();
    ctx.db.prepare(
      `INSERT INTO posts (id, title, global_caption, created_at, updated_at)
       VALUES ('post_ai_1', 'Draft AI', 'Caption awal', datetime('now'), datetime('now'))`
    ).run();
    ctx.db.prepare(
      `INSERT INTO post_targets (id, post_id, channel_id, status, scheduled_at, idempotency_key, created_at, updated_at)
       VALUES ('tgt_ai_1', 'post_ai_1', 'ch_tg_1', 'draft', NULL, 'idem_ai_1', datetime('now'), datetime('now'))`
    ).run();

    // 1. Plain text triggers AI, redacts leaked Telegram bot token, and escapes HTML
    aiQueue.push({
      reply: 'Halo <boss>, token: 123456:TESTTOKEN_SECRET',
      research: false,
    });
    const rChat = await ctx.sendHook('cek ide konten hari ini');
    assert.equal(rChat.statusCode, 200);
    assert.equal(rChat.body.command, 'ai');
    assert.ok(rChat.body.reply.includes('&lt;boss&gt;'));
    assert.ok(!rChat.body.reply.includes('123456:TESTTOKEN_SECRET'));
    assert.ok(rChat.body.reply.includes('[REDACTED]'));
    assert.equal(ctx.db.prepare('SELECT COUNT(*) AS c FROM telegram_history WHERE chat_id = ?').get('777').c, 2);

    // 2. AI proposes schedule_targets action -> preview only until /ya
    aiQueue.push({
      reply: 'Siap, saya usulkan menjadwalkan Draft AI.',
      research: false,
      actions: [{ type: 'schedule_targets', targetIds: ['tgt_ai_1'], scheduledLocal: '2026-12-31T21:00' }],
    });
    const rActProp = await ctx.sendHook('/ai jadwalkan draft tadi jam 21:00 tanggal 31 Des 2026');
    assert.match(rActProp.body.reply, /Perlu Konfirmasi/);
    assert.equal(ctx.db.prepare('SELECT status FROM post_targets WHERE id = ?').get('tgt_ai_1').status, 'draft');

    const rActConfirm = await ctx.sendHook('/ya');
    assert.match(rActConfirm.body.reply, /EXECUTED/);
    assert.equal(ctx.db.prepare('SELECT status FROM post_targets WHERE id = ?').get('tgt_ai_1').status, 'scheduled');

    // 3. AI proposes a 7-day content plan -> /ya inserts 7 draft posts
    const items = Array.from({ length: 7 }, (_, i) => ({
      date: new Date(Date.UTC(2027, 0, 1 + i)).toISOString().slice(0, 10),
      title: `Konten Hari ${i + 1}`,
      caption: `Caption edukasi hari ke-${i + 1}`,
    }));
    aiQueue.push({
      reply: 'Berikut rencana 7 hari.',
      research: false,
      platform: 'instagram',
      items,
    });
    const rPlanProp = await ctx.sendHook('/ai buatkan rencana konten 7 hari');
    assert.match(rPlanProp.body.reply, /Rencana 7 Hari Siap Disimpan/);
    assert.match(rPlanProp.body.reply, /Sumber:/);
    assert.match(rPlanProp.body.reply, /Tren &amp; Tips Media Sosial 2026/);
    assert.match(rPlanProp.body.reply, /berita-1/);
    const rPlanConfirm = await ctx.sendHook('/ya');
    assert.match(rPlanConfirm.body.reply, /7 draft berhasil dibuat/);
    assert.equal(ctx.db.prepare("SELECT COUNT(*) AS c FROM posts WHERE source_ref LIKE 'assistant:2027-01-%'").get().c, 7);

    // 4. Verify history was passed to AI and /reset clears it without touching posts
    assert.ok(aiCalls.length >= 3);
    const rReset = await ctx.sendHook('/reset');
    assert.match(rReset.body.reply, /Riwayat Direset/);
    assert.equal(ctx.db.prepare('SELECT COUNT(*) AS c FROM telegram_history WHERE chat_id = ?').get('777').c, 0);
    assert.equal(ctx.db.prepare('SELECT COUNT(*) AS c FROM posts').get().c, 8);
  } finally {
    ctx.cleanup();
  }
});

test('telegram /ai reports gracefully when AI is unconfigured', async () => {
  const ctx = makeTempEnv({ aiApiKey: '', aiBaseUrl: 'https://api.openai.com/v1', aiModel: 'gpt-4o-mini' });
  try {
    const r = await ctx.sendHook('/ai halo');
    assert.equal(r.statusCode, 200);
    assert.match(r.body.reply, /Assistant AI belum dikonfigurasi/);
  } finally {
    ctx.cleanup();
  }
});
