'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createApp } = require('../backend/app');
const {
  matchKeyword,
  renderTemplate,
  parseMetaWebhookEvents,
  verifyWebhookChallenge,
  verifyMetaSignature,
} = require('../lib/automations');
const { origin, fakeGoogle, session } = require('./google-helper');

const LOOPBACK_HOST = '127.0.0.1';
const makeBase = (port) => `${'http'}://${LOOPBACK_HOST}:${port}`;

function signMeta(rawBody, secret) {
  return 'sha256=' + crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
}

async function setupApp(t, extraEnv = {}, fetchImpl) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-auto-'));
  const app = createApp({
    dataDir: dir,
    env: {
      GOOGLE_CLIENT_ID: 'test',
      GOOGLE_CLIENT_SECRET: 'test',
      META_VAULT_KEY: crypto.randomBytes(32).toString('base64'),
      META_WEBHOOK_VERIFY_TOKEN: 'verify-secret-123',
      META_APP_SECRET: 'meta-app-secret-xyz',
      LIVE_PUBLISH_ENABLED: 'false',
      ...extraEnv,
    },
    googleFetch: fakeGoogle(),
    fetchImpl,
  });
  await new Promise((r) => app.server.listen(0, LOOPBACK_HOST, r));
  t.after(async () => {
    await app.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const base = makeBase(app.server.address().port);
  const cookie = await session(base);
  const api = (p, opts = {}) =>
    fetch(base + p, {
      ...opts,
      headers: {
        cookie,
        origin,
        ...(opts.body ? { 'content-type': 'application/json' } : {}),
        ...(opts.headers || {}),
      },
      body: opts.body ? JSON.stringify(opts.body) : undefined,
    });
  return { base, cookie, app, api };
}

test('matchKeyword supports safe modes and regex metacharacters', () => {
  assert.equal(matchKeyword('Mau dong info laptopnya!', 'mau', 'word'), true);
  assert.equal(matchKeyword('Kucingnya maukan makan', 'mau', 'word'), false);
  assert.equal(matchKeyword('Kucingnya maukan makan', 'mau', 'contains'), true);
  assert.equal(matchKeyword('  INFO! ', 'info', 'exact'), true);
  assert.equal(matchKeyword('info lengkap', 'info', 'exact'), false);
  assert.equal(matchKeyword('harga berapa min?', 'harga', 'starts_with'), true);
  assert.equal(matchKeyword('cek harga min', 'harga', 'starts_with'), false);
  assert.equal(matchKeyword('Tanya soal C++ dong', 'c++', 'word'), true);
  assert.equal(matchKeyword('harga?', 'harga?', 'exact'), true);
});

test('renderTemplate substitutes variables and appends link when missing', () => {
  assert.equal(
    renderTemplate('Halo {name} ({username}), ini info {keyword}: {link}', {
      name: 'Budi Santoso',
      username: '@budi',
      keyword: 'harga',
      linkUrl: 'https://example.com/list',
    }),
    'Halo Budi Santoso (budi), ini info harga: https://example.com/list'
  );
  assert.equal(
    renderTemplate('Halo {name}, cek katalog kami ya!', {
      name: '@sari',
      keyword: 'katalog',
      linkUrl: 'https://example.com/katalog',
    }),
    'Halo @sari, cek katalog kami ya!\n\nhttps://example.com/katalog'
  );
});

test('verifyWebhookChallenge and verifyMetaSignature enforce strict checks', () => {
  const qsOk = new URLSearchParams({
    'hub.mode': 'subscribe',
    'hub.verify_token': 'tok',
    'hub.challenge': 'abc123',
  });
  assert.deepEqual(verifyWebhookChallenge(qsOk, 'tok'), {
    ok: true,
    status: 200,
    challenge: 'abc123',
  });
  assert.equal(verifyWebhookChallenge(qsOk, '').status, 503);
  assert.equal(verifyWebhookChallenge(qsOk, 'wrong').status, 403);

  const raw = Buffer.from('{"hello":"world"}');
  assert.equal(verifyMetaSignature(raw, signMeta(raw, 'sec'), 'sec').ok, true);
  assert.equal(verifyMetaSignature(raw, signMeta(raw, 'other'), 'sec').status, 401);
  assert.equal(verifyMetaSignature(raw, 'sha256=bad', 'sec').status, 401);
  assert.equal(verifyMetaSignature(raw, signMeta(raw, 'sec'), '').status, 503);
});

test('parseMetaWebhookEvents handles Instagram comments and Facebook feed comments', () => {
  const igEvents = parseMetaWebhookEvents({
    object: 'instagram',
    entry: [
      {
        id: 'ig-biz-1',
        changes: [
          {
            field: 'comments',
            value: {
              id: 'c-1',
              text: 'Mau infonya min',
              from: { id: 'u-1', username: 'budi' },
              media: { id: 'm-1' },
            },
          },
          {
            field: 'comments',
            value: {
              id: 'c-2',
              text: 'Ikut nimbrung',
              from: { id: 'u-2', username: 'sari' },
              media: { id: 'm-1' },
              parent_id: 'c-1',
            },
          },
        ],
      },
    ],
  });
  assert.equal(igEvents.length, 2);
  assert.equal(igEvents[0].isNestedReply, false);
  assert.equal(igEvents[0].commenterName, '@budi');
  assert.equal(igEvents[1].isNestedReply, true);

  const fbEvents = parseMetaWebhookEvents({
    object: 'page',
    entry: [
      {
        id: 'page-1',
        changes: [
          {
            field: 'feed',
            value: {
              item: 'comment',
              verb: 'add',
              comment_id: 'fb-c-1',
              post_id: 'page-1_99',
              parent_id: 'page-1_99',
              message: 'Harga berapa?',
              from: { id: 'fb-u-1', name: 'Andi' },
            },
          },
          {
            field: 'feed',
            value: {
              item: 'comment',
              verb: 'add',
              comment_id: 'fb-c-2',
              post_id: 'page-1_99',
              parent_id: 'fb-c-1',
              message: 'Sama min',
              from: { id: 'fb-u-2', name: 'Dina' },
            },
          },
          {
            field: 'feed',
            value: {
              item: 'comment',
              verb: 'remove',
              comment_id: 'fb-c-3',
              message: 'Deleted',
            },
          },
        ],
      },
    ],
  });
  assert.equal(fbEvents.length, 2);
  assert.equal(fbEvents[0].isNestedReply, false);
  assert.equal(fbEvents[1].isNestedReply, true);
});

test('CRUD rules, validation, verify endpoint, simulator, dedupe, cooldown, and self-loop guard', async (t) => {
  const calls = [];
  const { base, api } = await setupApp(t, { LIVE_PUBLISH_ENABLED: 'false' }, async (url) => {
    calls.push(String(url));
    throw new Error('Should not call external network in dry-run');
  });

  const okVerify = await fetch(
    base + '/api/meta/webhook?hub.mode=subscribe&hub.verify_token=verify-secret-123&hub.challenge=987654'
  );
  assert.equal(okVerify.status, 200);
  assert.equal(await okVerify.text(), '987654');

  const badVerify = await fetch(
    base + '/api/meta/webhook?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=987654'
  );
  assert.equal(badVerify.status, 403);

  assert.equal((await api('/api/automations/rules', { method: 'POST', body: { name: 'Bad' } })).status, 400);
  assert.equal(
    (
      await api('/api/automations/rules', {
        method: 'POST',
        body: {
          name: 'Bad URL',
          keywords: 'mau',
          replyCommentEnabled: false,
          dmEnabled: true,
          dmText: 'Cek',
          dmLinkUrl: 'javascript:alert(1)',
        },
      })
    ).status,
    400
  );

  const createRes = await api('/api/automations/rules', {
    method: 'POST',
    body: {
      name: 'Info Laptop',
      platform: 'all',
      keywords: 'mau, info',
      matchMode: 'word',
      topLevelOnly: true,
      replyCommentEnabled: true,
      replyCommentText: 'Sudah di-DM ya {name}!',
      dmEnabled: true,
      dmText: 'Halo {name}, detail {keyword}: {link}',
      dmLinkUrl: 'https://example.com/katalog',
      cooldownMinutes: 60,
      priority: 10,
      enabled: true,
    },
  });
  assert.equal(createRes.status, 201);
  const { rule } = await createRes.json();
  assert.deepEqual(rule.keywords, ['mau', 'info']);

  const simRes = await api('/api/automations/simulate', {
    method: 'POST',
    body: {
      platform: 'instagram',
      commenterName: 'budi',
      commentText: 'Mau info dong!',
      isNestedReply: false,
    },
  });
  assert.equal(simRes.status, 200);
  const sim = await simRes.json();
  assert.equal(sim.status, 'matched');
  assert.equal(sim.mode, 'dry_run');
  assert.equal(sim.log.commentReplyStatus, 'simulated');
  assert.equal(sim.log.dmStatus, 'simulated');
  assert.equal(sim.log.dmText, 'Halo @budi, detail mau: https://example.com/katalog');

  const payload = JSON.stringify({
    object: 'instagram',
    entry: [
      {
        id: 'ig-100',
        changes: [
          {
            field: 'comments',
            value: {
              id: 'c-100',
              text: 'Mau min',
              from: { id: 'user-55', username: 'rani' },
              media: { id: 'media-1' },
            },
          },
          {
            field: 'comments',
            value: {
              id: 'c-self',
              text: 'Mau min',
              from: { id: 'ig-100', username: 'owner' },
              media: { id: 'media-1' },
            },
          },
        ],
      },
    ],
  });

  const badSig = await fetch(base + '/api/meta/webhook', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-hub-signature-256': 'sha256=' + '0'.repeat(64) },
    body: payload,
  });
  assert.equal(badSig.status, 401);

  const okHook = await fetch(base + '/api/meta/webhook', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-hub-signature-256': signMeta(payload, 'meta-app-secret-xyz') },
    body: payload,
  });
  assert.equal(okHook.status, 200);
  const hookBody = await okHook.json();
  assert.equal(hookBody.received, 2);
  assert.equal(hookBody.results[0].status, 'matched');
  assert.equal(hookBody.results[1].status, 'ignored');

  const dupHook = await fetch(base + '/api/meta/webhook', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-hub-signature-256': signMeta(payload, 'meta-app-secret-xyz') },
    body: payload,
  });
  assert.equal((await dupHook.json()).results[0].status, 'duplicate');

  const cooldownPayload = JSON.stringify({
    object: 'instagram',
    entry: [
      {
        id: 'ig-100',
        changes: [
          {
            field: 'comments',
            value: {
              id: 'c-101',
              text: 'Info lagi min',
              from: { id: 'user-55', username: 'rani' },
              media: { id: 'media-1' },
            },
          },
        ],
      },
    ],
  });
  const cdHook = await fetch(base + '/api/meta/webhook', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-hub-signature-256': signMeta(cooldownPayload, 'meta-app-secret-xyz'),
    },
    body: cooldownPayload,
  });
  assert.equal((await cdHook.json()).results[0].status, 'cooldown');

  const rulesList = await (await api('/api/automations/rules')).json();
  assert.equal(rulesList.rules[0].hitCount, 1);

  const status = await (await api('/api/automations/status')).json();
  assert.equal(status.verifyTokenConfigured, true);
  assert.equal(status.appSecretConfigured, true);
  assert.equal(status.stats.rulesActive, 1);
  assert.equal(status.stats.commentReplies, 2);
  assert.equal(calls.length, 0);

  const updRes = await api('/api/automations/rules/' + rule.id, {
    method: 'PUT',
    body: { enabled: false },
  });
  assert.equal(updRes.status, 200);
  assert.equal((await updRes.json()).rule.enabled, false);
  assert.equal((await api('/api/automations/rules/' + rule.id, { method: 'DELETE' })).status, 200);
});

test('Live webhook dispatches Meta Graph reply + private reply DM and redacts secrets on error', async (t) => {
  const requests = [];
  const fakeToken = 'EAAG_SECRET_TOKEN_SHOULD_BE_REDACTED';
  const fetchImpl = async (url, init) => {
    requests.push({ url: String(url), method: init?.method, body: init?.body, headers: init?.headers });
    const u = String(url);
    if (u.endsWith('/ig-c-1/replies')) {
      return new Response(JSON.stringify({ id: 'reply-ig-1' }), { status: 200 });
    }
    if (u.endsWith('/ig-acc-9/messages')) {
      return new Response(JSON.stringify({ message_id: 'mid-ig-1' }), { status: 200 });
    }
    if (u.endsWith('/fb-c-1/comments')) {
      return new Response(JSON.stringify({ error: { message: `Invalid token ${fakeToken}` } }), { status: 400 });
    }
    if (u.endsWith('/fb-page-9/messages')) {
      return new Response(JSON.stringify({ message_id: 'mid-fb-1' }), { status: 200 });
    }
    if (u.includes('api.telegram.org')) {
      return new Response(JSON.stringify({ ok: true, result: { message_id: 42 } }), { status: 200 });
    }
    return new Response('{}', { status: 404 });
  };

  const { base, api } = await setupApp(
    t,
    {
      LIVE_PUBLISH_ENABLED: 'true',
      IG_ACCESS_TOKEN: fakeToken,
      FB_PAGE_ACCESS_TOKEN: fakeToken,
      TELEGRAM_ENABLED: 'true',
      TELEGRAM_BOT_TOKEN: 'tg-tok',
      TELEGRAM_CHAT_ID: '12345',
    },
    fetchImpl
  );

  assert.equal(
    (
      await api('/api/channels', {
        method: 'POST',
        body: {
          platform: 'instagram',
          name: 'IG Live',
          handle: '@iglive',
          connectionMode: 'live',
          envTokenKey: 'IG_ACCESS_TOKEN',
          accountExternalId: 'ig-acc-9',
        },
      })
    ).status,
    201
  );
  assert.equal(
    (
      await api('/api/channels', {
        method: 'POST',
        body: {
          platform: 'facebook',
          name: 'FB Live',
          handle: 'FBLive',
          connectionMode: 'live',
          envTokenKey: 'FB_PAGE_ACCESS_TOKEN',
          accountExternalId: 'fb-page-9',
        },
      })
    ).status,
    201
  );

  assert.equal(
    (
      await api('/api/automations/rules', {
        method: 'POST',
        body: {
          name: 'Live Promo',
          platform: 'all',
          keywords: 'promo',
          replyCommentEnabled: true,
          replyCommentText: 'Cek DM ya {name}',
          dmEnabled: true,
          dmText: 'Halo {name}, ini link promo',
          dmLinkUrl: 'https://example.com/promo',
          enabled: true,
        },
      })
    ).status,
    201
  );

  const igPayload = JSON.stringify({
    object: 'instagram',
    entry: [
      {
        id: 'ig-acc-9',
        changes: [
          {
            field: 'comments',
            value: {
              id: 'ig-c-1',
              text: 'PROMO dong min',
              from: { id: 'cust-1', username: 'lina' },
              media: { id: 'post-99' },
            },
          },
        ],
      },
    ],
  });
  const igRes = await fetch(base + '/api/meta/webhook', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-hub-signature-256': signMeta(igPayload, 'meta-app-secret-xyz') },
    body: igPayload,
  });
  assert.equal(igRes.status, 200);

  const fbPayload = JSON.stringify({
    object: 'page',
    entry: [
      {
        id: 'fb-page-9',
        changes: [
          {
            field: 'feed',
            value: {
              item: 'comment',
              verb: 'add',
              comment_id: 'fb-c-1',
              post_id: 'fb-page-9_1',
              message: 'Mau promo!',
              from: { id: 'cust-2', name: 'Eko' },
            },
          },
        ],
      },
    ],
  });
  const fbRes = await fetch(base + '/api/meta/webhook', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-hub-signature-256': signMeta(fbPayload, 'meta-app-secret-xyz') },
    body: fbPayload,
  });
  assert.equal(fbRes.status, 200);

  const igDmReq = requests.find((r) => r.url.endsWith('/ig-acc-9/messages'));
  assert.ok(igDmReq, 'IG private reply request sent');
  assert.equal(igDmReq.headers.Authorization, `Bearer ${fakeToken}`);
  assert.deepEqual(JSON.parse(igDmReq.body), {
    recipient: { comment_id: 'ig-c-1' },
    message: { text: 'Halo @lina, ini link promo\n\nhttps://example.com/promo' },
  });

  const logsRes = await (await api('/api/automations/logs?limit=10')).json();
  const igLog = logsRes.logs.find((l) => l.platform === 'instagram');
  const fbLog = logsRes.logs.find((l) => l.platform === 'facebook');

  assert.equal(igLog.mode, 'live');
  assert.equal(igLog.commentReplyStatus, 'sent');
  assert.equal(igLog.commentReplyId, 'reply-ig-1');
  assert.equal(igLog.dmStatus, 'sent');
  assert.equal(igLog.dmMessageId, 'mid-ig-1');

  assert.equal(fbLog.commentReplyStatus, 'failed');
  assert.ok(!fbLog.commentReplyError.includes(fakeToken), 'Token must be redacted');
  assert.match(fbLog.commentReplyError, /\[REDACTED\]/);
  assert.equal(fbLog.dmStatus, 'sent');
  assert.equal(fbLog.dmMessageId, 'mid-fb-1');
});
