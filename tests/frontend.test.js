'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createApp } = require('../backend/app.js');
const { fakeGoogle, session } = require('./google-helper.js');

test('React build menjadi UI utama di / dan asetnya dapat diakses', async (t) => {
  const buildIndex = path.join(__dirname, '..', 'public', 'react', 'index.html');
  if (!fs.existsSync(buildIndex)) return t.skip('Build React belum tersedia');

  const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'sosmedhub-ui-'));
  const app = createApp({
    dataDir: tmpData,
    port: 0,
    livePublishEnabled: false,
    env: { GOOGLE_CLIENT_ID: "test", GOOGLE_CLIENT_SECRET: "test" },
    googleFetch: fakeGoogle(),
  });
  await new Promise((resolve) => app.server.listen(0, 'localhost', resolve));
  const base = `http://localhost:${app.server.address().port}`;
  t.after(async () => {
    await app.stop();
    fs.rmSync(tmpData, { recursive: true, force: true });
  });

  const cookie = await session(base);
  const home = await fetch(base + '/', { headers: { cookie } });
  assert.equal(home.status, 200);
  const html = await home.text();
  assert.match(html, /<div id="root"><\/div>/);
  const assetMatch = html.match(/\/react\/assets\/index-[^"']+\.js/);
  assert.ok(assetMatch, 'React entry asset tidak ditemukan di index.html');

  const asset = await fetch(base + assetMatch[0], { headers: { cookie } });
  assert.equal(asset.status, 200);
  assert.match(asset.headers.get('content-type') || '', /javascript/);
  assert.doesNotMatch(await asset.text(), /^<!doctype html>/i);

  const redirect = await fetch(base + '/react', {
    redirect: 'manual',
    headers: { cookie },
  });
  assert.equal(redirect.status, 308);
  assert.equal(redirect.headers.get('location'), '/');
});
