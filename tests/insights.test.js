'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createApp } = require('../backend/app');
const { origin, fakeGoogle, session } = require('./google-helper');
const { normalizeMetaMetrics, syncTargetMetrics, syncDueMetrics } = require('../lib/insights');

function makeTempApp(extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sosmedhub-insights-'));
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
  return { app, cleanup };
}

async function startHttp(app) {
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const addr = app.server.address();
  const baseUrl = `http://localhost:${addr.port}`;
  const cookie = await session(baseUrl);
  const fetch = (url, opts = {}) =>
    globalThis.fetch(url, {
      ...opts,
      headers: {
        Origin: origin,
        Cookie: cookie,
        ...(opts.headers || {}),
      },
    });
  return { baseUrl, fetch };
}

test('normalizeMetaMetrics handles instagram, threads, and facebook payloads', () => {
  const ig = normalizeMetaMetrics('instagram', {
    insightsJson: {
      data: [
        { name: 'reach', values: [{ value: 1200 }] },
        { name: 'impressions', values: [{ value: 1500 }] },
        { name: 'views', values: [{ value: 1600 }] },
        { name: 'saved', values: [{ value: 45 }] },
        { name: 'shares', values: [{ value: 12 }] },
      ],
    },
    objectJson: { like_count: 210, comments_count: 19 },
  });
  assert.deepEqual(ig, {
    views: 1600,
    likes: 210,
    comments: 19,
    saves: 45,
    shares: 12,
    reach: 1200,
    impressions: 1500,
  });

  const th = normalizeMetaMetrics('threads', {
    insightsJson: {
      data: [
        { name: 'views', values: [{ value: 900 }] },
        { name: 'likes', values: [{ value: 77 }] },
        { name: 'replies', values: [{ value: 8 }] },
        { name: 'reposts', values: [{ value: 5 }] },
        { name: 'quotes', values: [{ value: 2 }] },
      ],
    },
  });
  assert.deepEqual(th, {
    views: 900,
    likes: 77,
    comments: 8,
    saves: 0,
    shares: 7,
    reach: 900,
    impressions: 900,
  });
});

test('syncTargetMetrics skips dry_run targets and upserts live Meta metrics', async () => {
  const { app, cleanup } = makeTempApp({
    env: { FB_TOKEN: 'fb_secret_tok' },
  });
  try {
    const ch = app.db.prepare("SELECT id FROM channels WHERE platform = 'facebook' LIMIT 1").get();
    assert.ok(ch, 'facebook channel must exist');
    const now = new Date().toISOString();
    app.db.prepare(
      "INSERT INTO posts (id, title, global_caption, created_at, updated_at) VALUES ('p_ins','Post Live','Caption',?,?)"
    ).run(now, now);
    app.db.prepare(
      `INSERT INTO post_targets
       (id, post_id, channel_id, status, publish_mode, external_post_id, published_at, idempotency_key, created_at, updated_at)
       VALUES ('tgt_fb_dry','p_ins',?,'published','dry_run','154134204443715_0',?,'ik_fb_dry',?,?)`
    ).run(ch.id, now, now, now);
    app.db.prepare(
      `INSERT INTO post_targets
       (id, post_id, channel_id, status, publish_mode, external_post_id, published_at, idempotency_key, created_at, updated_at)
       VALUES ('tgt_fb_live','p_ins',?,'published','live','154134204443715_1',?,'ik_fb_live',?,?)`
    ).run(ch.id, now, now, now);
    app.db.prepare(
      "UPDATE channels SET env_token_key = 'FB_TOKEN', account_external_id = '154134204443715' WHERE id = ?"
    ).run(ch.id);

    const skippedDry = await syncTargetMetrics(app.db, app.config, 'tgt_fb_dry', {
      env: { FB_TOKEN: 'fb_secret_tok' },
      nowIso: '2027-01-01T00:00:00.000Z',
    });
    assert.equal(skippedDry.ok, false);
    assert.equal(skippedDry.skipped, true);

    const mockFetch = async (url) => {
      const u = String(url);
      if (u.includes('/insights')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            data: [
              { name: 'post_impressions', values: [{ value: 500 }] },
              { name: 'post_impressions_unique', values: [{ value: 380 }] },
              { name: 'post_media_view', values: [{ value: 120 }] },
            ],
          }),
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          shares: { count: 9 },
          reactions: { summary: { total_count: 64 } },
          comments: { summary: { total_count: 11 } },
        }),
      };
    };

    const single = await syncTargetMetrics(app.db, app.config, 'tgt_fb_live', {
      meta: { token: channel => channel.id === ch.id ? "vault_token" : null },
      env: {},
      fetchImpl: mockFetch,
      nowIso: '2027-01-01T00:00:00.000Z',
    });
    assert.equal(single.ok, true);
    assert.equal(single.metrics.likes, 64);
    assert.equal(single.metrics.comments, 11);
    assert.equal(single.metrics.shares, 9);

    const saved = app.db.prepare('SELECT * FROM post_metrics WHERE target_id = ?').get('tgt_fb_live');
    assert.equal(saved.likes, 64);
    assert.equal(saved.comments, 11);
    assert.equal(saved.shares, 9);

    assert.equal(saved.views, 120);
    for (const failure of [
      () => new Response('fb_secret_tok', { status: 403 }),
      () => Response.json({ data: [] }),
      () => { throw new Error('Bearer fb_secret_tok'); },
    ]) {
      const results = await syncDueMetrics(app.db, app.config, {
        env: { FB_TOKEN: 'fb_secret_tok' },
        fetchImpl: url => url.includes('/insights') ? failure() : mockFetch(url),
        nowIso: '2027-01-01T02:00:00.000Z',
      });
      assert.equal(results[0].ok, false);
      assert.doesNotMatch(JSON.stringify(results), /fb_secret_tok/);
      assert.deepEqual(app.db.prepare('SELECT * FROM post_metrics WHERE target_id = ?').get('tgt_fb_live'), saved);
    }

    const skippedCooldown = await syncDueMetrics(app.db, app.config, {
      env: { FB_TOKEN: 'fb_secret_tok' },
      fetchImpl: mockFetch,
      cooldownMinutes: 60,
      nowIso: '2027-01-01T00:10:00.000Z',
    });
    assert.equal(skippedCooldown.length, 0);
  } finally {
    await cleanup();
  }
});

test('POST /api/targets/:id/sync-metrics and /api/metrics/sync endpoints work', async () => {
  const { app, cleanup } = makeTempApp({ env: {} });
  try {
    const ch = app.db.prepare("SELECT id FROM channels WHERE platform = 'facebook' LIMIT 1").get();
    const now = new Date().toISOString();
    app.db.prepare(
      "INSERT INTO posts (id, title, global_caption, created_at, updated_at) VALUES ('p_ep','Post EP','Caption',?,?)"
    ).run(now, now);
    app.db.prepare(
      `INSERT INTO post_targets
       (id, post_id, channel_id, status, publish_mode, external_post_id, published_at, idempotency_key, created_at, updated_at)
       VALUES ('tgt_ep','p_ep',?,'published','live','154134204443715_9',?,'ik_ep',?,?)`
    ).run(ch.id, now, now, now);

    const { baseUrl, fetch } = await startHttp(app);
    const singleRes = await fetch(`${baseUrl}/api/targets/tgt_ep/sync-metrics`, { method: 'POST' });
    assert.ok([400, 403, 502].includes(singleRes.status), `unexpected status ${singleRes.status}`);

    const batchRes = await fetch(`${baseUrl}/api/metrics/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ limit: 5, cooldownMinutes: 1 }),
    });
    assert.equal(batchRes.status, 200);
    const json = await batchRes.json();
    assert.equal(typeof json.processed, 'number');
  } finally {
    await cleanup();
  }
});
