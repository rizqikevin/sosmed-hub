'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createApp } = require('../backend/app');
const { fakeGoogle, origin, session } = require('./google-helper');
const {
  classifyPublishError,
  computeRetryDelayMs,
  processTarget,
} = require('../lib/scheduler');
const { syncDueMetrics } = require('../lib/insights');
const { formatPublishNotification, formatTokenHealthAlert, formatInsightsHealthAlert } = require('../lib/telegram');
const { publishMeta } = require('../lib/publishers/meta');
const { publishWebhook } = require('../lib/publishers/webhook');

function makeTempApp(extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sosmedhub-retry-'));
  const app = createApp({
    dataDir: dir,
    port: 0,
    livePublishEnabled: true,
    importBaseDir: path.join(dir, 'import-base'),
    ...extra,
    env: {
      GOOGLE_CLIENT_ID: 'test',
      GOOGLE_CLIENT_SECRET: 'test',
      ...(extra.env || {}),
    },
    googleFetch: fakeGoogle(),
  });
  const cleanup = async () => {
    await app.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  };
  return { app, dir, cleanup };
}

test('classifyPublishError distinguishes transient vs permanent errors accurately', () => {
  assert.equal(classifyPublishError(Object.assign(new Error('rate'), { httpStatus: 429 })).retryable, true);
  assert.equal(classifyPublishError(Object.assign(new Error('meta limit'), { metaCode: 17 })).retryable, true);
  assert.equal(classifyPublishError(Object.assign(new Error('meta limit'), { metaCode: 613 })).retryable, true);
  assert.equal(classifyPublishError(Object.assign(new Error('down'), { httpStatus: 503 })).retryable, true);
  assert.equal(classifyPublishError(Object.assign(new Error('timeout'), { name: 'TimeoutError' })).retryable, true);
  assert.equal(classifyPublishError(Object.assign(new Error('reset'), { code: 'ECONNRESET' })).retryable, true);
  assert.equal(classifyPublishError(new Error('Webhook gagal (502): upstream')).retryable, true);
  assert.equal(classifyPublishError(new Error('fetch failed')).retryable, true);

  assert.equal(classifyPublishError(Object.assign(new Error('bad'), { httpStatus: 400 })).retryable, false);
  assert.equal(classifyPublishError(Object.assign(new Error('unauth'), { httpStatus: 401 })).retryable, false);
  assert.equal(classifyPublishError(Object.assign(new Error('forbid'), { httpStatus: 403 })).retryable, false);
  assert.equal(classifyPublishError(Object.assign(new Error('missing'), { httpStatus: 404 })).retryable, false);
  assert.equal(classifyPublishError(Object.assign(new Error('expired'), { metaCode: 190 })).retryable, false);
  assert.equal(classifyPublishError(Object.assign(new Error('perm'), { metaCode: 10 })).retryable, false);
  assert.equal(classifyPublishError(Object.assign(new Error('invalid'), { metaCode: 100 })).retryable, false);
  assert.equal(classifyPublishError(Object.assign(new Error('sub'), { metaCode: 200 })).retryable, false);
  const missingIdClass = classifyPublishError(
    Object.assign(new Error('no id'), { code: 'META_MISSING_EXTERNAL_ID', retryable: false, containerId: 'c_1' })
  );
  assert.equal(missingIdClass.retryable, false);
  assert.equal(missingIdClass.ambiguous, true);
  assert.equal(missingIdClass.containerId, 'c_1');

  const ambMetaClass = classifyPublishError(
    Object.assign(new Error('timeout'), {
      code: 'META_AMBIGUOUS_PUBLISH',
      isTimeout: true,
      retryable: false,
      remoteCommitAmbiguous: true,
      publishStage: 'publish',
      containerId: 'c_2',
    })
  );
  assert.equal(ambMetaClass.retryable, false);
  assert.equal(ambMetaClass.ambiguous, true);
  assert.equal(ambMetaClass.publishStage, 'publish');
  assert.equal(ambMetaClass.containerId, 'c_2');

  const ambWhClass = classifyPublishError(
    Object.assign(new Error('wh 502'), {
      code: 'WEBHOOK_AMBIGUOUS_PUBLISH',
      httpStatus: 502,
      retryable: false,
      remoteCommitAmbiguous: true,
      publishStage: 'webhook',
    })
  );
  assert.equal(ambWhClass.retryable, false);
  assert.equal(ambWhClass.ambiguous, true);
  assert.equal(classifyPublishError(new Error('Media tidak valid untuk IG Stories')).retryable, false);
});

test('computeRetryDelayMs applies capped exponential backoff with positive jitter', () => {
  const base = 2 * 60_000;
  const max = 30 * 60_000;
  assert.equal(computeRetryDelayMs(1, { baseDelayMs: base, maxDelayMs: max, randomFn: () => 0 }), 2 * 60_000);
  assert.equal(computeRetryDelayMs(2, { baseDelayMs: base, maxDelayMs: max, randomFn: () => 0 }), 4 * 60_000);
  assert.equal(computeRetryDelayMs(3, { baseDelayMs: base, maxDelayMs: max, randomFn: () => 0 }), 8 * 60_000);
  assert.equal(computeRetryDelayMs(6, { baseDelayMs: base, maxDelayMs: max, randomFn: () => 0 }), 30 * 60_000);

  const jittered = computeRetryDelayMs(1, { baseDelayMs: base, maxDelayMs: max, jitterRatio: 0.2, randomFn: () => 1 });
  assert.equal(jittered, 2 * 60_000 + Math.round(2 * 60_000 * 0.2));

  const capped = computeRetryDelayMs(10, { baseDelayMs: base, maxDelayMs: max, jitterRatio: 0.2, randomFn: () => 1 });
  assert.equal(capped, max);
});

test('telegram formatters escape HTML for retrying, token health, and insights health', () => {
  const retryMsg = formatPublishNotification({
    status: 'retrying',
    postTitle: 'Promo <b>X</b>',
    channelName: 'IG & Co',
    platform: 'instagram',
    attempt: 1,
    maxAttempts: 3,
    nextRetryLocal: '2027-01-02 10:02 WIB',
    error: 'HTTP <503>',
  });
  assert.match(retryMsg, /Menjadwalkan Ulang/);
  assert.match(retryMsg, /Promo &lt;b&gt;X&lt;\/b&gt;/);
  assert.match(retryMsg, /Percobaan: 1\/3/);
  assert.match(retryMsg, /HTTP &lt;503&gt;/);

  const tokenMsg = formatTokenHealthAlert({
    channelName: 'Page <A>',
    platform: 'facebook',
    level: 'critical',
    reason: 'Hampir habis',
    expiresAtLocal: '2027-01-03 10:00 WIB',
    daysLeft: 1,
  });
  assert.match(tokenMsg, /Token Meta Hampir Habis/);
  assert.match(tokenMsg, /Page &lt;A&gt;/);

  const insMsg = formatInsightsHealthAlert({
    channelName: 'Threads <T>',
    platform: 'threads',
    errorCode: 'META_PERMISSION_DENIED',
    errorMessage: 'Scope hilang',
    consecutiveFailures: 2,
  });
  assert.match(insMsg, /Gangguan Sync Insights Meta/);
  assert.match(insMsg, /Gagal berturut-turut: 2x/);

  const ambFailMsg = formatPublishNotification({
    status: 'failed',
    postTitle: 'Live <IG>',
    channelName: 'IG Main',
    platform: 'instagram',
    error: 'Timeout',
    ambiguous: true,
  });
  assert.match(ambFailMsg, /Status publish ambigu/);
  assert.match(ambFailMsg, /cek akun dulu/);
});

test('publishMeta attaches httpStatus/metaCode and redacts secret token', async () => {
  const secret = 'EAAGsupersecretmeta12345';
  await assert.rejects(
    () =>
      publishMeta({
        platform: 'threads',
        accountId: '99',
        token: secret,
        caption: 'Halo',
        mediaUrls: [],
        graphVersion: 'v27.0',
        fetchImpl: async () =>
          Response.json(
            { error: { code: 17, error_subcode: 2, message: `Rate limit for ${secret}` } },
            { status: 429 }
          ),
      }),
    (err) => {
      assert.equal(err.httpStatus, 429);
      assert.equal(err.metaCode, 17);
      assert.equal(err.metaSubcode, 2);
      assert.doesNotMatch(err.message, /EAAGsupersecretmeta12345/);
      assert.match(err.message, /\[REDACTED\]/);
      assert.equal(classifyPublishError(err).retryable, true);
      return true;
    }
  );
});

test('processTarget retries transient webhook 503 up to maxAttempts, notifies Telegram, and fails permanently on 400', async () => {
  const { app, cleanup } = makeTempApp();
  try {
    const now = '2027-01-02T03:00:00.000Z';
    const baseMs = Date.parse(now);
    app.db.prepare(`
      INSERT INTO channels (id, platform, name, handle, brand_group, connection_mode, webhook_url, active, created_at, updated_at)
      VALUES ('ch_wh', 'facebook', 'WH Channel', '@wh', 'Test', 'webhook', 'https://n8n.example.com/hook', 1, ?, ?)
    `).run(now, now);
    app.db.prepare(`
      INSERT INTO posts (id, title, global_caption, is_demo, created_at, updated_at)
      VALUES ('post_r', 'Retry Post', 'Caption test', 0, ?, ?)
    `).run(now, now);
    app.db.prepare(`
      INSERT INTO post_targets (id, post_id, channel_id, status, scheduled_at, attempts, idempotency_key, created_at, updated_at)
      VALUES ('t_retry', 'post_r', 'ch_wh', 'scheduled', ?, 0, 'idem_retry', ?, ?)
    `).run(now, now, now);

    const tgMessages = [];
    let hookCalls = 0;
    const tgEnv = {
      TELEGRAM_ENABLED: 'true',
      TELEGRAM_BOT_TOKEN: 'bot123:tok',
      TELEGRAM_CHAT_ID: '777',
    };
    const mockFetch = async (url, init) => {
      if (String(url).includes('api.telegram.org')) {
        tgMessages.push(JSON.parse(init.body).text);
        return Response.json({ ok: true, result: { message_id: tgMessages.length } });
      }
      hookCalls += 1;
      if (hookCalls <= 3) {
        return Response.json({ error: 'server busy', retryable: true }, { status: 503 });
      }
      return Response.json({ externalId: 'ext_ok_1' }, { status: 200 });
    };

    // Attempt 1 -> retrying (scheduled + 2 min)
    const r1 = await processTarget(app.db, app.config, 't_retry', {
      env: tgEnv,
      fetchImpl: mockFetch,
      nowMs: baseMs,
      maxAttempts: 3,
      retryBaseDelayMs: 120_000,
      randomFn: () => 0,
    });
    assert.equal(r1.ok, false);
    assert.equal(r1.retrying, true);
    assert.equal(r1.attempt, 1);
    assert.equal(r1.delayMs, 120_000);
    let row = app.db.prepare('SELECT status, attempts, scheduled_at FROM post_targets WHERE id = ?').get('t_retry');
    assert.equal(row.status, 'scheduled');
    assert.equal(row.attempts, 1);
    assert.equal(row.scheduled_at, new Date(baseMs + 120_000).toISOString());

    // Attempt 2 -> retrying (scheduled + 4 min)
    const r2 = await processTarget(app.db, app.config, 't_retry', {
      env: tgEnv,
      fetchImpl: mockFetch,
      nowMs: baseMs + 120_000,
      maxAttempts: 3,
      retryBaseDelayMs: 120_000,
      randomFn: () => 0,
    });
    assert.equal(r2.retrying, true);
    assert.equal(r2.attempt, 2);
    assert.equal(r2.delayMs, 240_000);

    // Attempt 3 -> exhausted maxAttempts -> final failed
    const r3 = await processTarget(app.db, app.config, 't_retry', {
      env: tgEnv,
      fetchImpl: mockFetch,
      nowMs: baseMs + 360_000,
      maxAttempts: 3,
      retryBaseDelayMs: 120_000,
      randomFn: () => 0,
    });
    assert.equal(r3.retrying, false);
    assert.equal(r3.attempt, 3);
    row = app.db.prepare('SELECT status, attempts FROM post_targets WHERE id = ?').get('t_retry');
    assert.equal(row.status, 'failed');
    assert.equal(row.attempts, 3);

    const logStatuses = app.db
      .prepare('SELECT status FROM publish_logs WHERE target_id = ? ORDER BY rowid ASC')
      .all('t_retry')
      .map((l) => l.status);
    assert.deepEqual(logStatuses, ['retrying', 'retrying', 'failed']);
    assert.equal(tgMessages.length, 3);
    assert.match(tgMessages[0], /Menjadwalkan Ulang/);
    assert.match(tgMessages[1], /Percobaan: 2\/3/);
    assert.match(tgMessages[2], /Gagal Publikasi/);

    // Permanent 400 fails immediately without retry
    app.db.prepare(`
      INSERT INTO post_targets (id, post_id, channel_id, status, scheduled_at, attempts, idempotency_key, created_at, updated_at)
      VALUES ('t_perm', 'post_r', 'ch_wh', 'scheduled', ?, 0, 'idem_perm', ?, ?)
    `).run(now, now, now);
    const permRes = await processTarget(app.db, app.config, 't_perm', {
      env: tgEnv,
      fetchImpl: async (url) => {
        if (String(url).includes('api.telegram.org')) return Response.json({ ok: true, result: { message_id: 99 } });
        return new Response('bad payload', { status: 400 });
      },
      nowMs: baseMs,
    });
    assert.equal(permRes.retrying, false);
    assert.equal(app.db.prepare('SELECT status FROM post_targets WHERE id = ?').get('t_perm').status, 'failed');
  } finally {
    await cleanup();
  }
});

test('metaConnect inspectTokenHealth + checkTokenHealthAndAlert handle expiry, auto-refresh, debug_token dedupe, cooldown, and /api/meta/health auth', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sosmedhub-health-'));
  const vaultKey = crypto.randomBytes(32).toString('base64');
  const nowMs = Date.parse('2027-01-02T03:00:00.000Z');
  const day = 86_400_000;

  let debugCalls = 0;
  let refreshCalls = 0;
  let tgShouldFail = false;
  const tgMessages = [];
  let tokenValid = true;
  let dataAccessExpSec = Math.floor((nowMs + 5 * day) / 1000);

  const metaFetch = async (url, init) => {
    const u = String(url);
    if (u.includes('api.telegram.org')) {
      if (tgShouldFail) return new Response('tg down', { status: 500 });
      tgMessages.push(JSON.parse(init.body).text);
      return Response.json({ ok: true, result: { message_id: tgMessages.length } });
    }
    if (u.includes('/debug_token')) {
      debugCalls += 1;
      return Response.json({
        data: {
          is_valid: tokenValid,
          expires_at: 0,
          data_access_expires_at: dataAccessExpSec,
        },
      });
    }
    if (u.includes('/refresh_access_token')) {
      refreshCalls += 1;
      return Response.json({ access_token: 'th_refreshed_tok_secret', expires_in: 5184000 });
    }
    throw new Error('Unexpected fetch URL: ' + u);
  };

  const env = {
    GOOGLE_CLIENT_ID: 'test',
    GOOGLE_CLIENT_SECRET: 'test',
    META_VAULT_KEY: vaultKey,
    META_APP_ID: '123456',
    META_APP_SECRET: 'fb_app_secret_1234567890',
    TELEGRAM_ENABLED: 'true',
    TELEGRAM_BOT_TOKEN: 'bot:token',
    TELEGRAM_CHAT_ID: '555',
  };
  const app = createApp({ dataDir: dir, port: 0, googleFetch: fakeGoogle(), metaFetch, env });
  const nowIso = new Date(nowMs).toISOString();

  // Seed connected FB + IG sharing same Page token, plus Threads expiring in 4 days
  const encryptSlot = (slot, obj) => {
    const key = Buffer.from(vaultKey, 'base64');
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(Buffer.from(slot));
    const ct = Buffer.concat([cipher.update(JSON.stringify(obj)), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), ct]).toString('base64');
  };
  app.db.prepare(`
    INSERT INTO channels (id, platform, name, handle, brand_group, connection_mode, env_token_key, account_external_id, active, created_at, updated_at)
    VALUES
      ('ch_fb', 'facebook', 'FB Demo', 'FB Demo', 'Meta', 'live', 'META_OAUTH', 'fb1', 1, ?, ?),
      ('ch_ig', 'instagram', 'IG Demo', '@igdemo', 'Meta', 'live', 'META_OAUTH', 'ig1', 1, ?, ?),
      ('ch_th', 'threads', 'TH Demo', '@thdemo', 'Meta', 'live', 'META_OAUTH', 'th1', 1, ?, ?)
  `).run(nowIso, nowIso, nowIso, nowIso, nowIso, nowIso);
  app.db.prepare('INSERT OR REPLACE INTO meta_vault VALUES (?, ?)').run(
    'channel:ch_fb',
    encryptSlot('channel:ch_fb', { platform: 'facebook', id: 'fb1', name: 'FB Demo', token: 'shared_page_tok_secret' })
  );
  app.db.prepare('INSERT OR REPLACE INTO meta_vault VALUES (?, ?)').run(
    'channel:ch_ig',
    encryptSlot('channel:ch_ig', { platform: 'instagram', id: 'ig1', name: 'IG Demo', token: 'shared_page_tok_secret' })
  );
  app.db.prepare('INSERT OR REPLACE INTO meta_vault VALUES (?, ?)').run(
    'channel:ch_th',
    encryptSlot('channel:ch_th', { platform: 'threads', id: 'th1', name: 'TH Demo', token: 'th_old_tok_secret', expiry: nowMs + 4 * day })
  );

  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  try {
    const baseUrl = `http://localhost:${app.server.address().port}`;
    // 1. Auth boundary
    const unauth = await fetch(`${baseUrl}/api/meta/health`);
    assert.equal(unauth.status, 401);

    // 2. Authenticated GET /api/meta/health?verify=1 returns report without leaking any token/secret
    const cookie = await session(baseUrl);
    const res = await fetch(`${baseUrl}/api/meta/health?verify=1`, { headers: { Cookie: cookie, Origin: origin } });
    assert.equal(res.status, 200);
    const health = await res.json();
    assert.equal(health.total, 3);
    assert.equal(health.warnings, 3);
    assert.equal(debugCalls, 1, 'debug_token must be deduplicated for shared FB/IG Page token');
    assert.equal(refreshCalls, 0, 'GET /api/meta/health must not auto-refresh');
    const serialized = JSON.stringify(health);
    assert.doesNotMatch(serialized, /shared_page_tok_secret|th_old_tok_secret|fb_app_secret/);

    // 3. Failed Telegram send does NOT consume cooldown
    tgShouldFail = true;
    const failedAlert = await app.config.meta.checkTokenHealthAndAlert({ env, nowMs, verifyRemote: true, autoRefreshThreads: true });
    assert.equal(refreshCalls, 1, 'Threads token within 7d should auto-refresh');
    assert.equal(failedAlert.channels.find((c) => c.channelId === 'ch_th').level, 'ok');
    assert.equal(failedAlert.alertsSent, 0);

    // 4. Subsequent successful send fires alerts for FB & IG (2 alerts)
    tgShouldFail = false;
    const sentAlert = await app.config.meta.checkTokenHealthAndAlert({ env, nowMs: nowMs + 1000, verifyRemote: true, autoRefreshThreads: true });
    assert.equal(sentAlert.alertsSent, 2);
    assert.equal(tgMessages.length, 2);

    // 5. Within 24h cooldown at same severity -> skipped
    const skippedAlert = await app.config.meta.checkTokenHealthAndAlert({ env, nowMs: nowMs + 60_000, verifyRemote: true, autoRefreshThreads: true });
    assert.equal(skippedAlert.alertsSent, 0);
    assert.equal(skippedAlert.alertsSkippedCooldown, 2);

    // 6. Escalation (is_valid: false -> invalid) immediately alerts again
    tokenValid = false;
    const escalated = await app.config.meta.checkTokenHealthAndAlert({ env, nowMs: nowMs + 120_000, verifyRemote: true, autoRefreshThreads: true });
    assert.equal(escalated.alertsSent, 2);
    assert.match(tgMessages[2], /Tidak Valid/);

    // 7. Recovery clears state so future warning fires immediately
    tokenValid = true;
    dataAccessExpSec = Math.floor((nowMs + 60 * day) / 1000);
    const recovered = await app.config.meta.checkTokenHealthAndAlert({ env, nowMs: nowMs + 180_000, verifyRemote: true, autoRefreshThreads: true });
    assert.equal(recovered.healthy, 3);
    assert.equal(recovered.alertsSent, 0);
    const stateRow = app.db.prepare("SELECT value FROM app_meta WHERE key = 'meta_token_health_alerts'").get();
    assert.deepEqual(JSON.parse(stateRow.value), {});
  } finally {
    await app.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('syncDueMetrics alerts Telegram after consecutive META_PERMISSION_DENIED / META_TOKEN_INVALID and resets on recovery', async () => {
  const { app, cleanup } = makeTempApp();
  try {
    const now = '2027-01-02T03:00:00.000Z';
    app.db.prepare(`
      INSERT INTO channels (id, platform, name, handle, brand_group, connection_mode, env_token_key, account_external_id, active, created_at, updated_at)
      VALUES ('ch_ins_fb', 'facebook', 'FB Insights', 'FB Insights', 'Meta', 'live', 'META_OAUTH', 'fb99', 1, ?, ?)
    `).run(now, now);
    app.db.prepare(`
      INSERT INTO posts (id, title, global_caption, is_demo, created_at, updated_at)
      VALUES ('p_ins', 'Post Ins', 'Cap', 0, ?, ?)
    `).run(now, now);
    app.db.prepare(`
      INSERT INTO post_targets (id, post_id, channel_id, status, publish_mode, external_post_id, published_at, idempotency_key, created_at, updated_at)
      VALUES ('t_ins_1', 'p_ins', 'ch_ins_fb', 'published', 'live', 'ext_1', ?, 'idem_ins_1', ?, ?)
    `).run(now, now, now);

    const tgMessages = [];
    const env = {
      TELEGRAM_ENABLED: 'true',
      TELEGRAM_BOT_TOKEN: 'bot:ins',
      TELEGRAM_CHAT_ID: '999',
    };
    const throwingMeta = {
      async token() {
        throw new Error('vault expired fb_secret_should_not_leak');
      },
    };
    const fetchImpl = async (url, init) => {
      if (String(url).includes('api.telegram.org')) {
        tgMessages.push(JSON.parse(init.body).text);
        return Response.json({ ok: true, result: { message_id: tgMessages.length } });
      }
      throw new Error('Unexpected fetch ' + url);
    };

    // 1st failure -> below threshold (2), no alert yet
    const r1 = await syncDueMetrics(app.db, app.config, { env, meta: throwingMeta, fetchImpl, nowIso: now, alertThreshold: 2 });
    assert.equal(r1[0].errorCode, 'META_TOKEN_INVALID');
    assert.doesNotMatch(JSON.stringify(r1), /fb_secret_should_not_leak/);
    assert.equal(tgMessages.length, 0);

    // 2nd consecutive failure -> triggers alert
    const r2 = await syncDueMetrics(app.db, app.config, {
      env,
      meta: throwingMeta,
      fetchImpl,
      nowIso: new Date(Date.parse(now) + 60_000).toISOString(),
      alertThreshold: 2,
    });
    assert.equal(r2[0].errorCode, 'META_TOKEN_INVALID');
    assert.equal(tgMessages.length, 1);
    assert.match(tgMessages[0], /META_TOKEN_INVALID/);
    assert.match(tgMessages[0], /Gagal berturut-turut: 2x/);

    // 3rd consecutive failure inside cooldown -> no duplicate alert
    await syncDueMetrics(app.db, app.config, {
      env,
      meta: throwingMeta,
      fetchImpl,
      nowIso: new Date(Date.parse(now) + 120_000).toISOString(),
      alertThreshold: 2,
    });
    assert.equal(tgMessages.length, 1);

    // Recovery resets failure count
    const okMeta = { async token() { return 'valid_tok'; } };
    const okFetch = async (url) => {
      if (String(url).includes('/insights')) {
        return Response.json({ data: [{ name: 'post_media_view', values: [{ value: 100 }] }] });
      }
      return Response.json({ reactions: { summary: { total_count: 5 } }, comments: { summary: { total_count: 1 } }, shares: { count: 0 } });
    };
    const rOk = await syncDueMetrics(app.db, app.config, {
      env,
      meta: okMeta,
      fetchImpl: okFetch,
      nowIso: new Date(Date.parse(now) + 180_000).toISOString(),
      alertThreshold: 2,
    });
    assert.equal(rOk[0].ok, true);
    const stateRow = app.db.prepare("SELECT value FROM app_meta WHERE key = 'insights_health_state'").get();
    assert.deepEqual(JSON.parse(stateRow.value), {});
  } finally {
    await cleanup();
  }
});

test('publishMeta marks publish-step timeout/5xx/invalid-JSON/missing-ID ambiguous and keeps pre-commit/connect errors retryable', async () => {
  const secret = ['tok', 'ambig', 'redaction', 'test'].join('-');
  const cdnBase = ['https:', '', 'cdn.example.invalid'].join('/');
  const uploadBase = ['https:', '', 'rupload.facebook.invalid'].join('/');
  const imgUrl = cdnBase + '/pic.jpg';
  const vidUrl = cdnBase + '/vid.mp4';

  // 1. Pre-commit IG container 503 -> retryable, NOT ambiguous
  await assert.rejects(
    () =>
      publishMeta({
        platform: 'instagram',
        accountId: 'ig_1',
        token: secret,
        caption: 'Hi',
        mediaItems: [{ url: imgUrl, kind: 'image' }],
        fetchImpl: async () => new Response('down', { status: 503 }),
      }),
    (err) => {
      assert.equal(err.retryable, true);
      assert.equal(Boolean(err.remoteCommitAmbiguous), false);
      assert.equal(err.publishStage, 'pre_commit');
      return true;
    }
  );

  // 2. Publish-step ECONNREFUSED -> retryable (never connected)
  await assert.rejects(
    () =>
      publishMeta({
        platform: 'threads',
        accountId: 'th_1',
        token: secret,
        caption: 'Hi',
        fetchImpl: async (url) => {
          if (String(url).endsWith('/threads')) return Response.json({ id: 'th_c1' });
          const e = new Error('connect ECONNREFUSED');
          e.code = 'ECONNREFUSED';
          throw e;
        },
      }),
    (err) => {
      assert.equal(err.retryable, true);
      assert.equal(Boolean(err.remoteCommitAmbiguous), false);
      assert.equal(err.publishStage, 'publish_connect');
      assert.equal(err.containerId, 'th_c1');
      return true;
    }
  );

  // 3. Publish-step HTTP 429 -> retryable (rate limited before publish)
  await assert.rejects(
    () =>
      publishMeta({
        platform: 'threads',
        accountId: 'th_1',
        token: secret,
        caption: 'Hi',
        fetchImpl: async (url) => {
          if (String(url).endsWith('/threads')) return Response.json({ id: 'th_c2' });
          return Response.json({ error: { code: 4, message: 'rate limit' } }, { status: 429 });
        },
      }),
    (err) => {
      assert.equal(err.retryable, true);
      assert.equal(Boolean(err.remoteCommitAmbiguous), false);
      return true;
    }
  );

  // 4. Threads publish HTTP 500 -> ambiguous, non-retryable, secret redacted
  await assert.rejects(
    () =>
      publishMeta({
        platform: 'threads',
        accountId: 'th_1',
        token: secret,
        caption: 'Hi',
        fetchImpl: async (url) => {
          if (String(url).endsWith('/threads')) return Response.json({ id: 'th_c3' });
          return new Response('upstream err ' + secret, { status: 500 });
        },
      }),
    (err) => {
      assert.equal(err.code, 'META_AMBIGUOUS_PUBLISH');
      assert.equal(err.retryable, false);
      assert.equal(err.remoteCommitAmbiguous, true);
      assert.equal(err.containerId, 'th_c3');
      assert.equal(err.message.includes(secret), false);
      assert.match(err.message, /ambigu/i);
      return true;
    }
  );

  // 5. FB feed invalid JSON on HTTP 200 -> ambiguous, non-retryable
  await assert.rejects(
    () =>
      publishMeta({
        platform: 'facebook',
        accountId: 'fb_1',
        token: secret,
        caption: 'Hi',
        fetchImpl: async () => new Response('<html>not json</html>', { status: 200 }),
      }),
    (err) => {
      assert.equal(err.code, 'META_AMBIGUOUS_PUBLISH');
      assert.equal(err.retryable, false);
      assert.equal(err.remoteCommitAmbiguous, true);
      return true;
    }
  );

  // 6. FB photo_stories missing ID -> META_MISSING_EXTERNAL_ID, ambiguous
  await assert.rejects(
    () =>
      publishMeta({
        platform: 'facebook',
        accountId: 'fb_1',
        token: secret,
        postFormat: 'stories',
        mediaItems: [{ url: imgUrl, kind: 'image' }],
        fetchImpl: async (url) => {
          if (String(url).endsWith('/photos')) return Response.json({ id: 'ph_1' });
          return Response.json({});
        },
      }),
    (err) => {
      assert.equal(err.code, 'META_MISSING_EXTERNAL_ID');
      assert.equal(err.retryable, false);
      assert.equal(err.remoteCommitAmbiguous, true);
      assert.equal(err.containerId, 'ph_1');
      return true;
    }
  );

  // 7. FB video_stories upload 503 -> pre-commit retryable; finish {} -> ambiguous missing ID
  await assert.rejects(
    () =>
      publishMeta({
        platform: 'facebook',
        accountId: 'fb_1',
        token: secret,
        postFormat: 'stories',
        mediaItems: [{ url: vidUrl, kind: 'video' }],
        fetchImpl: async (url) => {
          if (String(url).endsWith('/video_stories')) {
            return Response.json({ video_id: 'v_1', upload_url: uploadBase + '/up/1' });
          }
          return new Response('temp error', { status: 503 });
        },
      }),
    (err) => {
      assert.equal(err.retryable, true);
      assert.equal(Boolean(err.remoteCommitAmbiguous), false);
      assert.equal(err.publishStage, 'pre_commit');
      assert.equal(err.containerId, 'v_1');
      return true;
    }
  );
  await assert.rejects(
    () =>
      publishMeta({
        platform: 'facebook',
        accountId: 'fb_1',
        token: secret,
        postFormat: 'stories',
        mediaItems: [{ url: vidUrl, kind: 'video' }],
        fetchImpl: async (url, init) => {
          const u = String(url);
          const params = init?.body instanceof URLSearchParams ? init.body : null;
          if (u.endsWith('/video_stories') && params?.get('upload_phase') === 'start') {
            return Response.json({ video_id: 'v_2', upload_url: uploadBase + '/up/2' });
          }
          if (u.startsWith(uploadBase + '/')) {
            return Response.json({ success: true });
          }
          return Response.json({});
        },
      }),
    (err) => {
      assert.equal(err.code, 'META_MISSING_EXTERNAL_ID');
      assert.equal(err.retryable, false);
      assert.equal(err.remoteCommitAmbiguous, true);
      assert.equal(err.containerId, 'v_2');
      return true;
    }
  );

  // 8. IG Carousel & Stories publish-step timeout / missing ID -> ambiguous
  await assert.rejects(
    () =>
      publishMeta({
        platform: 'instagram',
        accountId: 'ig_1',
        token: secret,
        postFormat: 'carousel',
        mediaItems: [{ url: imgUrl, kind: 'image' }, { url: imgUrl, kind: 'image' }],
        fetchImpl: async (url, init) => {
          const u = String(url);
          if (u.includes('fields=status_code')) return Response.json({ status_code: 'FINISHED' });
          if (u.endsWith('/media')) {
            const p = init?.body instanceof URLSearchParams ? init.body : null;
            return Response.json({ id: p?.get('media_type') === 'CAROUSEL' ? 'ig_car_p1' : 'ig_car_c1' });
          }
          const e = new Error('timeout');
          e.name = 'TimeoutError';
          throw e;
        },
      }),
    (err) => {
      assert.equal(err.code, 'META_AMBIGUOUS_PUBLISH');
      assert.equal(err.retryable, false);
      assert.equal(err.remoteCommitAmbiguous, true);
      assert.equal(err.containerId, 'ig_car_p1');
      return true;
    }
  );
});

test('processTarget fails closed without retry on Meta timeout-after-remote-success and ambiguous webhook failures', async () => {
  const hookUrl = ['https:', '', 'n8n.example.invalid', 'hook'].join('/');
  const { app, cleanup } = makeTempApp({
    env: {
      THREADS_TOKEN: 'th_live_secret_12345',
      TELEGRAM_ENABLED: 'true',
      TELEGRAM_BOT_TOKEN: 'bot:amb',
      TELEGRAM_CHAT_ID: '888',
    },
  });
  try {
    const now = '2027-01-02T04:00:00.000Z';
    const baseMs = Date.parse(now);
    app.db.prepare(`
      INSERT INTO channels (id, platform, name, handle, brand_group, connection_mode, env_token_key, account_external_id, active, created_at, updated_at)
      VALUES ('ch_th_amb', 'threads', 'Threads Live', '@thlive', 'Test', 'live', 'THREADS_TOKEN', 'th_acc_1', 1, ?, ?)
    `).run(now, now);
    app.db.prepare(`
      INSERT INTO channels (id, platform, name, handle, brand_group, connection_mode, webhook_url, active, created_at, updated_at)
      VALUES ('ch_wh_amb', 'facebook', 'WH Ambiguous', '@whamb', 'Test', 'webhook', ?, 1, ?, ?)
    `).run(hookUrl, now, now);
    app.db.prepare(`
      INSERT INTO posts (id, title, global_caption, is_demo, created_at, updated_at)
      VALUES ('post_amb', 'Ambiguous Publish Post', 'Halo', 0, ?, ?)
    `).run(now, now);
    app.db.prepare(`
      INSERT INTO post_targets (id, post_id, channel_id, status, scheduled_at, attempts, idempotency_key, created_at, updated_at)
      VALUES
        ('t_th_amb', 'post_amb', 'ch_th_amb', 'scheduled', ?, 0, 'idem_th_amb', ?, ?),
        ('t_wh_503', 'post_amb', 'ch_wh_amb', 'scheduled', ?, 0, 'idem_wh_503', ?, ?),
        ('t_wh_to', 'post_amb', 'ch_wh_amb', 'scheduled', ?, 0, 'idem_wh_to', ?, ?)
    `).run(now, now, now, now, now, now, now, now, now);

    const tgEnv = {
      THREADS_TOKEN: 'th_live_secret_12345',
      TELEGRAM_ENABLED: 'true',
      TELEGRAM_BOT_TOKEN: 'bot:amb',
      TELEGRAM_CHAT_ID: '888',
    };
    const tgMessages = [];
    let threadsPublishCalls = 0;
    let remoteAccepted = false;

    const rTh = await processTarget(app.db, app.config, 't_th_amb', {
      env: tgEnv,
      nowMs: baseMs,
      maxAttempts: 3,
      fetchImpl: async (url, init) => {
        const u = String(url);
        if (u.includes('api.telegram.org')) {
          tgMessages.push(JSON.parse(init.body).text);
          return Response.json({ ok: true, result: { message_id: tgMessages.length } });
        }
        if (u.endsWith('/threads')) {
          return Response.json({ id: 'th_container_42' });
        }
        if (u.endsWith('/threads_publish')) {
          threadsPublishCalls += 1;
          // Remote accepted & published, then connection timed out before response reached us
          remoteAccepted = true;
          const e = new Error('The operation was aborted due to timeout');
          e.name = 'TimeoutError';
          throw e;
        }
        throw new Error('Unexpected URL: ' + u);
      },
    });
    assert.equal(remoteAccepted, true);
    assert.equal(threadsPublishCalls, 1, 'Must never auto-retry ambiguous publish');
    assert.equal(rTh.ok, false);
    assert.equal(rTh.retrying, false);
    assert.equal(rTh.ambiguous, true);
    assert.equal(rTh.containerId, 'th_container_42');
    assert.equal(rTh.retryReason, 'ambiguous_remote_commit');
    assert.equal(app.db.prepare('SELECT status, attempts FROM post_targets WHERE id = ?').get('t_th_amb').status, 'failed');
    const logMeta = JSON.parse(
      app.db.prepare('SELECT response_json FROM publish_logs WHERE target_id = ?').get('t_th_amb').response_json
    );
    assert.equal(logMeta.ambiguous, true);
    assert.equal(logMeta.containerId, 'th_container_42');
    assert.equal(logMeta.publishStage, 'publish');
    assert.match(tgMessages[0], /Status publish ambigu/);

    // Webhook plain 503 (no explicit retryable: true) must fail closed
    const rWh503 = await processTarget(app.db, app.config, 't_wh_503', {
      env: tgEnv,
      nowMs: baseMs,
      maxAttempts: 3,
      fetchImpl: async (url, init) => {
        if (String(url).includes('api.telegram.org')) {
          tgMessages.push(JSON.parse(init.body).text);
          return Response.json({ ok: true, result: { message_id: tgMessages.length } });
        }
        return new Response('upstream 503', { status: 503 });
      },
    });
    assert.equal(rWh503.retrying, false);
    assert.equal(rWh503.ambiguous, true);
    assert.equal(app.db.prepare('SELECT status FROM post_targets WHERE id = ?').get('t_wh_503').status, 'failed');
    assert.match(tgMessages[1], /Status publish ambigu/);

    // Webhook timeout must fail closed
    const rWhTo = await processTarget(app.db, app.config, 't_wh_to', {
      env: tgEnv,
      nowMs: baseMs,
      maxAttempts: 3,
      fetchImpl: async (url, init) => {
        if (String(url).includes('api.telegram.org')) {
          tgMessages.push(JSON.parse(init.body).text);
          return Response.json({ ok: true, result: { message_id: tgMessages.length } });
        }
        const e = new Error('timeout');
        e.name = 'TimeoutError';
        throw e;
      },
    });
    assert.equal(rWhTo.retrying, false);
    assert.equal(rWhTo.ambiguous, true);

    // Webhook ECONNREFUSED and 429 stay retryable
    await assert.rejects(
      () =>
        publishWebhook({
          webhookUrl: hookUrl,
          payload: { idempotencyKey: 'k1' },
          fetchImpl: async () => {
            const e = new Error('connect ECONNREFUSED');
            e.code = 'ECONNREFUSED';
            throw e;
          },
        }),
      (err) => err.retryable === true && err.remoteCommitAmbiguous === false && err.publishStage === 'webhook_connect'
    );
    await assert.rejects(
      () =>
        publishWebhook({
          webhookUrl: hookUrl,
          payload: { idempotencyKey: 'k2' },
          fetchImpl: async () => new Response('too many', { status: 429 }),
        }),
      (err) => err.retryable === true && err.remoteCommitAmbiguous === false
    );
  } finally {
    await cleanup();
  }
});
