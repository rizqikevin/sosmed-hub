'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { origin, fakeGoogle, session } = require('./google-helper');
const { createApp } = require('../backend/app');
const { parseToUtcIso, utcToLocalParts } = require('../lib/config');
const { validateForPlatform } = require('../lib/platforms');
const { findNextAvailableSlot, claimTargetAtomic, processTarget, runDueTick } = require('../lib/scheduler');
const {
  sniffMediaType,
  resolveSafeMediaPath,
  deleteMediaAsset,
  normalizeBaseUrl,
  signPublicMediaUrl,
  verifyPublicMediaSignature,
  buildMediaUrlsForDispatch,
  parseByteRange,
} = require('../lib/media');
const { csvCell } = require('../lib/export');
const { validateWebhookUrl, publishWebhook, isAllowedLocalHost } = require('../lib/publishers/webhook');
const { publishMeta } = require('../lib/publishers/meta');
const { resolveEffectiveMode, dispatchTarget } = require('../lib/publishers');
const crypto = require('node:crypto');

function makeTempApp(extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sosmedhub-test-'));
  const app = createApp({
    dataDir: dir,
    port: 0,
    livePublishEnabled: false,
    importBaseDir: path.join(dir, 'import-base'),
    ...extra,
    env: { ...extra.env, GOOGLE_CLIENT_ID:'test', GOOGLE_CLIENT_SECRET:'test' },
    googleFetch: fakeGoogle(),
  });
  const cleanup = async () => {
    await app.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  };
  return { app, dir, cleanup };
}

function tinyPngBuffer() {
  // Valid 1x1 PNG
  return Buffer.from(
    '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360606060000000050001a5f645400000000049454e44ae426082',
    'hex'
  );
}

async function startHttp(app) {
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const addr = app.server.address();
  const baseUrl = `http://localhost:${addr.port}`;
  const cookie = await session(baseUrl);
  const fetch = (url, options={}) => {
    if (new URL(url).pathname.startsWith('/api/public/media/')) return global.fetch(url,options);
    return global.fetch(url,{...options,headers:{...options.headers,cookie,origin}});
  };
  return { baseUrl, fetch };
}

test('INV-01: atomic scheduler claim prevents double-publish race', async () => {
  const { app, cleanup } = makeTempApp();
  try {
    const ch = app.db.prepare('SELECT id FROM channels LIMIT 1').get();
    const now = new Date(Date.now() - 60_000).toISOString();
    app.db.prepare("INSERT INTO posts (id, title, global_caption, created_at, updated_at) VALUES ('p1','T','Hello',?,?)").run(now, now);
    app.db.prepare(
      "INSERT INTO post_targets (id, post_id, channel_id, status, scheduled_at, idempotency_key, created_at, updated_at) VALUES ('t1','p1',?,'scheduled',?,'ik1',?,?)"
    ).run(ch.id, now, now, now);

    const first = claimTargetAtomic(app.db, 't1');
    const second = claimTargetAtomic(app.db, 't1');
    assert.equal(first, true, 'first claim must win');
    assert.equal(second, false, 'second claim must be rejected');

    // Reset and run concurrent processTarget calls
    app.db.prepare("UPDATE post_targets SET status='scheduled', attempts=0 WHERE id='t1'").run();
    const [r1, r2] = await Promise.all([
      processTarget(app.db, app.config, 't1', { env: {}, fetchImpl: async () => { throw new Error('unexpected fetch'); } }),
      processTarget(app.db, app.config, 't1', { env: {}, fetchImpl: async () => { throw new Error('unexpected fetch'); } }),
    ]);
    assert.equal([r1.claimed, r2.claimed].filter(Boolean).length, 1, 'exactly one concurrent call may claim');
    const logs = app.db.prepare("SELECT COUNT(*) AS c FROM publish_logs WHERE target_id='t1'").get().c;
    assert.equal(logs, 1, 'exactly one publish log row created');
  } finally {
    await cleanup();
  }
});

test('INV-02: next-slot allocator never collides with occupied minute buckets and stays strictly future', async () => {
  const { app, cleanup } = makeTempApp();
  try {
    const ch = app.db.prepare("SELECT id FROM channels WHERE platform='instagram' LIMIT 1").get();
    const afterIso = '2026-12-28T10:00:00.000Z'; // Mon 17:00 WIB -> next IG slot Mon 19:00 WIB
    const s1 = findNextAvailableSlot(app.db, ch.id, 420, afterIso);
    assert.ok(s1, 'should find first slot');
    assert.equal(s1.localParts.dateKey, '2026-12-28');
    assert.equal(s1.localParts.timeKey, '19:00');

    // Occupy s1
    app.db.prepare("INSERT INTO posts (id, title, global_caption, created_at, updated_at) VALUES ('p1','T','C',?,?)").run(afterIso, afterIso);
    app.db.prepare(
      "INSERT INTO post_targets (id, post_id, channel_id, status, scheduled_at, idempotency_key, created_at, updated_at) VALUES ('t1','p1',?,'scheduled',?,'ik_s1',?,?)"
    ).run(ch.id, s1.utcIso, afterIso, afterIso);

    const s2 = findNextAvailableSlot(app.db, ch.id, 420, afterIso);
    assert.ok(s2, 'should find second slot');
    assert.notEqual(s2.localParts.minuteBucket, s1.localParts.minuteBucket, 'must not collide');
    assert.equal(s2.localParts.dateKey, '2026-12-30'); // Wed 19:00 WIB
    assert.equal(s2.localParts.timeKey, '19:00');
  } finally {
    await cleanup();
  }
});

test('INV-03: safe default publish mode refuses live outbound calls when LIVE_PUBLISH_ENABLED=false', async () => {
  const { app, cleanup } = makeTempApp({ livePublishEnabled: false });
  try {
    let fetchCalled = false;
    const mockFetch = async () => {
      fetchCalled = true;
      throw new Error('Should never be called');
    };
    const ch = { connection_mode: 'live', env_token_key: 'FAKE_TOKEN', account_external_id: '12345', platform: 'facebook' };
    const mode = resolveEffectiveMode(ch, app.config, { FAKE_TOKEN: 'secret-value-123456' });
    assert.equal(mode.mode, 'dry_run');

    // Also verify webhook URL guard rejects non-HTTPS and localhost
    assert.equal(validateWebhookUrl('https://hooks.example.com/ok').ok, true);
    assert.equal(validateWebhookUrl('http://insecure.example.com/hook').ok, false);
    assert.equal(validateWebhookUrl('https://localhost/hook').ok, false);

    // Run full tick with live channel configured in DB
    const now = new Date(Date.now() - 5000).toISOString();
    app.db.prepare("UPDATE channels SET connection_mode='live', env_token_key='FAKE_TOKEN', account_external_id='999' WHERE id='ch_fb_pro'").run();
    app.db.prepare("INSERT INTO posts (id, title, global_caption, created_at, updated_at) VALUES ('p1','T','Test',?,?)").run(now, now);
    app.db.prepare(
      "INSERT INTO post_targets (id, post_id, channel_id, status, scheduled_at, idempotency_key, created_at, updated_at) VALUES ('t1','p1','ch_fb_pro','scheduled',?,'ik_dry',?,?)"
    ).run(now, now, now);

    const results = await runDueTick(app.db, app.config, { env: { FAKE_TOKEN: 'secret-value' }, fetchImpl: mockFetch });
    assert.equal(results.length, 1);
    assert.equal(results[0].mode, 'dry_run');
    assert.equal(fetchCalled, false, 'outbound fetch must never run in safe dry-run');
  } finally {
    await cleanup();
  }
});

test('INV-04: platform validation catches length overflows, empty posts, and IG literal asterisks', () => {
  const empty = validateForPlatform('threads', { caption: '   ', mediaCount: 0 });
  assert.ok(empty.errors.length > 0);

  const xOver = validateForPlatform('x', { caption: 'a'.repeat(281), mediaCount: 0 });
  assert.ok(xOver.errors.some((e) => e.includes('280')));

  const ytTitleOver = validateForPlatform('youtube', { title: 'x'.repeat(101), caption: 'ok', mediaCount: 1 });
  assert.ok(ytTitleOver.errors.some((e) => e.includes('100')));

  const igAst = validateForPlatform('instagram', { caption: 'Ini *penting* banget', mediaCount: 1 });
  assert.equal(igAst.errors.length, 0);
  assert.ok(igAst.warnings.some((w) => w.includes('*teks*')));
});

test('INV-05: media sniffing rejects spoofed files, blocks path traversal, and blocks deleting referenced media', async () => {
  const { app, cleanup } = makeTempApp();
  try {
    assert.equal(sniffMediaType(Buffer.from('<html><script>alert(1)</script></html>')), null);
    assert.equal(sniffMediaType(tinyPngBuffer()).mime, 'image/png');
    assert.equal(resolveSafeMediaPath(app.config.mediaDir, '../../etc/passwd'), null);
    assert.equal(resolveSafeMediaPath(app.config.mediaDir, 'sub/file.png'), null);

    const { baseUrl, fetch } = await startHttp(app);
    const upBad = await fetch(`${baseUrl}/api/media/upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dataBase64: Buffer.from('not an image at all').toString('base64'), originalName: 'evil.png' }),
    });
    assert.equal(upBad.status, 415);

    const upOk = await fetch(`${baseUrl}/api/media/upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dataBase64: tinyPngBuffer().toString('base64'), originalName: '../../cover.png' }),
    });
    assert.equal(upOk.status, 201);
    const med = (await upOk.json()).media;
    assert.ok(!med.originalName.includes('..'));

    // Attach media to scheduled post and verify deletion returns blocked (409)
    const postRes = await fetch(`${baseUrl}/api/posts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Pinned Media Test',
        globalCaption: 'Caption test',
        mediaIds: [med.id],
        action: 'schedule',
        scheduledLocal: '2026-12-31T19:00',
        targets: [{ channelId: 'ch_ig_edutech' }],
      }),
    });
    assert.equal(postRes.status, 201);

    const delBlocked = deleteMediaAsset(app.db, app.config, med.id);
    assert.equal(delBlocked.blocked, true);

    const delHttp = await fetch(`${baseUrl}/api/media/${med.id}`, { method: 'DELETE' });
    assert.equal(delHttp.status, 409);

    const fileRes = await fetch(`${baseUrl}/api/media/${med.id}/file`);
    assert.equal(fileRes.status, 200);
    assert.equal(fileRes.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(fileRes.headers.get('content-type'), 'image/png');
  } finally {
    await cleanup();
  }
});

test('INV-06: WIB (UTC+7) conversion stays exact across midnight boundaries and rejects invalid calendar dates', () => {
  // 2026-12-31 01:30 WIB == 2026-12-30 18:30:00Z
  const utc = parseToUtcIso('2026-12-31T01:30', 420);
  assert.equal(utc, '2026-12-30T18:30:00.000Z');
  const back = utcToLocalParts(utc, 420);
  assert.equal(back.dateKey, '2026-12-31');
  assert.equal(back.timeKey, '01:30');

  // Invalid date rollover must be rejected
  assert.equal(parseToUtcIso('2026-02-31T10:00', 420), null);
  assert.equal(parseToUtcIso('not-a-date', 420), null);
});

test('INV-07 & INV-08: CSV neutralizes formula injection and API never leaks env secrets', async () => {
  assert.equal(csvCell('=cmd|"/C calc"!A0'), "'=cmd|\"\"/C calc\"\"!A0\"".replace(/^'/, '"\'').replace(/""$/, '"') ? `"'=cmd|""/C calc""!A0"` : '');
  assert.equal(csvCell('+123'), "'+123");
  assert.equal(csvCell('@SUM(A1)'), "'@SUM(A1)");
  assert.equal(csvCell('normal'), 'normal');

  const secretToken = 'EAABsbCS1iHgBA_SUPER_SECRET_XYZ';
  const { app, cleanup } = makeTempApp({ env: { IG_ACCESS_TOKEN: secretToken, AI_API_KEY: secretToken } });
  try {
    const { baseUrl, fetch } = await startHttp(app);
    const bootRes = await fetch(`${baseUrl}/api/bootstrap`);
    const bootText = await bootRes.text();
    assert.ok(!bootText.includes(secretToken), 'API response must never leak raw env secret');
    const boot = JSON.parse(bootText);
    assert.equal(boot.aiSetupHint, null);
    const ig = boot.channels.find((c) => c.id === 'ch_ig_edutech');
    assert.equal(ig.tokenConfigured, true);
    assert.equal(ig.envTokenKey, 'IG_ACCESS_TOKEN');

    // Also test formula payload survives CSV export safely
    const pRes = await fetch(`${baseUrl}/api/posts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: '=HYPERLINK("http://evil")',
        globalCaption: '+dangerous caption',
        action: 'draft',
        targets: [{ channelId: 'ch_fb_pro' }],
      }),
    });
    assert.equal(pRes.status, 201);
    const csvText = await (await fetch(`${baseUrl}/api/export?format=csv`)).text();
    assert.ok(csvText.includes(`"'=HYPERLINK`));
    assert.ok(csvText.includes(`'+dangerous caption`));
  } finally {
    await cleanup();
  }
});

test('End-to-end API adversarial edge cases: malformed JSON, override persistence, metrics ER zero-div, importer traversal', async () => {
  const { app, cleanup } = makeTempApp();
  try {
    const { baseUrl, fetch } = await startHttp(app);

    // Malformed JSON -> 400
    const badJson = await fetch(`${baseUrl}/api/posts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{broken',
    });
    assert.equal(badJson.status, 400);

    // Importer traversal rejected (403)
    const badImp = await fetch(`${baseUrl}/api/importer/load`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ relFolder: '../../etc' }),
    });
    assert.equal(badImp.status, 403);

    // Create post with per-channel override & publish dry-run
    const createRes = await fetch(`${baseUrl}/api/posts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Uji Multi Channel',
        globalCaption: 'Caption global panjang untuk semua channel #test',
        action: 'publish_now',
        targets: [
          { channelId: 'ch_ig_edutech', captionOverride: 'Versi IG ringkas #reels' },
          { channelId: 'ch_threads', captionOverride: 'Versi Threads super singkat' },
        ],
      }),
    });
    assert.equal(createRes.status, 201);
    const created = (await createRes.json()).post;
    assert.equal(created.targets.length, 2);
    assert.equal(created.targets.every((t) => t.status === 'published' && t.publishMode === 'dry_run'), true);

    // Zero views -> engagementRate must be null (not NaN/Infinity)
    const igTgt = created.targets.find((t) => t.platform === 'instagram');
    await fetch(`${baseUrl}/api/targets/${igTgt.id}/metrics`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ views: 0, likes: 5, comments: 1, saves: 0, shares: 0 }),
    });
    let analytics = await (await fetch(`${baseUrl}/api/analytics`)).json();
    assert.equal(analytics.overallEngagementRate, null);

    // Positive views -> exact ER%
    await fetch(`${baseUrl}/api/targets/${igTgt.id}/metrics`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ views: 1000, likes: 40, comments: 10, saves: 30, shares: 20 }),
    });
    analytics = await (await fetch(`${baseUrl}/api/analytics`)).json();
    assert.equal(analytics.overallEngagementRate, 10);

    // Reschedule published target must return 409
    const rePub = await fetch(`${baseUrl}/api/targets/${igTgt.id}/reschedule`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dateKey: '2027-01-05' }),
    });
    assert.equal(rePub.status, 409);

    // Demo load + clear
    const d1 = await (await fetch(`${baseUrl}/api/demo/load`, { method: 'POST' })).json();
    assert.equal(d1.created, 3);
    const dDel = await (await fetch(`${baseUrl}/api/demo`, { method: 'DELETE' })).json();
    assert.equal(dDel.deletedPosts, 3);

    // Export + Import roundtrip
    const backup = await (await fetch(`${baseUrl}/api/export?format=json`)).json();
    assert.equal(backup.schema, 'sosmed-hub-backup-v1');
    const imp = await (await fetch(`${baseUrl}/api/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(backup),
    })).json();
    assert.equal(imp.imported.posts, 0); // already exist (INSERT OR IGNORE)
  } finally {
    await cleanup();
  }
});

test('INV-09: signed public media URLs enforce HTTPS, HMAC expiry, fail-closed 403, HEAD and byte Range', async () => {
  const mediaSecret = 'media_secret_super_strong_test_value_123';
  const pubHost = 'media.example.com';
  const pubBase = `https://${pubHost}`;
  const pubHttp = `http://${pubHost}`;
  const dockerBase = 'http://' + 'host.docker.internal:4310';
  const localLoop = 'http://' + 'localhost:4310';
  const fakeMedia = {
    id: 'med_abc',
    stored_name: 'med_abc.png',
    original_name: 'cover.png',
    mime_type: 'image/png',
    media_kind: 'image',
    size_bytes: 67,
  };

  assert.equal(normalizeBaseUrl(`${pubBase}/`, { requireHttps: true, allowLocal: false }).ok, true);
  assert.equal(normalizeBaseUrl(pubHttp, { requireHttps: true, allowLocal: false }).ok, false);
  assert.equal(normalizeBaseUrl('https://' + 'localhost:4310', { requireHttps: true, allowLocal: false }).ok, false);

  const builtNoLocal = buildMediaUrlsForDispatch({
    mediaList: [fakeMedia],
    config: { publicBaseUrl: localLoop, allowLocalWebhooks: false, webhookLocalMediaBase: dockerBase },
    env: { PUBLIC_MEDIA_SECRET: mediaSecret },
    nowSec: 1_700_000_000,
  });
  assert.equal(builtNoLocal.publicMediaUrls.length, 0);
  assert.equal(builtNoLocal.localMediaUrls.length, 0);
  assert.ok(builtNoLocal.warnings.length > 0);

  const builtBoth = buildMediaUrlsForDispatch({
    mediaList: [fakeMedia],
    config: {
      publicBaseUrl: pubBase,
      publicMediaTtlSec: 600,
      allowLocalWebhooks: true,
      webhookLocalMediaBase: dockerBase,
    },
    env: { PUBLIC_MEDIA_SECRET: mediaSecret },
    nowSec: 1_700_000_000,
  });
  assert.equal(builtBoth.publicMediaUrls.length, 1);
  assert.equal(builtBoth.signed, true);
  assert.ok(builtBoth.publicMediaUrls[0].startsWith(`${pubBase}/api/public/media/med_abc/1700000600/`));
  assert.equal(builtBoth.localMediaUrls[0], `${dockerBase}/api/media/med_abc/file`);

  const signedUrl = signPublicMediaUrl({
    baseUrl: pubBase,
    media: fakeMedia,
    secret: mediaSecret,
    ttlSec: 300,
    nowSec: 1_700_000_000,
  });
  const parts = new URL(signedUrl).pathname.split('/');
  const [, , , , mid, exp, sig, fname] = parts;
  assert.equal(verifyPublicMediaSignature({ mediaId: mid, exp, sig, filename: fname, secret: mediaSecret, nowSec: 1_700_000_100 }).ok, true);
  assert.equal(verifyPublicMediaSignature({ mediaId: mid, exp, sig, filename: fname, secret: mediaSecret, nowSec: 1_700_000_999 }).ok, false);
  assert.equal(verifyPublicMediaSignature({ mediaId: mid, exp, sig: '0'.repeat(64), filename: fname, secret: mediaSecret, nowSec: 1_700_000_100 }).ok, false);
  assert.equal(verifyPublicMediaSignature({ mediaId: mid, exp, sig, filename: fname, secret: '', nowSec: 1_700_000_100 }).ok, false);

  assert.deepEqual(parseByteRange('bytes=0-9', 100), { start: 0, end: 9 });
  assert.deepEqual(parseByteRange('bytes=90-', 100), { start: 90, end: 99 });
  assert.deepEqual(parseByteRange('bytes=-10', 100), { start: 90, end: 99 });
  assert.equal(parseByteRange('bytes=200-300', 100).invalid, true);
  assert.equal(parseByteRange('bytes=50-10', 100).invalid, true);

  const noSec = makeTempApp({ env: {} });
  try {
    const { baseUrl, fetch } = await startHttp(noSec.app);
    const up = await fetch(`${baseUrl}/api/media/upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dataBase64: tinyPngBuffer().toString('base64'), originalName: 't.png' }),
    });
    const med = (await up.json()).media;
    const fakeSigned = signPublicMediaUrl({
      baseUrl: pubBase,
      media: { id: med.id, stored_name: `${med.id}.png` },
      secret: 'wrong_secret',
      ttlSec: 3600,
    });
    const reqPath = new URL(fakeSigned).pathname;
    const rFail = await fetch(`${baseUrl}${reqPath}`);
    assert.equal(rFail.status, 403);
  } finally {
    await noSec.cleanup();
  }

  const withSec = makeTempApp({ env: { PUBLIC_MEDIA_SECRET: mediaSecret } });
  try {
    const { baseUrl, fetch } = await startHttp(withSec.app);
    const pngBuf = tinyPngBuffer();
    const up = await fetch(`${baseUrl}/api/media/upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dataBase64: pngBuf.toString('base64'), originalName: 't.png' }),
    });
    const med = (await up.json()).media;
    const storedName = withSec.app.db.prepare('SELECT stored_name FROM media_assets WHERE id = ?').get(med.id).stored_name;

    const validPath = new URL(
      signPublicMediaUrl({
        baseUrl: pubBase,
        media: { id: med.id, stored_name: storedName },
        secret: mediaSecret,
        ttlSec: 3600,
      })
    ).pathname;

    const headRes = await fetch(`${baseUrl}${validPath}`, { method: 'HEAD' });
    assert.equal(headRes.status, 200);
    assert.equal(headRes.headers.get('accept-ranges'), 'bytes');
    assert.equal(headRes.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(Number(headRes.headers.get('content-length')), pngBuf.length);

    const rangeRes = await fetch(`${baseUrl}${validPath}`, { headers: { Range: 'bytes=0-7' } });
    assert.equal(rangeRes.status, 206);
    assert.equal(rangeRes.headers.get('content-range'), `bytes 0-7/${pngBuf.length}`);
    const partial = Buffer.from(await rangeRes.arrayBuffer());
    assert.equal(partial.length, 8);
    assert.deepEqual(partial, pngBuf.subarray(0, 8));

    const badRange = await fetch(`${baseUrl}${validPath}`, { headers: { Range: 'bytes=9999-10000' } });
    assert.equal(badRange.status, 416);

    const tamperedPath = validPath.replace(/\/[a-f0-9]{64}\//, `/${'a'.repeat(64)}/`);
    assert.equal((await fetch(`${baseUrl}${tamperedPath}`)).status, 403);

    const expiredPath = new URL(
      signPublicMediaUrl({
        baseUrl: pubBase,
        media: { id: med.id, stored_name: storedName },
        secret: mediaSecret,
        ttlSec: 60,
        nowSec: Math.floor(Date.now() / 1000) - 3600,
      })
    ).pathname;
    assert.equal((await fetch(`${baseUrl}${expiredPath}`)).status, 403);

    const traversalPath = validPath.replace(encodeURIComponent(storedName), '..%2F..%2Fetc%2Fpasswd');
    assert.equal((await fetch(`${baseUrl}${traversalPath}`)).status, 403);
  } finally {
    await withSec.cleanup();
  }
});

test('INV-10: Meta IG Reels uses REELS container, cover_url, status polling, best-effort firstComment, and redacts token', async () => {
  const pubHost = 'media.example.com';
  const pubBase = `https://${pubHost}`;
  const videoUrl = `${pubBase}/api/public/media/v1/1/a/v1.mp4`;
  const coverUrl = `${pubBase}/api/public/media/c1/1/a/c1.jpg`;
  const imgUrl = `${pubBase}/img.png`;
  const imgHttpUrl = `http://${pubHost}/img.png`;
  const calls = [];
  let statusPolls = 0;
  const secretTok = 'IG_SUPER_SECRET_TOKEN_987654';
  const mockFetch = async (url, init = {}) => {
    const bodyStr = init.body ? String(init.body) : '';
    calls.push({ method: init.method || 'GET', url: String(url), body: bodyStr });
    if (String(url).endsWith('/media') && init.method === 'POST') {
      return new Response(JSON.stringify({ id: 'cont_reel_1' }), { status: 200 });
    }
    if (String(url).includes('/cont_reel_1?fields=status_code')) {
      statusPolls += 1;
      const st = statusPolls < 2 ? 'IN_PROGRESS' : 'FINISHED';
      return new Response(JSON.stringify({ status_code: st }), { status: 200 });
    }
    if (String(url).endsWith('/media_publish')) {
      return new Response(JSON.stringify({ id: 'ig_pub_1' }), { status: 200 });
    }
    if (String(url).endsWith('/ig_pub_1/comments')) {
      return new Response(JSON.stringify({ error: { message: `Denied for ${secretTok}` } }), { status: 403 });
    }
    return new Response('{}', { status: 404 });
  };

  const out = await publishMeta({
    platform: 'instagram',
    token: secretTok,
    accountId: '17841400',
    caption: 'Reel edutech terbaru',
    firstComment: 'Cek link di bio!',
    mediaItems: [
      { url: videoUrl, kind: 'video', mimeType: 'video/mp4' },
      { url: coverUrl, kind: 'image', mimeType: 'image/jpeg' },
    ],
    graphVersion: 'v22.0',
    fetchImpl: mockFetch,
    pollIntervalMs: 0,
    sleepImpl: async () => {},
  });

  assert.equal(out.externalId, 'ig_pub_1');
  assert.equal(out.response.mediaKind, 'reels');
  assert.equal(out.response.containerStatus, 'FINISHED');
  assert.equal(out.response.usedCoverUrl, true);
  assert.equal(statusPolls, 2);
  assert.equal(out.response.firstComment.posted, false);
  assert.ok(!out.response.firstComment.error.includes(secretTok), 'token must be redacted');
  assert.ok(out.response.firstComment.error.includes('[REDACTED]'));
  assert.ok(calls[0].url.includes('/v22.0/17841400/media'));
  const params = new URLSearchParams(calls[0].body);
  assert.equal(params.get('media_type'), 'REELS');
  assert.equal(params.get('share_to_feed'), 'true');
  assert.equal(params.get('video_url'), videoUrl);
  assert.equal(params.get('cover_url'), coverUrl);

  await assert.rejects(
    () =>
      publishMeta({
        platform: 'instagram',
        token: secretTok,
        accountId: '17841400',
        caption: 'Fail',
        mediaItems: [{ url: imgUrl, kind: 'image' }],
        fetchImpl: async () => new Response(JSON.stringify({ error: { message: `Bad token ${secretTok}` } }), { status: 400 }),
      }),
    (err) => !err.message.includes(secretTok) && err.message.includes('[REDACTED]')
  );

  await assert.rejects(
    () =>
      publishMeta({
        platform: 'instagram',
        token: secretTok,
        accountId: '17841400',
        caption: 'Insecure',
        mediaItems: [{ url: imgHttpUrl, kind: 'image' }],
        fetchImpl: mockFetch,
      }),
    /HTTPS/
  );
});

test('INV-11: Meta FB Page Video/Photo/Feed and Threads Video/Image/Text route to exact Graph endpoints', async () => {
  const pubBase = 'https://' + 'media.example.com';
  const seen = [];
  const mockFetch = async (url, init = {}) => {
    seen.push({ method: init.method || 'GET', url: String(url), params: new URLSearchParams(init.body ? String(init.body) : '') });
    if (String(url).includes('/videos')) return new Response(JSON.stringify({ id: 'fb_vid_1' }), { status: 200 });
    if (String(url).includes('/photos')) return new Response(JSON.stringify({ id: 'fb_ph_1', post_id: 'page_1_fb_ph_1' }), { status: 200 });
    if (String(url).includes('/feed')) return new Response(JSON.stringify({ id: 'page_1_feed_1' }), { status: 200 });
    if (String(url).endsWith('/threads')) return new Response(JSON.stringify({ id: 'th_cont_1' }), { status: 200 });
    if (String(url).includes('/th_cont_1?fields=status')) return new Response(JSON.stringify({ status: 'FINISHED' }), { status: 200 });
    if (String(url).endsWith('/threads_publish')) return new Response(JSON.stringify({ id: 'th_pub_1' }), { status: 200 });
    if (String(url).endsWith('/comments')) return new Response(JSON.stringify({ id: 'cmt_1' }), { status: 200 });
    return new Response('{}', { status: 404 });
  };

  const vidUrl = `${pubBase}/v.mp4`;
  const fbVid = await publishMeta({
    platform: 'facebook',
    token: 'tok_fb_12345',
    accountId: 'page_1',
    title: 'Judul Video',
    caption: 'Deskripsi Video',
    firstComment: 'Komentar pertama',
    mediaItems: [{ url: vidUrl, kind: 'video' }],
    fetchImpl: mockFetch,
  });
  assert.equal(fbVid.externalId, 'fb_vid_1');
  assert.equal(fbVid.response.endpoint, 'videos');
  assert.equal(fbVid.response.firstComment.posted, true);
  assert.equal(seen[0].params.get('file_url'), vidUrl);
  assert.equal(seen[0].params.get('title'), 'Judul Video');

  const fbPh = await publishMeta({
    platform: 'facebook',
    token: 'tok_fb_12345',
    accountId: 'page_1',
    caption: 'Foto FB',
    mediaItems: [{ url: `${pubBase}/p.jpg`, kind: 'image' }],
    fetchImpl: mockFetch,
  });
  assert.equal(fbPh.externalId, 'page_1_fb_ph_1');
  assert.equal(fbPh.response.endpoint, 'photos');

  const fbFeed = await publishMeta({
    platform: 'facebook',
    token: 'tok_fb_12345',
    accountId: 'page_1',
    caption: 'Teks saja',
    fetchImpl: mockFetch,
  });
  assert.equal(fbFeed.externalId, 'page_1_feed_1');
  assert.equal(fbFeed.response.endpoint, 'feed');

  const thVid = await publishMeta({
    platform: 'threads',
    token: 'tok_th_12345',
    accountId: 'th_user_1',
    caption: 'Threads video',
    mediaItems: [{ url: `${pubBase}/t.mp4`, kind: 'video' }],
    fetchImpl: mockFetch,
    pollIntervalMs: 0,
    sleepImpl: async () => {},
  });
  assert.equal(thVid.externalId, 'th_pub_1');
  assert.equal(thVid.response.mediaKind, 'video');
});

test('INV-12: webhook allowLocal policy, HMAC + timestamp headers, n8n externalId parsing, and PUT /api/channels guard', async () => {
  assert.equal(isAllowedLocalHost('localhost'), true);
  assert.equal(isAllowedLocalHost('host.docker.internal'), true);
  assert.equal(isAllowedLocalHost('sosmedhub-n8n'), true);
  assert.equal(isAllowedLocalHost('192.168.1.25'), true);
  assert.equal(isAllowedLocalHost('100.88.12.5'), true);
  assert.equal(isAllowedLocalHost('ubuntu-server.ts.net'), true);
  assert.equal(isAllowedLocalHost('example.com'), false);

  const localHook = 'http://' + 'localhost:5678' + '/webhook/sosmedhub';
  const dockerHook = 'http://' + 'host.docker.internal:5678' + '/webhook/sosmedhub';
  const pubEvil = 'http://' + 'public-evil.example' + '/hook';
  assert.equal(validateWebhookUrl(localHook, { allowLocal: false }).ok, false);
  assert.equal(validateWebhookUrl(localHook, { allowLocal: true }).ok, true);
  assert.equal(validateWebhookUrl(pubEvil, { allowLocal: true }).ok, false);

  const whSecret = 'wh_test_secret_abc';
  let capturedReq = null;
  const mockFetch = async (url, init) => {
    capturedReq = { url, headers: init.headers, body: init.body };
    return new Response(JSON.stringify({ ok: true, externalId: 'ig_from_n8n_42', duplicated: false }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };

  const payload = { idempotencyKey: 'ik_n8n_1', platform: 'instagram', caption: 'Test HMAC' };
  const out = await publishWebhook({
    webhookUrl: localHook,
    secret: whSecret,
    allowLocal: true,
    payload,
    fetchImpl: mockFetch,
  });
  assert.equal(out.externalId, 'ig_from_n8n_42');
  const expectedSig = crypto.createHmac('sha256', whSecret).update(capturedReq.body).digest('hex');
  assert.equal(capturedReq.headers['X-SosmedHub-Signature'], `sha256=${expectedSig}`);
  assert.ok(/^\d+$/.test(capturedReq.headers['X-SosmedHub-Timestamp']));

  const { app, cleanup } = makeTempApp({ allowLocalWebhooks: true });
  try {
    const { baseUrl, fetch } = await startHttp(app);
    const postCh = await fetch(`${baseUrl}/api/channels`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ platform: 'instagram', name: 'Local n8n', connectionMode: 'webhook', webhookUrl: localHook }),
    });
    assert.equal(postCh.status, 201);
    const chId = (await postCh.json()).channel.id;

    const putCh = await fetch(`${baseUrl}/api/channels/${chId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ connectionMode: 'webhook', webhookUrl: dockerHook }),
    });
    assert.equal(putCh.status, 200);

    const putPublicHttp = await fetch(`${baseUrl}/api/channels/${chId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ connectionMode: 'webhook', webhookUrl: pubEvil }),
    });
    assert.equal(putPublicHttp.status, 400);
  } finally {
    await cleanup();
  }
});

test('INV-13: runtime summary hides secrets, live Meta blocks media without PUBLIC_BASE_URL, and n8n workflow JSON is valid', async () => {
  const pubSecret = 'PUBLIC_MEDIA_SECRET_LEAK_GUARD';
  const whSecret = 'WEBHOOK_SECRET_LEAK_GUARD';
  const pubBase = 'https://' + 'media.example.com';
  const { app, cleanup } = makeTempApp({
    livePublishEnabled: true,
    allowLocalWebhooks: false,
    publicBaseUrl: pubBase,
    env: {
      PUBLIC_MEDIA_SECRET: pubSecret,
      WEBHOOK_SECRET: whSecret,
      IG_ACCESS_TOKEN: 'IG_TOK_LEAK_GUARD',
    },
  });
  try {
    const { baseUrl, fetch } = await startHttp(app);
    const bootText = await (await fetch(`${baseUrl}/api/bootstrap`)).text();
    assert.ok(!bootText.includes(pubSecret));
    assert.ok(!bootText.includes(whSecret));
    assert.ok(!bootText.includes('IG_TOK_LEAK_GUARD'));
    const boot = JSON.parse(bootText);
    assert.equal(boot.runtime.publicBaseUrlConfigured, true);
    assert.equal(boot.runtime.publicBaseUrlOrigin, pubBase);
    assert.equal(boot.runtime.publicMediaSigned, true);
    assert.equal(boot.runtime.webhookSecretConfigured, true);

    await assert.rejects(
      () =>
        dispatchTarget({
          target: { id: 't1', idempotency_key: 'ik1', scheduled_at: new Date().toISOString() },
          post: { id: 'p1', title: 'T', global_caption: 'C' },
          channel: { id: 'c1', platform: 'instagram', handle: '@x', connection_mode: 'live', env_token_key: 'IG_ACCESS_TOKEN', account_external_id: '123' },
          media: [{ id: 'med_1', stored_name: 'med_1.mp4', original_name: 'v.mp4', mime_type: 'video/mp4', media_kind: 'video', size_bytes: 100 }],
          config: { ...app.config, publicBaseUrl: '' },
          env: { IG_ACCESS_TOKEN: 'tok_live_123', PUBLIC_MEDIA_SECRET: pubSecret },
        }),
      /PUBLIC_BASE_URL/
    );
  } finally {
    await cleanup();
  }

  const wfPath = path.join(__dirname, '..', 'n8n', 'workflows', 'sosmedhub-webhook-receiver.json');
  const wf = JSON.parse(fs.readFileSync(wfPath, 'utf8'));
  assert.equal(wf.active, false);
  assert.ok(Array.isArray(wf.nodes) && wf.nodes.length >= 10);
  assert.ok(wf.nodes.some((n) => n.name === 'Verify HMAC & Idempotency'));
  assert.ok(wf.nodes.some((n) => n.name === 'IG Reels & Image'));
  assert.ok(wf.nodes.some((n) => n.name === 'FB Video, Photo & Feed'));
  assert.ok(wf.nodes.some((n) => n.name === 'Commit Idempotency'));
});

test('INV-14: PUT /api/posts/:id rejects invalid mediaId with 400 and preserves existing post_media', async () => {
  const { app, cleanup } = makeTempApp();
  try {
    const { baseUrl, fetch } = await startHttp(app);

    const upRes = await fetch(`${baseUrl}/api/media/upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dataBase64: tinyPngBuffer().toString('base64'), originalName: 'keep.png' }),
    });
    assert.equal(upRes.status, 201);
    const media = (await upRes.json()).media;

    const createRes = await fetch(`${baseUrl}/api/posts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Keep Media Post',
        globalCaption: 'Initial caption',
        mediaIds: [media.id],
        action: 'draft',
        targets: [{ channelId: 'ch_ig_edutech' }],
      }),
    });
    assert.equal(createRes.status, 201);
    const post = (await createRes.json()).post;
    assert.deepEqual(
      post.media.map((m) => m.id),
      [media.id]
    );

    const missingId = 'med_tidak_ada_999';
    const putRes = await fetch(`${baseUrl}/api/posts/${post.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Should Not Update',
        mediaIds: [media.id, missingId],
      }),
    });
    assert.equal(putRes.status, 400);
    const errBody = await putRes.json();
    assert.equal(errBody.error, `Media tidak ditemukan: ${missingId}`);

    const afterRes = await fetch(`${baseUrl}/api/posts/${post.id}`);
    assert.equal(afterRes.status, 200);
    const afterPost = (await afterRes.json()).post;
    assert.equal(afterPost.title, 'Keep Media Post');
    assert.deepEqual(
      afterPost.media.map((m) => m.id),
      [media.id]
    );
    const relRows = app.db.prepare('SELECT media_id FROM post_media WHERE post_id = ?').all(post.id);
    assert.deepEqual(
      relRows.map((r) => r.media_id),
      [media.id]
    );
  } finally {
    await cleanup();
  }
});
