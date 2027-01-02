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
  ensureAutomationTables,
  parseMetaWebhookEvents,
  parseThreadsWebhookEvents,
  sendThreadsReply,
  verifyWebhookChallenge,
  verifyMetaSignature,
} = require('../lib/automations');
const { DatabaseSync } = require('node:sqlite');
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

test('renderTemplate sanitizes empty {link} placeholder cleanly', () => {
  assert.equal(
    renderTemplate('Halo {name}, ini info "{keyword}":\n{link}', {
      name: '@budi',
      keyword: 'harga',
      linkUrl: '',
    }),
    'Halo @budi, ini info "harga":'
  );
  assert.equal(
    renderTemplate('Baris 1\n  {link}  \nBaris 2', { linkUrl: '' }),
    'Baris 1\nBaris 2'
  );
  assert.equal(
    renderTemplate('Cek {link} sekarang ya!', { linkUrl: '' }),
    'Cek sekarang ya!'
  );
  assert.equal(
    renderTemplate('Cek {link}, jangan lupa!', { linkUrl: '' }),
    'Cek, jangan lupa!'
  );
  assert.equal(
    renderTemplate('{link} Halo {name}', { name: 'Rani', linkUrl: '' }),
    'Halo Rani'
  );
});

test('parseThreadsWebhookEvents parses replies, mentions, nested detection, and ignores deletes/publishes', () => {
  const replyObjPayload = parseThreadsWebhookEvents({
    topic: 'moderate',
    target_id: 'root-post-1',
    values: {
      field: 'replies',
      value: {
        id: 'th-r-1',
        username: '@budi',
        text: 'Mau info min',
        root_post: { id: 'root-post-1', owner_id: 'th-owner-1' },
        replied_to: { id: 'root-post-1' },
      },
    },
  });
  assert.equal(replyObjPayload.length, 1);
  assert.equal(replyObjPayload[0].platform, 'threads');
  assert.equal(replyObjPayload[0].eventKey, 'th:th-r-1');
  assert.equal(replyObjPayload[0].accountId, 'th-owner-1');
  assert.equal(replyObjPayload[0].mediaId, 'root-post-1');
  assert.equal(replyObjPayload[0].commenterName, '@budi');
  assert.equal(replyObjPayload[0].isNestedReply, false);

  const nestedAndIgnored = parseThreadsWebhookEvents({
    topic: 'moderate',
    target_id: 'root-post-1',
    values: [
      {
        field: 'replies',
        value: {
          id: 'th-r-2',
          username: 'sari',
          text: 'Ikut nanya',
          root_post: { id: 'root-post-1', owner: { id: 'th-owner-1' } },
          replied_to: { id: 'th-r-1' },
        },
      },
      {
        field: 'replies',
        value: {
          id: 'th-r-del',
          username: 'sari',
          text: 'Deleted',
          deleted_at: '2027-01-01T00:00:00Z',
        },
      },
      {
        field: 'publish',
        value: { id: 'th-pub-1', text: 'Own post' },
      },
    ],
  });
  assert.equal(nestedAndIgnored.length, 1);
  assert.equal(nestedAndIgnored[0].isNestedReply, true);
  assert.equal(nestedAndIgnored[0].eventKey, 'th:th-r-2');

  const mentionEvents = parseThreadsWebhookEvents({
    topic: 'interaction',
    target_id: 'th-owner-1',
    values: {
      field: 'mentions',
      value: {
        id: 'th-m-1',
        username: 'andi',
        text: 'Halo @akun saya mau harga',
        is_reply: false,
      },
    },
  });
  assert.equal(mentionEvents.length, 1);
  assert.equal(mentionEvents[0].webhookKind, 'mention');
  assert.equal(mentionEvents[0].accountId, 'th-owner-1');
  assert.equal(mentionEvents[0].mediaId, 'th-m-1');
  assert.equal(mentionEvents[0].isNestedReply, false);

  assert.deepEqual(parseThreadsWebhookEvents({ topic: 'other', values: {} }), []);
});

test('sendThreadsReply enforces 500 char limit, two-step publish, and secret redaction', async () => {
  let called = 0;
  const tooLong = await sendThreadsReply({
    accountId: 'th-user-1',
    commentId: 'reply-1',
    message: 'a'.repeat(501),
    token: 'TH_SECRET',
    fetchImpl: async () => {
      called += 1;
      return new Response('{}', { status: 200 });
    },
  });
  assert.equal(tooLong.ok, false);
  assert.match(tooLong.error, /500 karakter/);
  assert.equal(called, 0);

  const missingUser = await sendThreadsReply({
    accountId: '',
    commentId: 'reply-1',
    message: 'Halo',
    token: 'TH_SECRET',
    fetchImpl: async () => new Response('{}', { status: 200 }),
  });
  assert.equal(missingUser.ok, false);
  assert.match(missingUser.error, /Threads User ID/);

  const errRes = await sendThreadsReply({
    accountId: 'th-user-1',
    commentId: 'reply-1',
    message: 'Halo',
    token: 'TH_SECRET_XYZ',
    fetchImpl: async () =>
      new Response(JSON.stringify({ error: { message: 'bad token TH_SECRET_XYZ', code: 190 } }), {
        status: 400,
      }),
  });
  assert.equal(errRes.ok, false);
  assert.ok(!errRes.error.includes('TH_SECRET_XYZ'));
  assert.match(errRes.error, /^\[create\].*\[REDACTED\].*HTTP 400, code 190/);

  // Retry transient "resource does not exist" (code 24 / subcode 4279009) during publish
  const sleeps = [];
  let publishTries = 0;
  const retryOk = await sendThreadsReply({
    accountId: 'th-user-1',
    commentId: 'reply-2',
    message: 'Halo lagi',
    token: 'TH_SECRET_RETRY',
    sleepImpl: async (ms) => {
      sleeps.push(ms);
    },
    fetchImpl: async (url) => {
      const u = String(url);
      if (u.endsWith('/threads')) {
        return new Response(JSON.stringify({ id: 'th-c-99' }), { status: 200 });
      }
      if (u.endsWith('/threads_publish')) {
        publishTries += 1;
        if (publishTries === 1) {
          return new Response(
            JSON.stringify({
              error: {
                message: 'The requested resource does not exist',
                code: 24,
                error_subcode: 4279009,
              },
            }),
            { status: 400 }
          );
        }
        return new Response(JSON.stringify({ id: 'th-pub-99' }), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    },
  });
  assert.deepEqual(retryOk, { ok: true, id: 'th-pub-99' });
  assert.equal(publishTries, 2);
  assert.deepEqual(sleeps, [2000, 3000]);

  // Final publish failure includes step, code, subcode, user message, and container status
  const failPub = await sendThreadsReply({
    accountId: 'th-user-1',
    commentId: 'reply-3',
    message: 'Test gagal',
    token: 'TH_SECRET_FAIL',
    sleepImpl: async () => {},
    maxPublishAttempts: 2,
    fetchImpl: async (url) => {
      const u = String(url);
      if (u.endsWith('/threads')) {
        return new Response(JSON.stringify({ id: 'th-c-100' }), { status: 200 });
      }
      if (u.endsWith('/threads_publish')) {
        return new Response(
          JSON.stringify({
            error: {
              message: 'The requested resource does not exist',
              code: 24,
              error_subcode: 4279009,
              error_user_msg: 'Media not ready for TH_SECRET_FAIL',
            },
          }),
          { status: 400 }
        );
      }
      if (u.includes('th-c-100?fields=status,error_message')) {
        return new Response(
          JSON.stringify({ status: 'ERROR', error_message: 'FAILED_PROCESSING' }),
          { status: 200 }
        );
      }
      return new Response('{}', { status: 404 });
    },
  });
  assert.equal(failPub.ok, false);
  assert.ok(!failPub.error.includes('TH_SECRET_FAIL'));
  assert.match(
    failPub.error,
    /^\[publish\].*code 24, subcode 4279009.*container=ERROR \(FAILED_PROCESSING\)/
  );
});

test('ensureAutomationTables migrates legacy auto_reply_rules CHECK constraint to allow threads', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(`
      CREATE TABLE auto_reply_rules (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        platform TEXT NOT NULL DEFAULT 'all' CHECK (platform IN ('all', 'instagram', 'facebook')),
        channel_id TEXT NOT NULL DEFAULT '',
        target_media_id TEXT NOT NULL DEFAULT '',
        keywords_json TEXT NOT NULL DEFAULT '[]',
        match_mode TEXT NOT NULL DEFAULT 'word' CHECK (match_mode IN ('word', 'contains', 'exact', 'starts_with')),
        top_level_only INTEGER NOT NULL DEFAULT 1 CHECK (top_level_only IN (0, 1)),
        reply_comment_enabled INTEGER NOT NULL DEFAULT 1 CHECK (reply_comment_enabled IN (0, 1)),
        reply_comment_text TEXT NOT NULL DEFAULT '',
        dm_enabled INTEGER NOT NULL DEFAULT 1 CHECK (dm_enabled IN (0, 1)),
        dm_text TEXT NOT NULL DEFAULT '',
        dm_link_url TEXT NOT NULL DEFAULT '',
        cooldown_minutes INTEGER NOT NULL DEFAULT 60 CHECK (cooldown_minutes >= 0 AND cooldown_minutes <= 10080),
        priority INTEGER NOT NULL DEFAULT 0,
        enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
        hit_count INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      INSERT INTO auto_reply_rules (id, name, platform, created_at, updated_at)
      VALUES ('r-old', 'Legacy IG', 'instagram', '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z');
    `);
    ensureAutomationTables(db);
    db.prepare(
      "INSERT INTO auto_reply_rules (id, name, platform, dm_enabled, created_at, updated_at) VALUES ('r-th', 'Threads Rule', 'threads', 0, '2027-01-01T00:00:00Z', '2027-01-01T00:00:00Z')"
    ).run();
    db.prepare(
      "INSERT INTO auto_reply_rules (id, name, platform, dm_enabled, created_at, updated_at) VALUES ('r-igfb', 'IG FB Rule', 'ig_fb', 1, '2027-01-02T00:00:00Z', '2027-01-02T00:00:00Z')"
    ).run();
    const rows = db.prepare('SELECT id, platform FROM auto_reply_rules ORDER BY id ASC').all();
    assert.deepEqual(rows.map((r) => ({ id: r.id, platform: r.platform })), [
      { id: 'r-igfb', platform: 'ig_fb' },
      { id: 'r-old', platform: 'instagram' },
      { id: 'r-th', platform: 'threads' },
    ]);
  } finally {
    db.close();
  }

  // Also migrate schema that already includes 'threads' but lacks 'ig_fb'
  const dbThreadsOnly = new DatabaseSync(':memory:');
  try {
    dbThreadsOnly.exec(`
      CREATE TABLE auto_reply_rules (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        platform TEXT NOT NULL DEFAULT 'all' CHECK (platform IN ('all', 'instagram', 'facebook', 'threads')),
        channel_id TEXT NOT NULL DEFAULT '',
        target_media_id TEXT NOT NULL DEFAULT '',
        keywords_json TEXT NOT NULL DEFAULT '[]',
        match_mode TEXT NOT NULL DEFAULT 'word' CHECK (match_mode IN ('word', 'contains', 'exact', 'starts_with')),
        top_level_only INTEGER NOT NULL DEFAULT 1 CHECK (top_level_only IN (0, 1)),
        reply_comment_enabled INTEGER NOT NULL DEFAULT 1 CHECK (reply_comment_enabled IN (0, 1)),
        reply_comment_text TEXT NOT NULL DEFAULT '',
        dm_enabled INTEGER NOT NULL DEFAULT 1 CHECK (dm_enabled IN (0, 1)),
        dm_text TEXT NOT NULL DEFAULT '',
        dm_link_url TEXT NOT NULL DEFAULT '',
        cooldown_minutes INTEGER NOT NULL DEFAULT 60 CHECK (cooldown_minutes >= 0 AND cooldown_minutes <= 10080),
        priority INTEGER NOT NULL DEFAULT 0,
        enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
        hit_count INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      INSERT INTO auto_reply_rules (id, name, platform, created_at, updated_at)
      VALUES ('r-th-prev', 'Existing Threads', 'threads', '2027-01-01T00:00:00Z', '2027-01-01T00:00:00Z');
    `);
    ensureAutomationTables(dbThreadsOnly);
    dbThreadsOnly.prepare(
      "INSERT INTO auto_reply_rules (id, name, platform, dm_enabled, created_at, updated_at) VALUES ('r-igfb-new', 'IG & FB', 'ig_fb', 1, '2027-01-02T00:00:00Z', '2027-01-02T00:00:00Z')"
    ).run();
    const rows = dbThreadsOnly.prepare('SELECT id, platform FROM auto_reply_rules ORDER BY id ASC').all();
    assert.deepEqual(rows.map((r) => ({ id: r.id, platform: r.platform })), [
      { id: 'r-igfb-new', platform: 'ig_fb' },
      { id: 'r-th-prev', platform: 'threads' },
    ]);
  } finally {
    dbThreadsOnly.close();
  }
});

test('Threads webhook verifies THREADS_APP_SECRET, guards self-loops, rejects DM rules, skips Auto-DM, and dispatches live 2-step reply', async (t) => {
  const requests = [];
  const fakeToken = 'TH_LIVE_SECRET_TOKEN';
  const thHost = 'graph.threads' + '.net';
  const thCreateUrl = 'https' + '://' + thHost + '/v1.0/th-acc-1/threads';
  const thPubUrl = 'https' + '://' + thHost + '/v1.0/th-acc-1/threads_publish';
  const fetchImpl = async (url, init) => {
    const u = String(url);
    requests.push({ url: u, method: init?.method, body: init?.body ? String(init.body) : '' });
    if (u === thCreateUrl) {
      return new Response(JSON.stringify({ id: 'th-container-7' }), { status: 200 });
    }
    if (u === thPubUrl) {
      return new Response(JSON.stringify({ id: 'th-published-9' }), { status: 200 });
    }
    return new Response('{}', { status: 404 });
  };

  const { base, api } = await setupApp(
    t,
    {
      LIVE_PUBLISH_ENABLED: 'true',
      THREADS_APP_SECRET: 'threads-secret-999',
      THREADS_WEBHOOK_VERIFY_TOKEN: 'threads-verify-456',
      THREADS_ACCESS_TOKEN: fakeToken,
    },
    fetchImpl
  );

  // GET verify uses THREADS_WEBHOOK_VERIFY_TOKEN
  assert.equal(
    (await fetch(base + '/api/threads/webhook?hub.mode=subscribe&hub.verify_token=verify-secret-123&hub.challenge=111')).status,
    403
  );
  const okVerify = await fetch(
    base + '/api/threads/webhook?hub.mode=subscribe&hub.verify_token=threads-verify-456&hub.challenge=ok-th'
  );
  assert.equal(okVerify.status, 200);
  assert.equal(await okVerify.text(), 'ok-th');

  // Register live Threads channel
  assert.equal(
    (
      await api('/api/channels', {
        method: 'POST',
        body: {
          platform: 'threads',
          name: 'Threads Live',
          handle: '@mybrand',
          connectionMode: 'live',
          envTokenKey: 'THREADS_ACCESS_TOKEN',
          accountExternalId: 'th-acc-1',
        },
      })
    ).status,
    201
  );

  // Validation: threads rule with dmEnabled=true or replyCommentEnabled=false must fail
  assert.equal(
    (
      await api('/api/automations/rules', {
        method: 'POST',
        body: {
          name: 'Bad TH DM',
          platform: 'threads',
          keywords: 'harga',
          replyCommentEnabled: true,
          replyCommentText: 'Halo',
          dmEnabled: true,
          dmText: 'DM',
        },
      })
    ).status,
    400
  );
  assert.equal(
    (
      await api('/api/automations/rules', {
        method: 'POST',
        body: {
          name: 'Bad TH No Reply',
          platform: 'threads',
          keywords: 'harga',
          replyCommentEnabled: false,
          dmEnabled: false,
        },
      })
    ).status,
    400
  );

  // Create 'all' rule with DM enabled & dmLinkUrl (must skip DM & not leak dmLinkUrl when {link} absent)
  const allRes = await api('/api/automations/rules', {
    method: 'POST',
    body: {
      name: 'All Rule',
      platform: 'all',
      keywords: 'harga',
      replyCommentEnabled: true,
      replyCommentText: 'Cek info ya {name}!',
      dmEnabled: true,
      dmText: 'DM rahasia {link}',
      dmLinkUrl: 'https://example.com/private',
      enabled: true,
    },
  });
  assert.equal(allRes.status, 201);
  const { rule: allRule } = await allRes.json();

  // Updating 'all' rule with dmEnabled=true to platform='threads' must fail
  assert.equal(
    (await api('/api/automations/rules/' + allRule.id, { method: 'PUT', body: { platform: 'threads' } })).status,
    400
  );

  // Invalid signature using META_APP_SECRET must be rejected with 401
  const payload = JSON.stringify({
    topic: 'moderate',
    target_id: 'root-55',
    values: [
      {
        field: 'replies',
        value: {
          id: 'th-self-1',
          username: 'MyBrand',
          text: 'harga test',
          root_post: { id: 'root-55', owner_id: 'th-acc-1' },
          replied_to: { id: 'root-55' },
        },
      },
      {
        field: 'replies',
        value: {
          id: 'th-reply-ok',
          username: 'doni',
          text: 'Harga berapa min?',
          owner: { owner_id: 'cust-77' },
          root_post: { id: 'root-55', owner_id: 'th-acc-1' },
          replied_to: { id: 'root-55' },
        },
      },
    ],
  });
  assert.equal(
    (
      await fetch(base + '/api/threads/webhook', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-hub-signature-256': signMeta(payload, 'meta-app-secret-xyz'),
        },
        body: payload,
      })
    ).status,
    401
  );

  const badJson = '{invalid';
  assert.equal(
    (
      await fetch(base + '/api/threads/webhook', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-hub-signature-256': signMeta(badJson, 'threads-secret-999'),
        },
        body: badJson,
      })
    ).status,
    400
  );

  const okHook = await fetch(base + '/api/threads/webhook', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-hub-signature-256': signMeta(payload, 'threads-secret-999'),
    },
    body: payload,
  });
  assert.equal(okHook.status, 200);
  const body = await okHook.json();
  assert.equal(body.received, 2);
  assert.equal(body.results[0].status, 'ignored');
  assert.equal(body.results[1].status, 'matched');

  // Verify 2-step Threads API call and no DM/private reply request
  assert.equal(requests.length, 2);
  assert.equal(requests[0].url, thCreateUrl);
  assert.equal(requests[1].url, thPubUrl);
  const createParams = new URLSearchParams(requests[0].body);
  assert.equal(createParams.get('media_type'), 'TEXT');
  assert.equal(createParams.get('reply_to_id'), 'th-reply-ok');
  assert.equal(createParams.get('text'), 'Cek info ya @doni!');
  assert.equal(createParams.get('access_token'), fakeToken);
  const pubParams = new URLSearchParams(requests[1].body);
  assert.equal(pubParams.get('creation_id'), 'th-container-7');
  assert.equal(pubParams.get('access_token'), fakeToken);

  // Verify log records sent public reply and skipped DM
  const logs = await (await api('/api/automations/logs?platform=threads')).json();
  assert.equal(logs.logs.length, 1);
  assert.equal(logs.logs[0].commentReplyStatus, 'sent');
  assert.equal(logs.logs[0].commentReplyId, 'th-published-9');
  assert.equal(logs.logs[0].dmStatus, 'skipped');
  assert.equal(logs.logs[0].dmText, '');

  // Verify status endpoint exposes Threads metadata
  const status = await (await api('/api/automations/status')).json();
  assert.equal(status.threadsVerifyTokenConfigured, true);
  assert.equal(status.threadsAppSecretConfigured, true);
  assert.equal(status.threadsWebhookUrl, '/api/threads/webhook');
  assert.equal(status.threadsLiveChannelsCount, 1);

  // Simulator supports threads and skips DM
  const simRes = await api('/api/automations/simulate', {
    method: 'POST',
    body: {
      platform: 'threads',
      commenterName: 'siti',
      commentText: 'harga dong',
      isNestedReply: false,
    },
  });
  assert.equal(simRes.status, 200);
  const sim = await simRes.json();
  assert.equal(sim.status, 'matched');
  assert.equal(sim.log.commentReplyStatus, 'simulated');
  assert.equal(sim.log.dmStatus, 'skipped');
});

test('ig_fb rule matches Instagram and Facebook with comment reply + DM while ignoring Threads', async (t) => {
  const { api } = await setupApp(t);
  const createRule = await api('/api/automations/rules', {
    method: 'POST',
    body: {
      name: 'IG & FB Promo',
      platform: 'ig_fb',
      keywords: 'promo, diskon',
      replyCommentEnabled: true,
      replyCommentText: 'Cek DM ya {name}!',
      dmEnabled: true,
      dmText: 'Halo {name}, detail promo: {link}',
      dmLinkUrl: 'https://example.com/promo',
    },
  });
  assert.equal(createRule.status, 201);
  const created = await createRule.json();
  assert.equal(created.rule.platform, 'ig_fb');

  for (const platform of ['instagram', 'facebook']) {
    const res = await api('/api/automations/simulate', {
      method: 'POST',
      body: {
        platform,
        commenterName: 'budi',
        commentText: 'mau promo dong',
        isNestedReply: false,
      },
    });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.status, 'matched');
    assert.equal(data.log.commentReplyStatus, 'simulated');
    assert.equal(data.log.dmStatus, 'simulated');
  }

  const thRes = await api('/api/automations/simulate', {
    method: 'POST',
    body: {
      platform: 'threads',
      commenterName: 'ani',
      commentText: 'mau promo dong',
      isNestedReply: false,
    },
  });
  assert.equal(thRes.status, 200);
  const thData = await thRes.json();
  assert.notEqual(thData.status, 'matched');
  assert.equal(thData.rule, undefined);
});
