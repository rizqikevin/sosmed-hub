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
      // Call the final route handler directly (skipping express jsonParser middleware)
      await handlers[handlers.length - 1](req, res);
      return res;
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sosmedhub-tg-test-'));
  const config = getConfig({ dataDir: path.join(dir, 'data') });
  const db = openDatabase(config);
  const sent = [];
  const mockFetch = async (url, init) => {
    if (String(url).includes('api.telegram.org')) {
      sent.push({ url, body: JSON.parse(init.body) });
      return { ok: true, status: 200, json: async () => ({ ok: true, result: { message_id: 42 } }) };
    }
    return { ok: true, status: 200, text: async () => '<rss><channel></channel></rss>' };
  };

  const router = createMockRouter();
  registerTelegram(router, {
    db,
    config,
    env: {
      TELEGRAM_ENABLED: 'true',
      TELEGRAM_BOT_TOKEN: '123456:TESTTOKEN',
      TELEGRAM_CHAT_ID: '777',
      TELEGRAM_WEBHOOK_SECRET: 'hook-secret-1',
    },
    fetchImpl: mockFetch,
  });

  try {
    // 1. Missing/invalid secret -> 401
    const r401 = await router.dispatch('POST', '/api/telegram/webhook', {
      headers: { 'x-telegram-bot-api-secret-token': 'bad' },
      body: { message: { chat: { id: 777 }, from: { id: 777 }, text: '/status' } },
    });
    assert.equal(r401.statusCode, 401);

    // 2. Unauthorized chat -> 403
    const r403 = await router.dispatch('POST', '/api/telegram/webhook', {
      headers: { 'x-telegram-bot-api-secret-token': 'hook-secret-1' },
      body: { message: { chat: { id: 888 }, from: { id: 888 }, text: '/status' } },
    });
    assert.equal(r403.statusCode, 403);

    // 3. Valid /status -> 200
    const rStatus = await router.dispatch('POST', '/api/telegram/webhook', {
      headers: { 'x-telegram-bot-api-secret-token': 'hook-secret-1' },
      body: { message: { chat: { id: 777 }, from: { id: 777 }, text: '/status' } },
    });
    assert.equal(rStatus.statusCode, 200);
    assert.equal(rStatus.body.ok, true);
    assert.match(rStatus.body.reply, /Status/);
    assert.equal(sent.length, 1);

    // 4. Add a channel, test invalid date rollover, then valid /jadwal
    db.prepare(
      `INSERT INTO channels (id, platform, name, handle, active, connection_mode, sort_order, created_at, updated_at)
       VALUES ('ch_tg_1', 'instagram', 'IG Test', '@igtest', 1, 'dry_run', 0, datetime('now'), datetime('now'))`
    ).run();

    const rBadDate = await router.dispatch('POST', '/api/telegram/webhook', {
      headers: { 'x-telegram-bot-api-secret-token': 'hook-secret-1' },
      body: { message: { chat: { id: 777 }, from: { id: 777 }, text: '/jadwal Promo | 2026-02-31 19:00 | Cek' } },
    });
    assert.equal(rBadDate.statusCode, 200);
    assert.match(rBadDate.body.reply, /tidak valid/i);

    const rSched = await router.dispatch('POST', '/api/telegram/webhook', {
      headers: { 'x-telegram-bot-api-secret-token': 'hook-secret-1' },
      body: { message: { chat: { id: 777 }, from: { id: 777 }, text: '/jadwal Promo Laptop | 2026-12-31 19:00 | Cek stok' } },
    });
    assert.equal(rSched.statusCode, 200);
    assert.match(rSched.body.reply, /Jadwal Dibuat/);

    const count = db.prepare("SELECT COUNT(*) AS cnt FROM post_targets WHERE status = 'scheduled'").get().cnt;
    assert.equal(count, 1);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
