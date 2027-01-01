'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const { createApp } = require('../backend/app');
const { openDatabase } = require('../lib/db');
const { exportWorkspaceJson, importWorkspaceJson } = require('../lib/export');
const { dispatchTarget } = require('../lib/publishers');
const { origin, fakeGoogle, session } = require('./google-helper');

const mkUrl = (scheme, hostAndPath) => `${scheme}://${hostAndPath}`;

async function setup(t, extraEnv = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-tpl-'));
  const app = createApp({
    dataDir: dir,
    env: {
      GOOGLE_CLIENT_ID: 'test',
      GOOGLE_CLIENT_SECRET: 'test',
      ...extraEnv,
    },
    googleFetch: fakeGoogle(),
  });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  t.after(async () => {
    await app.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const base = mkUrl('http', `127.0.0.1:${app.server.address().port}`);
  const cookie = await session(base);
  const req = (urlPath, opts = {}) => {
    const method = opts.method || 'GET';
    const headers = { cookie, ...(opts.headers || {}) };
    if (method !== 'GET' && method !== 'HEAD') headers.origin = origin;
    if (opts.body !== undefined && !headers['content-type']) {
      headers['content-type'] = 'application/json';
    }
    return fetch(base + urlPath, {
      method,
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      redirect: opts.redirect || 'manual',
    });
  };
  return { base, dir, app, req };
}

test('Legacy channels table migrates default_first_comment column cleanly', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-mig-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const dbPath = path.join(dir, 'sosmed-hub.db');
  const raw = new DatabaseSync(dbPath);
  raw.exec(`
    CREATE TABLE channels (
      id TEXT PRIMARY KEY,
      platform TEXT NOT NULL,
      name TEXT NOT NULL,
      handle TEXT NOT NULL DEFAULT '',
      brand_group TEXT NOT NULL DEFAULT 'Utama',
      connection_mode TEXT NOT NULL DEFAULT 'dry_run',
      env_token_key TEXT NOT NULL DEFAULT '',
      account_external_id TEXT NOT NULL DEFAULT '',
      webhook_url TEXT NOT NULL DEFAULT '',
      daily_cap INTEGER NOT NULL DEFAULT 3,
      active INTEGER NOT NULL DEFAULT 1,
      sort_order INTEGER NOT NULL DEFAULT 0,
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    INSERT INTO channels (id, platform, name, created_at, updated_at)
    VALUES ('ch_legacy', 'instagram', 'IG Legacy', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
  `);
  raw.close();

  const db = openDatabase({ dataDir: dir, mediaDir: path.join(dir, 'media'), dbPath });
  try {
    const row = db.prepare('SELECT id, default_first_comment FROM channels WHERE id = ?').get('ch_legacy');
    assert.equal(row.id, 'ch_legacy');
    assert.equal(row.default_first_comment, '');
    const tables = new Set(
      db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name)
    );
    assert.ok(tables.has('content_templates'));
    assert.ok(tables.has('short_links'));
  } finally {
    db.close();
  }
});

test('Content templates CRUD, filters, distinct niches, validation, and usage counter', async (t) => {
  const { req } = await setup(t);

  // Validation errors
  let res = await req('/api/templates', { method: 'POST', body: { kind: 'invalid', name: 'X', content: 'Y' } });
  assert.equal(res.status, 400);
  res = await req('/api/templates', { method: 'POST', body: { kind: 'hook', name: 'X', content: '   ' } });
  assert.equal(res.status, 400);
  res = await req('/api/templates', { method: 'POST', body: { kind: 'hook', name: 'X', platform: 'myspace', content: 'Halo' } });
  assert.equal(res.status, 400);

  // Create two templates
  res = await req('/api/templates', {
    method: 'POST',
    body: {
      kind: 'hook',
      name: 'Hook Sensor',
      niche: 'Edukasi Teknologi',
      platform: 'instagram',
      content: 'Kenapa sensor ini sering salah baca?',
      tags: ['reels', 'edutech', 'reels'],
    },
  });
  assert.equal(res.status, 201);
  const hook = (await res.json()).template;
  assert.deepEqual(hook.tags, ['reels', 'edutech']);
  assert.equal(hook.usageCount, 0);

  res = await req('/api/templates', {
    method: 'POST',
    body: {
      kind: 'cta',
      name: 'CTA Jualan',
      niche: 'Promosi Unit',
      platform: 'all',
      content: 'Cek detail di komentar pertama.',
      tags: 'cta, jualan',
    },
  });
  assert.equal(res.status, 201);
  const cta = (await res.json()).template;
  assert.deepEqual(cta.tags, ['cta', 'jualan']);

  // Distinct niches & filters
  res = await req('/api/templates');
  assert.equal(res.status, 200);
  let data = await res.json();
  assert.equal(data.templates.length, 2);
  assert.deepEqual(data.niches, ['Edukasi Teknologi', 'Promosi Unit']);

  res = await req('/api/templates?kind=hook&niche=edukasi%20teknologi&platform=instagram&q=sensor');
  data = await res.json();
  assert.equal(data.templates.length, 1);
  assert.equal(data.templates[0].id, hook.id);

  // Platform 'all' matches specific platform filter
  res = await req('/api/templates?platform=tiktok');
  data = await res.json();
  assert.equal(data.templates.length, 1);
  assert.equal(data.templates[0].id, cta.id);

  // Increment usage count
  res = await req(`/api/templates/${hook.id}/use`, { method: 'POST' });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).template.usageCount, 1);

  // Update & delete
  res = await req(`/api/templates/${hook.id}`, {
    method: 'PUT',
    body: { name: 'Hook Sensor v2', niche: 'IoT Dasar' },
  });
  assert.equal(res.status, 200);
  const updated = (await res.json()).template;
  assert.equal(updated.name, 'Hook Sensor v2');
  assert.equal(updated.niche, 'IoT Dasar');
  assert.equal(updated.content, 'Kenapa sensor ini sering salah baca?');

  res = await req(`/api/templates/${cta.id}`, { method: 'DELETE' });
  assert.equal(res.status, 200);
  res = await req(`/api/templates/${cta.id}`, { method: 'DELETE' });
  assert.equal(res.status, 404);
});

test('Short links UTM builder, validation, duplicate slug, and public GET/HEAD redirect', async (t) => {
  const { base, req } = await setup(t, { PUBLIC_BASE_URL: origin });

  const jsUrl = 'javascript' + ':alert(1)';
  const ftpUrl = mkUrl('ftp', 'example.invalid/file');
  const credsUrl = mkUrl('https', 'demo_user:demo_pass@example.invalid');
  const validTarget = mkUrl('https', 'example.invalid/materi?ref=blog');
  const simpleTarget = mkUrl('https', 'example.invalid');

  // Security & validation checks
  for (const badBody of [
    { label: 'JS', targetUrl: jsUrl },
    { label: 'FTP', targetUrl: ftpUrl },
    { label: 'Creds', targetUrl: credsUrl },
    { label: 'Reserved', slug: 'api', targetUrl: simpleTarget },
    { label: 'BadSlug', slug: 'UPPER CASE!', targetUrl: simpleTarget },
  ]) {
    const bad = await req('/api/links', { method: 'POST', body: badBody });
    assert.equal(bad.status, 400, JSON.stringify(badBody));
  }

  // Create link preserving existing query param and using PUBLIC_BASE_URL
  let res = await req('/api/links', {
    method: 'POST',
    body: {
      label: 'Panduan ESP32 2027!',
      niche: 'Edukasi Teknologi',
      targetUrl: validTarget,
      utmSource: 'instagram',
      utmMedium: 'social',
      utmCampaign: 'esp32_series',
      utmContent: 'first_comment',
    },
  });
  assert.equal(res.status, 201);
  const link = (await res.json()).link;
  assert.equal(link.slug, 'panduan-esp32-2027');
  assert.equal(link.shortPath, '/r/panduan-esp32-2027');
  assert.equal(link.shortUrl, `${origin}/r/panduan-esp32-2027`);
  const finalParsed = new URL(link.finalUrl);
  assert.equal(finalParsed.searchParams.get('ref'), 'blog');
  assert.equal(finalParsed.searchParams.get('utm_source'), 'instagram');
  assert.equal(finalParsed.searchParams.get('utm_medium'), 'social');
  assert.equal(finalParsed.searchParams.get('utm_campaign'), 'esp32_series');
  assert.equal(finalParsed.searchParams.get('utm_content'), 'first_comment');

  // Duplicate slug -> 409
  res = await req('/api/links', {
    method: 'POST',
    body: { label: 'Duplikat', slug: 'panduan-esp32-2027', targetUrl: mkUrl('https', 'example.invalid/2') },
  });
  assert.equal(res.status, 409);

  // Public HEAD does not increment click_count
  const headRes = await fetch(base + link.shortPath, { method: 'HEAD', redirect: 'manual' });
  assert.equal(headRes.status, 302);
  assert.equal(headRes.headers.get('location'), link.finalUrl);
  assert.equal(headRes.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(headRes.headers.get('cache-control'), 'no-store');

  let listData = await (await req('/api/links')).json();
  assert.equal(listData.links[0].clickCount, 0);
  assert.equal(listData.links[0].lastClickedAt, null);

  // Public GET increments click_count and sets lastClickedAt
  const getRes = await fetch(base + link.shortPath, { method: 'GET', redirect: 'manual' });
  assert.equal(getRes.status, 302);
  assert.equal(getRes.headers.get('location'), link.finalUrl);

  listData = await (await req('/api/links')).json();
  assert.equal(listData.links[0].clickCount, 1);
  assert.ok(listData.links[0].lastClickedAt);
  assert.deepEqual(listData.niches, ['Edukasi Teknologi']);

  // Inactive link returns 404
  res = await req(`/api/links/${link.id}`, { method: 'PUT', body: { active: false } });
  assert.equal(res.status, 200);
  const inactiveRes = await fetch(base + link.shortPath, { method: 'GET', redirect: 'manual' });
  assert.equal(inactiveRes.status, 404);
});

test('Short link falls back to relative shortPath when PUBLIC_BASE_URL is non-HTTPS', async (t) => {
  const { req } = await setup(t, { PUBLIC_BASE_URL: mkUrl('http', 'localhost:3000') });
  const res = await req('/api/links', {
    method: 'POST',
    body: { label: 'Lokal', slug: 'lokal-test', targetUrl: mkUrl('https', 'example.invalid') },
  });
  assert.equal(res.status, 201);
  const { link } = await res.json();
  assert.equal(link.shortPath, '/r/lokal-test');
  assert.equal(link.shortUrl, '/r/lokal-test');
});

test('Channel defaultFirstComment inherits in hydratePost, respects overrides, and dispatches', async (t) => {
  const { req, app } = await setup(t);

  // Create channel with defaultFirstComment
  let res = await req('/api/channels', {
    method: 'POST',
    body: {
      platform: 'instagram',
      name: 'IG Utama Test',
      handle: '@igtest',
      defaultFirstComment: 'Default komentar channel: /r/panduan',
    },
  });
  assert.equal(res.status, 201);
  const channel = (await res.json()).channel;
  assert.equal(channel.defaultFirstComment, 'Default komentar channel: /r/panduan');

  // Create post with empty firstComment -> inherits channel default
  res = await req('/api/posts', {
    method: 'POST',
    body: {
      title: 'Post Waris Default',
      globalCaption: 'Caption singkat',
      firstComment: '',
      action: 'draft',
      targets: [{ channelId: channel.id }],
    },
  });
  assert.equal(res.status, 201);
  const postInherited = (await res.json()).post;
  const tInherited = postInherited.targets.find((item) => item.channelId === channel.id);
  assert.equal(tInherited.channelDefaultFirstComment, 'Default komentar channel: /r/panduan');
  assert.equal(tInherited.effectiveFirstComment, 'Default komentar channel: /r/panduan');

  // Post-level firstComment overrides channel default
  res = await req('/api/posts', {
    method: 'POST',
    body: {
      title: 'Post Override Global',
      globalCaption: 'Caption singkat',
      firstComment: 'Komentar khusus post',
      action: 'draft',
      targets: [{ channelId: channel.id }],
    },
  });
  assert.equal(res.status, 201);
  const postCustom = (await res.json()).post;
  assert.equal(postCustom.targets.find((item) => item.channelId === channel.id).effectiveFirstComment, 'Komentar khusus post');

  // Target-level override wins over both post and channel default
  const customTarget = postCustom.targets.find((item) => item.channelId === channel.id);
  res = await req(`/api/posts/${postCustom.id}`, {
    method: 'PUT',
    body: {
      targets: [{ id: customTarget.id, channelId: channel.id, firstCommentOverride: 'Override khusus target' }],
    },
  });
  assert.equal(res.status, 200);
  const postTargetOverride = (await res.json()).post;
  assert.equal(
    postTargetOverride.targets.find((item) => item.id === customTarget.id).effectiveFirstComment,
    'Override khusus target'
  );

  // Clear override to empty string -> falls back to post / channel default
  res = await req(`/api/posts/${postInherited.id}`, {
    method: 'PUT',
    body: {
      targets: [{ id: tInherited.id, channelId: channel.id, firstCommentOverride: 'Sementara' }],
    },
  });
  assert.equal(
    (await res.json()).post.targets.find((item) => item.id === tInherited.id).effectiveFirstComment,
    'Sementara'
  );
  res = await req(`/api/posts/${postInherited.id}`, {
    method: 'PUT',
    body: {
      targets: [{ id: tInherited.id, channelId: channel.id, firstCommentOverride: '' }],
    },
  });
  assert.equal(
    (await res.json()).post.targets.find((item) => item.id === tInherited.id).effectiveFirstComment,
    'Default komentar channel: /r/panduan'
  );

  // dispatchTarget dry_run forwards payloadHash & succeeds with effective defaultFirstComment
  const dispatched = await dispatchTarget({
    post: { title: 'T', global_caption: 'C', first_comment: '' },
    target: { id: 't1', first_comment_override: null, caption_override: null, title_override: null },
    channel: {
      id: channel.id,
      platform: 'instagram',
      connection_mode: 'dry_run',
      default_first_comment: 'Default komentar channel: /r/panduan',
    },
    media: [],
    config: app.config,
    env: {},
  });
  assert.equal(dispatched.ok, true);
  assert.equal(dispatched.mode, 'dry_run');
  assert.ok(dispatched.payloadHash);
});

test('Workspace export/import roundtrips templates, short links, and channel default_first_comment while rejecting unsafe entries', async (t) => {
  const src = await setup(t);
  const dstDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-imp-'));
  const dstDb = openDatabase({
    dataDir: dstDir,
    mediaDir: path.join(dstDir, 'media'),
    dbPath: path.join(dstDir, 'sosmed-hub.db'),
  });
  t.after(() => {
    dstDb.close();
    fs.rmSync(dstDir, { recursive: true, force: true });
  });

  const chRes = await src.req('/api/channels', {
    method: 'POST',
    body: { platform: 'instagram', name: 'IG Export', defaultFirstComment: 'Halo komentar default' },
  });
  const ch = (await chRes.json()).channel;
  await src.req('/api/templates', {
    method: 'POST',
    body: { kind: 'caption', name: 'Caption Export', niche: 'Tips', platform: 'instagram', content: 'Isi caption', tags: ['a'] },
  });
  await src.req('/api/links', {
    method: 'POST',
    body: { label: 'Link Export', slug: 'link-export', niche: 'Tips', targetUrl: mkUrl('https', 'example.invalid/e'), utmSource: 'ig' },
  });

  const exported = exportWorkspaceJson(src.app.db);
  assert.equal(exported.templates.length, 1);
  assert.equal(exported.shortLinks.length, 1);

  const unsafeUrl = 'javascript' + ':alert(1)';
  const safeUrl = mkUrl('https', 'example.invalid');

  // Inject malicious/invalid rows to verify importer rejects them
  exported.templates.push({ id: 'tpl_bad', kind: 'unknown', name: 'Bad', content: 'x' });
  exported.shortLinks.push(
    { id: 'lnk_bad_url', slug: 'bad-url', label: 'Bad', target_url: unsafeUrl, final_url: unsafeUrl },
    { id: 'lnk_bad_slug', slug: 'api', label: 'Reserved', target_url: safeUrl, final_url: safeUrl }
  );

  const counts = importWorkspaceJson(dstDb, exported);
  assert.equal(counts.templates, 1);
  assert.equal(counts.shortLinks, 1);
  const dstCh = dstDb.prepare('SELECT default_first_comment FROM channels WHERE id = ?').get(ch.id);
  assert.equal(dstCh.default_first_comment, 'Halo komentar default');
  assert.equal(dstDb.prepare('SELECT COUNT(*) AS c FROM content_templates').get().c, 1);
  assert.equal(dstDb.prepare('SELECT COUNT(*) AS c FROM short_links').get().c, 1);
});
