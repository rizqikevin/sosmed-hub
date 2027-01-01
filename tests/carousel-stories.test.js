'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { execFileSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');

const { origin, fakeGoogle, session } = require('./google-helper');
const { createApp } = require('../backend/app');
const { openDatabase } = require('../lib/db');
const { validateForPlatform, normalizePostFormat, isValidPostFormat } = require('../lib/platforms');
const { publishMeta } = require('../lib/publishers/meta');
const { dispatchTarget } = require('../lib/publishers');
const { signPublicMediaUrl, buildMediaUrlsForDispatch } = require('../lib/media');

const PUB_BASE = 'https://' + 'media.example.com';
const UPLOAD_MOCK_BASE = 'https://' + 'upload.example.com';

function makeTempApp(extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sosmedhub-carousel-'));
  const app = createApp({
    dataDir: dir,
    port: 0,
    livePublishEnabled: false,
    importBaseDir: path.join(dir, 'import-base'),
    ...extra,
    env: { ...extra.env, GOOGLE_CLIENT_ID: 'test', GOOGLE_CLIENT_SECRET: 'test' },
    googleFetch: fakeGoogle(),
  });
  const cleanup = async () => {
    await app.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  };
  return { app, dir, cleanup };
}

async function startHttp(app) {
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const addr = app.server.address();
  const baseUrl = `http://localhost:${addr.port}`;
  const cookie = await session(baseUrl);
  const fetch = (url, options = {}) => {
    if (new URL(url).pathname.startsWith('/api/public/media/')) return global.fetch(url, options);
    return global.fetch(url, { ...options, headers: { ...options.headers, cookie, origin } });
  };
  return { baseUrl, fetch };
}

function tinyPngBuffer(seed = 0) {
  const crcTable = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    crcTable[i] = c >>> 0;
  }
  const crc32 = (buf) => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const t = Buffer.from(type, 'ascii');
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const body = Buffer.concat([t, data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body), 0);
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(1, 0);
  ihdr.writeUInt32BE(1, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const row = Buffer.from([0, seed & 0xff, (seed * 37) & 0xff, (seed * 73) & 0xff]);
  const idat = zlib.deflateSync(row);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', idat),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function hasFfmpeg() {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

test('validateForPlatform enforces Carousel and Stories rules across IG, FB, and Threads', () => {
  assert.equal(normalizePostFormat('CAROUSEL'), 'carousel');
  assert.equal(normalizePostFormat('unknown'), 'auto');
  assert.equal(isValidPostFormat('stories'), true);
  assert.equal(isValidPostFormat(''), true);
  assert.equal(isValidPostFormat('reels_invalid'), false);

  assert.ok(validateForPlatform('instagram', { postFormat: 'carousel', mediaCount: 1 }).errors.length > 0);
  assert.equal(validateForPlatform('instagram', { postFormat: 'carousel', mediaCount: 2 }).errors.length, 0);
  assert.ok(validateForPlatform('instagram', { postFormat: 'carousel', mediaCount: 11 }).errors.length > 0);

  assert.ok(validateForPlatform('threads', { postFormat: 'carousel', mediaCount: 1 }).errors.length > 0);
  assert.equal(validateForPlatform('threads', { postFormat: 'carousel', mediaCount: 20 }).errors.length, 0);
  assert.ok(validateForPlatform('threads', { postFormat: 'carousel', mediaCount: 21 }).errors.length > 0);

  assert.ok(validateForPlatform('facebook', { postFormat: 'carousel', mediaCount: 3 }).errors.length > 0);
  assert.ok(validateForPlatform('threads', { postFormat: 'stories', mediaCount: 1 }).errors.length > 0);

  assert.ok(validateForPlatform('instagram', { postFormat: 'stories', mediaCount: 0 }).errors.length > 0);
  assert.ok(validateForPlatform('instagram', { postFormat: 'stories', mediaCount: 2 }).errors.length > 0);
  const igStory = validateForPlatform('instagram', { postFormat: 'stories', mediaCount: 1, firstComment: 'halo' });
  assert.equal(igStory.errors.length, 0);
  assert.ok(igStory.warnings.some((w) => w.includes('komentar pertama')));
  assert.equal(validateForPlatform('facebook', { postFormat: 'stories', mediaCount: 1 }).errors.length, 0);
});

test('publishMeta publishes IG Carousel, IG Stories, IG Reels auto-cover, Threads Carousel, and FB Stories', async () => {
  const calls = [];
  let seq = 0;

  const mockFetch = async (url, init = {}) => {
    const u = String(url);
    const params = init.body instanceof URLSearchParams ? init.body : new URLSearchParams(init.body ? String(init.body) : '');
    calls.push({ method: init.method || 'GET', url: u, params, headers: init.headers || {} });

    if (u.includes('graph.facebook.com') && u.endsWith('/media')) {
      seq += 1;
      return new Response(JSON.stringify({ id: `ig_c_${seq}` }), { status: 200 });
    }
    if (u.includes('graph.facebook.com') && u.includes('fields=status_code')) {
      return new Response(JSON.stringify({ status_code: 'FINISHED' }), { status: 200 });
    }
    if (u.includes('graph.facebook.com') && u.endsWith('/media_publish')) {
      return new Response(JSON.stringify({ id: 'ig_pub_carousel' }), { status: 200 });
    }
    if (u.includes('/comments')) {
      return new Response(JSON.stringify({ id: 'cmt_ok' }), { status: 200 });
    }
    if (u.endsWith('/photos')) {
      return new Response(JSON.stringify({ id: 'fb_photo_1' }), { status: 200 });
    }
    if (u.endsWith('/photo_stories')) {
      return new Response(JSON.stringify({ post_id: 'fb_story_photo_1' }), { status: 200 });
    }
    if (u.endsWith('/video_stories') && params.get('upload_phase') === 'start') {
      return new Response(JSON.stringify({ video_id: 'fb_vid_story_1', upload_url: `${UPLOAD_MOCK_BASE}/video-upload/v27.0/fb_vid_story_1` }), { status: 200 });
    }
    if (u.startsWith(`${UPLOAD_MOCK_BASE}/`)) {
      return new Response(JSON.stringify({ success: true }), { status: 200 });
    }
    if (u.endsWith('/video_stories') && params.get('upload_phase') === 'finish') {
      return new Response(JSON.stringify({ post_id: 'fb_story_vid_pub_1' }), { status: 200 });
    }
    if (u.includes('graph.threads.net') && u.endsWith('/threads')) {
      seq += 1;
      return new Response(JSON.stringify({ id: `th_c_${seq}` }), { status: 200 });
    }
    if (u.includes('graph.threads.net') && u.includes('fields=status')) {
      return new Response(JSON.stringify({ status: 'FINISHED' }), { status: 200 });
    }
    if (u.includes('graph.threads.net') && u.endsWith('/threads_publish')) {
      return new Response(JSON.stringify({ id: 'th_pub_carousel' }), { status: 200 });
    }
    return new Response('{}', { status: 404 });
  };

  calls.length = 0;
  const igCar = await publishMeta({
    platform: 'instagram',
    token: 'tok_ig_12345',
    accountId: '17841400',
    caption: 'Carousel IG',
    firstComment: 'Slide favorit?',
    postFormat: 'carousel',
    mediaItems: [
      { url: `${PUB_BASE}/1.jpg`, kind: 'image' },
      { url: `${PUB_BASE}/2.mp4`, kind: 'video' },
    ],
    fetchImpl: mockFetch,
    pollIntervalMs: 0,
    sleepImpl: async () => {},
  });
  assert.equal(igCar.externalId, 'ig_pub_carousel');
  assert.equal(igCar.response.mediaKind, 'carousel');
  assert.equal(igCar.response.itemCount, 2);
  assert.equal(igCar.response.firstComment.posted, true);
  assert.equal(calls[0].params.get('is_carousel_item'), 'true');
  assert.equal(calls[1].params.get('media_type'), 'VIDEO');
  assert.equal(calls[3].params.get('media_type'), 'CAROUSEL');
  assert.equal(calls[3].params.get('children'), igCar.response.childContainerIds.join(','));

  calls.length = 0;
  const igStory = await publishMeta({
    platform: 'instagram',
    token: 'tok_ig_12345',
    accountId: '17841400',
    postFormat: 'stories',
    mediaItems: [{ url: `${PUB_BASE}/s.jpg`, kind: 'image' }],
    fetchImpl: mockFetch,
  });
  assert.equal(igStory.response.mediaKind, 'stories');
  assert.equal(igStory.response.firstComment.skipped, true);
  assert.equal(calls[0].params.get('media_type'), 'STORIES');

  calls.length = 0;
  const igAutoCover = await publishMeta({
    platform: 'instagram',
    token: 'tok_ig_12345',
    accountId: '17841400',
    caption: 'Auto cover reel',
    postFormat: 'auto',
    mediaItems: [{ url: `${PUB_BASE}/reel.mp4`, kind: 'video', thumbnailUrl: `${PUB_BASE}/reel.thumb.jpg` }],
    fetchImpl: mockFetch,
    pollIntervalMs: 0,
    sleepImpl: async () => {},
  });
  assert.equal(igAutoCover.response.usedCoverUrl, true);
  assert.equal(igAutoCover.response.usedAutoThumbnail, true);
  assert.equal(calls[0].params.get('cover_url'), `${PUB_BASE}/reel.thumb.jpg`);

  calls.length = 0;
  const fbPhotoStory = await publishMeta({
    platform: 'facebook',
    token: 'tok_fb_12345',
    accountId: 'page_1',
    postFormat: 'stories',
    mediaItems: [{ url: `${PUB_BASE}/fb.jpg`, kind: 'image' }],
    fetchImpl: mockFetch,
  });
  assert.equal(fbPhotoStory.externalId, 'fb_story_photo_1');
  assert.equal(fbPhotoStory.response.endpoint, 'photo_stories');
  assert.equal(calls[0].params.get('published'), 'false');

  calls.length = 0;
  const fbVideoStory = await publishMeta({
    platform: 'facebook',
    token: 'tok_fb_12345',
    accountId: 'page_1',
    postFormat: 'stories',
    mediaItems: [{ url: `${PUB_BASE}/fb.mp4`, kind: 'video' }],
    fetchImpl: mockFetch,
  });
  assert.equal(fbVideoStory.externalId, 'fb_story_vid_pub_1');
  assert.equal(fbVideoStory.response.endpoint, 'video_stories');
  assert.equal(calls[1].headers.Authorization, 'OAuth tok_fb_12345');
  assert.equal(calls[1].headers.file_url, `${PUB_BASE}/fb.mp4`);
  assert.equal(calls[2].params.get('upload_phase'), 'finish');

  calls.length = 0;
  const thCar = await publishMeta({
    platform: 'threads',
    token: 'tok_th_12345',
    accountId: 'th_1',
    caption: 'Threads multi slide',
    postFormat: 'carousel',
    mediaItems: [
      { url: `${PUB_BASE}/t1.jpg`, kind: 'image' },
      { url: `${PUB_BASE}/t2.mp4`, kind: 'video' },
    ],
    fetchImpl: mockFetch,
    pollIntervalMs: 0,
    sleepImpl: async () => {},
  });
  assert.equal(thCar.externalId, 'th_pub_carousel');
  assert.equal(thCar.response.mediaKind, 'carousel');
  assert.equal(thCar.response.itemCount, 2);
  assert.equal(calls[3].params.get('media_type'), 'CAROUSEL');
  assert.equal(calls[3].params.get('text'), 'Threads multi slide');

  await assert.rejects(
    () => publishMeta({ platform: 'facebook', token: 'tok', accountId: 'p', postFormat: 'carousel', mediaItems: [{ url: `${PUB_BASE}/1.jpg`, kind: 'image' }, { url: `${PUB_BASE}/2.jpg`, kind: 'image' }], fetchImpl: mockFetch }),
    /Carousel/
  );
  await assert.rejects(
    () => publishMeta({ platform: 'threads', token: 'tok', accountId: 't', postFormat: 'stories', mediaItems: [{ url: `${PUB_BASE}/1.jpg`, kind: 'image' }], fetchImpl: mockFetch }),
    /Stories/
  );
});

test('dispatchTarget rejects invalid Carousel/Stories media counts in live mode', async () => {
  const baseConfig = {
    livePublishEnabled: true,
    publicBaseUrl: PUB_BASE,
    publicMediaTtlSec: 600,
    metaGraphVersion: 'v27.0',
  };
  const env = { IG_ACCESS_TOKEN: 'tok_live', PUBLIC_MEDIA_SECRET: 'media_secret_test_123' };
  const makeMedia = (n) =>
    Array.from({ length: n }, (_, i) => ({
      id: `m_${i}`,
      stored_name: `m_${i}.png`,
      original_name: `m_${i}.png`,
      mime_type: 'image/png',
      media_kind: 'image',
      size_bytes: 100,
    }));

  await assert.rejects(
    () =>
      dispatchTarget({
        target: { id: 't1', idempotency_key: 'ik1', post_format: 'stories' },
        post: { id: 'p1', title: 'S', global_caption: '' },
        channel: { id: 'c1', platform: 'instagram', connection_mode: 'live', env_token_key: 'IG_ACCESS_TOKEN', account_external_id: '123' },
        media: makeMedia(2),
        config: baseConfig,
        env,
      }),
    /Stories/
  );

  await assert.rejects(
    () =>
      dispatchTarget({
        target: { id: 't2', idempotency_key: 'ik2', post_format: 'carousel' },
        post: { id: 'p2', title: 'C', global_caption: '' },
        channel: { id: 'c1', platform: 'instagram', connection_mode: 'live', env_token_key: 'IG_ACCESS_TOKEN', account_external_id: '123' },
        media: makeMedia(11),
        config: baseConfig,
        env,
      }),
    /10/
  );
});

test('Legacy DB migrates post_format and thumbnail_name columns cleanly', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sosmedhub-mig-'));
  const dbPath = path.join(dir, 'legacy.sqlite');
  try {
    const legacy = new DatabaseSync(dbPath);
    legacy.exec(`
      CREATE TABLE channels (
        id TEXT PRIMARY KEY, platform TEXT NOT NULL, name TEXT NOT NULL,
        handle TEXT NOT NULL DEFAULT '', brand_group TEXT NOT NULL DEFAULT 'Utama',
        connection_mode TEXT NOT NULL DEFAULT 'dry_run', env_token_key TEXT NOT NULL DEFAULT '',
        account_external_id TEXT NOT NULL DEFAULT '', webhook_url TEXT NOT NULL DEFAULT '',
        daily_cap INTEGER NOT NULL DEFAULT 3, active INTEGER NOT NULL DEFAULT 1,
        sort_order INTEGER NOT NULL DEFAULT 0, notes TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE posts (
        id TEXT PRIMARY KEY, title TEXT NOT NULL DEFAULT '', global_caption TEXT NOT NULL DEFAULT '',
        first_comment TEXT NOT NULL DEFAULT '', pillar TEXT NOT NULL DEFAULT 'Umum',
        tags_json TEXT NOT NULL DEFAULT '[]', source_type TEXT NOT NULL DEFAULT 'manual',
        source_ref TEXT NOT NULL DEFAULT '', is_demo INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE post_targets (
        id TEXT PRIMARY KEY, post_id TEXT NOT NULL, channel_id TEXT NOT NULL,
        caption_override TEXT, title_override TEXT, first_comment_override TEXT,
        status TEXT NOT NULL DEFAULT 'draft', scheduled_at TEXT, published_at TEXT,
        attempts INTEGER NOT NULL DEFAULT 0, last_error TEXT NOT NULL DEFAULT '',
        external_post_id TEXT NOT NULL DEFAULT '', idempotency_key TEXT NOT NULL UNIQUE,
        publish_mode TEXT NOT NULL DEFAULT 'dry_run', created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE media_assets (
        id TEXT PRIMARY KEY, original_name TEXT NOT NULL, stored_name TEXT NOT NULL UNIQUE,
        mime_type TEXT NOT NULL, media_kind TEXT NOT NULL, size_bytes INTEGER NOT NULL,
        sha256 TEXT NOT NULL, width INTEGER, height INTEGER, duration_sec REAL,
        alt_text TEXT NOT NULL DEFAULT '', tags_json TEXT NOT NULL DEFAULT '[]', created_at TEXT NOT NULL
      );
    `);
    legacy.close();

    const migrated = openDatabase({
      dataDir: dir,
      mediaDir: path.join(dir, 'media'),
      dbPath,
    });
    const targetCols = new Set(migrated.prepare('PRAGMA table_info(post_targets)').all().map((c) => c.name));
    const mediaCols = new Set(migrated.prepare('PRAGMA table_info(media_assets)').all().map((c) => c.name));
    assert.ok(targetCols.has('post_format'));
    assert.ok(mediaCols.has('thumbnail_name'));
    migrated.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('HTTP API persists postFormat across create, update, duplicate, CSV export, and rejects invalid formats', async () => {
  const { app, cleanup } = makeTempApp();
  try {
    const { baseUrl, fetch } = await startHttp(app);

    const up1 = await (await fetch(`${baseUrl}/api/media/upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dataBase64: tinyPngBuffer(1).toString('base64'), originalName: 'slide1.png' }),
    })).json();
    const up2 = await (await fetch(`${baseUrl}/api/media/upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dataBase64: tinyPngBuffer(2).toString('base64'), originalName: 'slide2.png' }),
    })).json();

    const badRes = await fetch(`${baseUrl}/api/posts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Bad format',
        postFormat: 'invalid_fmt',
        targets: [{ channelId: 'ch_ig_edutech' }],
      }),
    });
    assert.equal(badRes.status, 400);

    const createRes = await fetch(`${baseUrl}/api/posts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Carousel Test',
        globalCaption: 'Swipe slide 1 dan 2',
        postFormat: 'carousel',
        mediaIds: [up1.media.id, up2.media.id],
        action: 'draft',
        targets: [{ channelId: 'ch_ig_edutech' }, { channelId: 'ch_threads' }],
      }),
    });
    assert.equal(createRes.status, 201);
    const created = (await createRes.json()).post;
    assert.ok(created.targets.every((t) => t.postFormat === 'carousel'));

    const dupRes = await fetch(`${baseUrl}/api/posts/${created.id}/duplicate`, { method: 'POST' });
    assert.equal(dupRes.status, 201);
    const dup = (await dupRes.json()).post;
    assert.ok(dup.targets.every((t) => t.postFormat === 'carousel'));

    const updRes = await fetch(`${baseUrl}/api/posts/${dup.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        postFormat: 'stories',
        mediaIds: [up1.media.id],
        targets: [{ id: dup.targets.find((t) => t.platform === 'instagram').id, channelId: 'ch_ig_edutech' }],
      }),
    });
    assert.equal(updRes.status, 200);
    const updated = (await updRes.json()).post;
    assert.equal(updated.targets[0].postFormat, 'stories');

    const csv = await (await fetch(`${baseUrl}/api/export?format=csv`)).text();
    assert.ok(csv.includes('post_format'));
    assert.ok(csv.includes('carousel'));
    assert.ok(csv.includes('stories'));
  } finally {
    await cleanup();
  }
});

test('ffmpeg extracts video thumbnail, serves /api/media/:id/thumbnail and signed public URL', { skip: !hasFfmpeg() }, async () => {
  const mediaSecret = 'thumb_secret_1234567890';
  const { app, dir, cleanup } = makeTempApp({ env: { PUBLIC_MEDIA_SECRET: mediaSecret } });
  try {
    const tmpMp4 = path.join(dir, 'sample.mp4');
    execFileSync('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'color=c=blue:s=320x240:d=1', '-pix_fmt', 'yuv420p', tmpMp4], {
      stdio: 'ignore',
    });
    const mp4Buf = fs.readFileSync(tmpMp4);

    const { baseUrl, fetch } = await startHttp(app);
    const upRes = await fetch(`${baseUrl}/api/media/upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'video/mp4', 'X-Filename': 'sample.mp4' },
      body: mp4Buf,
    });
    assert.equal(upRes.status, 201);
    const med = (await upRes.json()).media;
    assert.equal(med.mediaKind, 'video');
    assert.equal(med.thumbnailUrl, `/api/media/${med.id}/thumbnail`);

    const thumbRes = await fetch(`${baseUrl}${med.thumbnailUrl}`);
    assert.equal(thumbRes.status, 200);
    assert.equal(thumbRes.headers.get('content-type'), 'image/jpeg');
    const thumbBytes = Buffer.from(await thumbRes.arrayBuffer());
    assert.equal(thumbBytes[0], 0xff);
    assert.equal(thumbBytes[1], 0xd8);

    const row = app.db.prepare('SELECT * FROM media_assets WHERE id = ?').get(med.id);
    const bundle = buildMediaUrlsForDispatch({
      mediaList: [row],
      config: { publicBaseUrl: PUB_BASE, publicMediaTtlSec: 300 },
      env: { PUBLIC_MEDIA_SECRET: mediaSecret },
    });
    assert.ok(bundle.publicMediaItems[0].thumbnailUrl);
    const signedPath = new URL(
      signPublicMediaUrl({ baseUrl: PUB_BASE, media: { id: row.id, stored_name: row.thumbnail_name }, secret: mediaSecret, ttlSec: 300 })
    ).pathname;
    const pubThumb = await fetch(`${baseUrl}${signedPath}`);
    assert.equal(pubThumb.status, 200);
    assert.equal(pubThumb.headers.get('content-type'), 'image/jpeg');
  } finally {
    await cleanup();
  }
});
