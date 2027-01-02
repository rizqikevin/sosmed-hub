'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { deflateSync, crc32 } = require('node:zlib');
const { createApp } = require('../backend/app');
const { fakeGoogle, origin, session } = require('./google-helper');

const script = {
  title: 'Kopi untuk pemula', caption: 'Mulai dengan menyimpan kopi dengan benar.',
  slides: [
    { headline: 'Kenali kopi', body: 'Pilih biji sesuai selera.', visual: 'Biji kopi di atas meja' },
    { headline: 'Simpan rapat', body: 'Gunakan wadah tertutup.', visual: 'Wadah kopi kaca' },
  ],
};
const style = { background: '#191b22', text: '#FFFFFF', accent: '#a8dcff',
  font: 'geist', ratio: '4:5', layout: 'split', references: [] };

function png(width, height, shade) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  const pixels = Buffer.alloc((width + 1) * height, shade);
  for (let y = 0; y < height; y++) pixels[y * (width + 1)] = 0;
  function chunk(type, data) {
    const result = Buffer.alloc(data.length + 12);
    result.writeUInt32BE(data.length);
    result.write(type, 4);
    data.copy(result, 8);
    result.writeUInt32BE(crc32(result.subarray(4, -4)), result.length - 4);
    return result;
  }
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header),
    chunk('IDAT', deflateSync(pixels)), chunk('IEND', Buffer.alloc(0))]);
}

async function setup(t, edits = true, configured = true) {
  const dataDir = mkdtempSync(join(tmpdir(), 'carousel-ai-'));
  const mock = { calls: [], source: true, fail: false };
  const app = createApp({
    dataDir, googleFetch: fakeGoogle(), livePublishEnabled: false,
    env: { GOOGLE_CLIENT_ID: 'test', GOOGLE_CLIENT_SECRET: 'test', AI_API_KEY: configured ? 'assistant-secret' : '',
      IMAGE_AI_BASE_URL: 'https://images.example/v1', IMAGE_AI_API_KEY: configured ? 'image-secret' : '', IMAGE_AI_EDITS: String(edits) },
    fetchImpl: async (url, options) => {
      mock.calls.push({ url, options });
      if (url.endsWith('/responses')) {
        return Response.json({ output: [
          ...(mock.source ? [{ type: 'web_search_call', status: 'completed',
            action: { sources: [{ title: 'Panduan kopi', url: 'https://example.org/kopi' }] } }] : []),
          { type: 'message', content: [{ type: 'output_text', text: JSON.stringify({
            reply: 'Riset kopi.', carousel: script,
          }) }] },
        ] });
      }
      if (url.startsWith('https://images.example/')) {
        if (mock.fail) return Response.json({ error: 'image-secret' }, { status: 500 });
        return Response.json({ data: [{ b64_json: png(32, 32, mock.calls.length).toString('base64') }] });
      }
      return new Response(null, { status: 502 });
    },
  });
  t.after(async () => {
    await app.stop();
    rmSync(dataDir, { recursive: true, force: true });
  });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const base = 'http://localhost:' + app.server.address().port;
  const cookie = await session(base);
  async function request(path, input, status, headers = {}) {
    const init = input === undefined ? {} : {
      method: 'POST', body: Buffer.isBuffer(input) ? input : JSON.stringify(input),
    };
    const response = await fetch(base + '/api/' + path, { ...init, headers: { cookie, origin,
      'Content-Type': Buffer.isBuffer(input) ? 'image/png' : 'application/json', ...headers } });
    const data = await response.json();
    assert.equal(response.status, status, JSON.stringify(data));
    assert.doesNotMatch(JSON.stringify(data), /assistant-secret|image-secret/);
    return data;
  }
  const ig = app.db.prepare("SELECT id FROM channels WHERE platform='instagram'").get().id;
  return { mock, request, ig, db: app.db };
}

test('carousel requires sourced research, supports partial image failure and edits, and saves the reviewed order exactly once', async t => {
  const { mock, request, ig, db } = await setup(t);
  const researchBody = { brief: 'Buat carousel kopi', count: 2, channelId: ig };
  await request('carousel/research', researchBody, 401, { cookie: '' });
  await request('carousel/research', researchBody, 403, { origin: 'https://example.com' });
  await request('carousel/research', { ...researchBody, count: 11 }, 422);
  assert.equal(mock.calls.length, 0);
  mock.source = false;
  await request('carousel/research', researchBody, 502);
  mock.source = true;
  const design = await request('carousel/research', researchBody, 201);
  assert.equal(JSON.parse(mock.calls.at(-1).options.body).tool_choice, 'required');
  assert.equal(design.sources[0].url, 'https://example.org/kopi');

  const imageBody = { style, visual: design.slides[0].visual, direction: 'Ilustrasi editorial kopi' };
  const first = await request('carousel/image', imageBody, 201);
  assert.equal(mock.calls.at(-1).options.headers.Authorization, 'Bearer image-secret');
  assert.match(JSON.parse(mock.calls.at(-1).options.body).prompt, /Do not add text/);
  mock.fail = true;
  await request('carousel/image', { ...imageBody, anchorMediaId: first.id }, 502);
  assert.ok(db.prepare('SELECT id FROM media_assets WHERE id=?').get(first.id));
  mock.fail = false;
  const second = await request('carousel/image', { ...imageBody, anchorMediaId: first.id }, 201);
  const edit = await request('carousel/image', { ...imageBody, editMediaId: first.id, edit: 'Buat cahaya lebih lembut' }, 201);
  const last = mock.calls.at(-1);
  assert.match(last.url, /\/images\/edits$/);
  assert.equal(last.options.body.getAll('image[]').length, 1);
  assert.ok(db.prepare('SELECT id FROM media_assets WHERE id=?').get(first.id));

  await request('carousel/styles', { name: 'Kopi', style }, 400);
  const { profile } = await request('carousel/styles', { name: 'Kopi', style: { ...style, references: [first.id] }, confirmed: true }, 201);
  const latest = await request('carousel/styles', { name: 'Kopi', style: { ...style, ratio: '1:1' }, confirmed: true, previousId: profile.id }, 201);
  assert.equal(latest.profile.version, 2);
  assert.deepEqual((await request('carousel', undefined, 200)).styles.find(item => item.id === profile.id), profile);

  const { media: a } = await request('media/upload', png(1080, 1350, 90), 201);
  const { media: b } = await request('media/upload', png(1080, 1350, 120), 201);
  const draft = {
    id: randomUUID(), channelId: ig, researchId: design.id, styleId: profile.id, direction: imageBody.direction,
    title: script.title, caption: script.caption, slides: [
      { ...script.slides[1], artworkId: second.id, mediaId: b.id },
      { ...script.slides[0], artworkId: edit.id, mediaId: a.id },
    ],
  };
  await request('carousel/draft', draft, 400);
  await request('carousel/draft', { ...draft, confirmed: true, styleId: latest.profile.id }, 422);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM posts').get().n, 0);
  const result = await request('carousel/draft', { ...draft, confirmed: true, action: 'publish_now' }, 201);
  assert.deepEqual(await request('carousel/draft', { ...draft, confirmed: true }, 200), result);
  const assets = db.prepare('SELECT media_id FROM post_media WHERE post_id=? ORDER BY position').all(result.postId);
  assert.deepEqual(assets.map(asset => asset.media_id), [b.id, a.id]);
  const target = db.prepare('SELECT * FROM post_targets WHERE post_id=?').get(result.postId);
  assert.equal(target.status, 'draft');
  assert.equal(target.scheduled_at, null);
  assert.equal(target.post_format, 'carousel');
  const snapshot = JSON.parse(db.prepare('SELECT snapshot FROM carousel_drafts WHERE post_id=?').get(result.postId).snapshot);
  assert.deepEqual(snapshot.style, profile.settings);
  assert.equal(snapshot.profile.version, 1);
  assert.equal(snapshot.sources[0].url, 'https://example.org/kopi');
  await request(`targets/${target.id}/next-slot`, {}, 200);
  assert.equal(db.prepare('SELECT status FROM post_targets WHERE id=?').get(target.id).status, 'scheduled');
  assert.equal(mock.calls.filter(call => !/\/responses$|\/chat\/completions$|news.google.com|images.example/.test(call.url)).length, 0);
});

test('generation-only providers reject edits and references before any outbound usage', async t => {
  const { mock, request } = await setup(t, false);
  const image = { style, visual: 'Biji kopi', direction: 'Ilustrasi editorial' };
  await request('carousel/image', { ...image, editMediaId: 'med_test', edit: 'Ubah warna' }, 422);
  await request('carousel/image', { ...image, style: { ...style, references: ['med_test'] } }, 422);
  await request('carousel/image', { ...image, style: { ...style, text: '#191b23' } }, 422);
  await request('carousel/image', { ...image, productMediaId: 'med_test', edit: 'Ubah latar' }, 422);
  assert.equal(mock.calls.length, 0);
  await request('carousel/image', image, 201);
  assert.match(mock.calls[0].url, /\/images\/generations$/);
});

test('refs upload through auth, manual original drafts need no provider, and Modern Tech copies are independent', async t => {
  const { mock, request, ig, db } = await setup(t, true, false);
  const assets = await request('carousel', undefined, 200);
  assert.equal(assets.imageConfigured, false);
  assert.equal(assets.edits, false);
  const photo = png(96, 64, 90);
  await request('carousel/reference', photo, 401, { cookie: '' });
  await request('carousel/reference', photo, 403, { origin: 'https://example.com' });
  await request('carousel/reference', Buffer.from('PNG palsu'), 415);
  await request('carousel/reference', Buffer.alloc(12 * 1024 * 1024 + 1), 413);
  const reference = await request('carousel/reference', photo, 201);
  assert.ok((await request('media', undefined, 200)).media.find(item => item.id === reference.id));
  const tech = { ...style, background: '#191d25', text: '#f2f6ff', accent: '#3978ff', layout: 'product' };
  const existing = (await request('carousel/styles', { name: 'Profil sebelumnya', confirmed: true, style }, 201)).profile;
  const copy = (await request('carousel/styles', { name: 'Modern Tech kustom', confirmed: true, style: tech }, 201)).profile;
  assert.equal(copy.version, 1);
  assert.notEqual(copy.id, existing.id);
  assert.deepEqual(copy.settings, tech);
  assert.deepEqual((await request('carousel', undefined, 200)).styles.find(item => item.id === existing.id), existing);
  const { media: second } = await request('media/upload', png(1080, 1350, 90), 201);
  const { media: first } = await request('media/upload', png(1080, 1350, 120), 201);
  const draft = {
    id: randomUUID(), channelId: ig, manual: true, styleId: copy.id, direction: 'Foto produk tajam',
    title: 'Laptop untuk bekerja', caption: 'Detail produk.',
    slides: [first, second].map((media, i) => ({ headline: 'Detail ' + i, body: 'Lihat bentuk produk.',
      mediaId: media.id, artworkId: reference.id, productMediaId: reference.id, imageMode: 'original',
      fit: i ? 'cover' : 'contain' })),
  };
  await request('carousel/draft', draft, 400);
  await request('carousel/draft', { ...draft, manual: false, confirmed: true }, 400);
  const { postId } = await request('carousel/draft', { ...draft, confirmed: true }, 201);
  const snapshot = JSON.parse(db.prepare('SELECT snapshot FROM carousel_drafts WHERE post_id=?').get(postId).snapshot);
  assert.deepEqual(snapshot.sources, []);
  assert.deepEqual(snapshot.slides.map(item => item.mediaId), [first.id, second.id]);
  assert.equal(snapshot.slides[0].productMediaId, reference.id);
  assert.equal(snapshot.profile.id, copy.id);
  assert.equal(snapshot.rendererVersion, 2);
  assert.deepEqual(db.prepare('SELECT status, scheduled_at FROM post_targets WHERE post_id=?').get(postId).status, 'draft');
  assert.equal(db.prepare('SELECT scheduled_at FROM post_targets WHERE post_id=?').get(postId).scheduled_at, null);
  assert.equal(mock.calls.length, 0);
});

test('product edit sends the reference to edits and preserves original and previous media if the provider fails', async t => {
  const { mock, request, db } = await setup(t);
  const file = png(96, 64, 163);
  const original = await request('carousel/reference', file, 201);
  const requestBody = { style, visual: 'Laptop dari depan', direction: 'Foto tajam',
    productMediaId: original.id, edit: 'Ganti latar studio' };
  await request('carousel/image', { ...requestBody, edit: '' }, 400);
  await request('carousel/image', { ...requestBody, productMediaId: 'media_hilang' }, 422);
  assert.equal(mock.calls.length, 0);
  const generated = await request('carousel/image', requestBody, 201);
  const { url, options } = mock.calls[0];
  assert.match(url, /\/images\/edits$/);
  assert.deepEqual(Buffer.from(await options.body.get('image[]').arrayBuffer()), file);
  assert.match(options.body.get('prompt'), /authoritative product photo.*same product model/);
  assert.match(options.body.get('prompt'), /Ganti latar studio/);
  mock.fail = true;
  await request('carousel/image', { ...requestBody, editMediaId: generated.id }, 502);
  assert.equal(mock.calls[1].options.body.getAll('image[]').length, 2);
  assert.match(mock.calls[1].options.body.get('prompt'), /Image 2 is the authoritative product photo/);
  for (const id of [original.id, generated.id]) {
    assert.ok(db.prepare('SELECT id FROM media_assets WHERE id=?').get(id));
  }
});
