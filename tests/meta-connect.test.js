const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createApp } = require('../backend/app');
const { session, fakeGoogle, origin } = require('./google-helper');
const { runDueTick } = require('../lib/scheduler');
test('Meta OAuth binds accounts to session and dispatches scheduled Page content once', async (t) => {
  const dataDir = fs.mkdtempSync(require('node:os').tmpdir() + '/hub-meta-');
  const env = {
    GOOGLE_CLIENT_ID: 'test',
    GOOGLE_CLIENT_SECRET: 'test',
    META_VAULT_KEY: require('node:crypto').randomBytes(32).toString('base64'),
  };
  const metaFetch = async (url) => {
    if (url.includes('/me/accounts'))
      return Response.json({
        data: [
          {
            id: '42',
            name: 'Demo',
            access_token: 'private-token',
            tasks: ['CREATE_CONTENT', 'MANAGE', 'MODERATE'],
            instagram_business_account: { id: '43', username: 'demo' },
          },
          {
            id: '45',
            name: 'Read-only Page',
            access_token: 'read-only-token',
            instagram_business_account: { id: '46', username: 'readonly' },
          },
        ],
      });
    if (url.includes('/me?'))
      return Response.json({ id: '44', username: 'demo' });
    return Response.json({ access_token: 'example-token' });
  };
  const app = createApp({
    dataDir,
    env,
    livePublishEnabled: true,
    googleFetch: fakeGoogle(),
    metaFetch,
  });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  t.after(async () => {
    await app.stop();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  const base = 'http://127.0.0.1:' + app.server.address().port;
  const cookie = await session(base);
  const api = (path, data) =>
    fetch(base + path, {
      redirect: 'manual',
      headers: { cookie, origin, 'Content-Type': 'application/json' },
      method: data ? 'POST' : 'GET',
      body: JSON.stringify(data),
    });
  assert.equal((await fetch(base + '/api/meta/accounts')).status, 401);
  let channel;
  for (const provider of ['facebook', 'threads']) {
    assert.equal(
      (
        await api('/api/meta/app', {
          provider,
          id: '123456',
          secret: 'a'.repeat(32),
        })
      ).status,
      200
    );
    const start = await api('/auth/meta/' + provider + '/start');
    const startUrl = new URL(start.headers.get('location'));
    const scopes = (startUrl.searchParams.get('scope') || '').split(',');
    if (provider === 'threads') {
      assert.ok(scopes.includes('threads_manage_insights'));
    } else {
      assert.ok(scopes.includes('read_insights'));
      assert.ok(scopes.includes('instagram_manage_insights'));
    }
    const state = startUrl.searchParams.get('state');
    const cb = '/auth/meta/' + provider + '/callback?code=test&state=' + state;
    assert.equal((await api(cb)).headers.get('location'), '/?meta=choose');
    assert.equal((await api(cb)).headers.get('location'), '/?meta=expired');
    const { accounts } = await (await api('/api/meta/accounts')).json();
    assert.equal(accounts.length, provider === 'threads' ? 1 : 2);
    for (const a of accounts) {
      assert.equal(a.token, undefined);
      const result = await (await api('/api/meta/connect', a)).json();
      assert.ok(result.channelId);
      if (a.platform === 'facebook') channel = result.channelId;
    }
  }
  const boot = await (await api('/api/bootstrap')).text();
  assert.ok(!boot.includes('private-token'));
  assert.equal(
    JSON.parse(boot).channels.filter((c) => c.effectiveMode === 'live').length,
    3
  );
  const res = await api('/api/posts', {
    action: 'schedule',
    globalCaption: 'Demo',
    scheduledLocal: '2030-01-01T12:00',
    targets: [{ channelId: channel }],
  });
  assert.equal(res.status, 201);
  app.db
    .prepare("UPDATE post_targets SET scheduled_at='2020-01-01T00:00:00.000Z'")
    .run();
  let count = 0;
  const tick = () =>
    runDueTick(app.db, app.config, {
      env,
      fetchImpl: async (url, opts) => {
        assert.ok(url.endsWith('/42/feed'));
        assert.equal(opts.body.get('access_token'), 'private-token');
        count++;
        return Response.json({ id: '42_123' });
      },
    });
  assert.equal((await tick())[0].externalId, '42_123');
  await tick();
  assert.equal(count, 1);
  assert.equal(
    (await api('/api/meta/disconnect', { channelId: channel })).status,
    200
  );
});
