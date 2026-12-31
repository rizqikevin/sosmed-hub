'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createApp } = require('../backend/app');
const { session, fakeGoogle, origin } = require('./google-helper');

async function setup(t, local = false, extraEnv = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'assistant-'));
  const mock = { result: { reply: 'Buka Composer.' }, calls: [] };
  const app = createApp({ dataDir, aiBaseUrl:local ? 'http://localhost:20128/v1' : undefined, googleFetch: fakeGoogle(),
    env: { GOOGLE_CLIENT_ID:'test', GOOGLE_CLIENT_SECRET:'test', AI_API_KEY:'key-private', ...extraEnv },
    fetchImpl: async (url, options) => {
      if (url.startsWith('https://news.google.com/')) {
        mock.rss = { url, headers:options.headers };
        return new Response(mock.xml || '');
      }
      if (mock.onFetch) {
        const custom = await mock.onFetch(url, options);
        if (custom) return custom;
      }
      mock.calls.push({ url, ...JSON.parse(options.body) });
      if (mock.fail) throw Error('key-private');
      if (url.endsWith('/chat/completions')) {
        return Response.json({ choices:[{ message:{content:JSON.stringify(mock.result)} }] });
      }
      return Response.json({ output: [...(mock.search || []),
        { type:'message', content:[{ type:'output_text', text:JSON.stringify(mock.result) }] }] });
    },
  });
  t.after(async () => {
    await app.stop();
    fs.rmSync(dataDir, { recursive:true, force:true });
  });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const base = 'http://localhost:' + app.server.address().port;
  const cookie = await session(base);
  async function post(route, body, status = 200, auth = cookie) {
    const res = await fetch(base + '/api/assistant/' + route, {
      method:'POST', headers:{ origin, cookie:auth }, body:JSON.stringify(body),
    });
    const data = await res.json();
    assert.equal(res.status, status, JSON.stringify(data));
    if (status !== 200) assert.deepEqual(Object.keys(data), ['error']);
    assert.ok(!JSON.stringify(data).includes('key-private'));
    return data;
  }
  return { mock, post, db:app.db, base };
}

test('chat validates session, history and provider evidence', async t => {
  const { mock, post } = await setup(t);
  await post('chat', { message:'halo' }, 401, '');
  await post('chat', { message:'halo', history:[{ role:'system', content:'test' }] }, 400);
  assert.equal(mock.calls.length, 0);
  assert.deepEqual(await post('chat', { message:'Cara buat post?' }), mock.result);
  const body = { message:'Riset tren' };
  await post('chat', body, 502);
  assert.equal(mock.calls[1].url, 'https://api.openai.com/v1/responses');
  assert.equal(mock.calls[1].tool_choice, 'required');
  assert.equal(mock.calls[1].tools[0].type, 'web_search');
  const source = { title:'Artikel', url:'https://example.org/artikel' };
  mock.search = [{ type:'web_search_call', status:'completed', action:{ sources:[source, {url:'javascript:alert(1)'}] } }];
  assert.deepEqual((await post('chat', body)).sources, [source]);
  mock.fail = true;
  await post('chat', body, 502);
});

test('seven days, immutable revisions, session isolation and atomic draft confirmation', async t => {
  const { mock, post, db, base } = await setup(t);
  const items = Array.from({length:7}, (_, i) => ({ date:'2027-01-0'+(i+1), title:'Hari '+i, caption:'Isi' }));
  mock.search = [{ type:'web_search_call', status:'completed', action:{ sources:[{url:'https://example.org/riset'}] } }];
  mock.result = { reply:'Silakan tinjau.', items:items.slice(1) };
  const body = { message:'Buat rencana 7 hari' };
  await post('chat', body, 502);
  mock.result.items = items;
  const first = await post('chat', body);
  items[0].caption = 'Revisi';
  const { planId } = await post('chat', { message:'Revisi hari pertama', planId:first.planId });
  assert.equal(JSON.parse(mock.calls.at(-1).input).plan.items[0].caption, 'Isi');
  await post('confirm', { planId:first.planId }, 404);
  await post('confirm', { planId }, 404, await session(base));
  await post('confirm', { planId, action:'schedule' }, 400);
  const posts = () => db.prepare("SELECT * FROM posts WHERE source_ref LIKE 'assistant:%'").all();
  assert.equal(posts().length, 0);
  const results = await Promise.all([post('confirm',{planId}), post('confirm',{planId})]);
  assert.deepEqual(results, [{count:7},{count:7}]);
  assert.equal(posts().length, 7);
  assert.equal(posts().find(p => p.title === 'Hari 0').global_caption, 'Revisi');
  assert.equal(db.prepare(`SELECT COUNT(*) n FROM post_targets t JOIN posts p ON p.id=t.post_id
    WHERE source_ref LIKE 'assistant:%' AND status='draft' AND scheduled_at IS NULL AND publish_mode='dry_run'`).get().n, 7);
});

const feed = '<rss><channel><item><title>Kopi &amp; teh</title><link>https://example.org/kopi</link></item><item><title>Palsu</title><link>javascript:alert(1)</link></item></channel></rss>';

test('9router chat and implicit planning use only public topic words in RSS', async t => {
  const { mock, post } = await setup(t, true);
  await post('chat', { message:'Bagaimana pakai Composer?' });
  assert.equal(mock.calls[0].url, 'http://localhost:20128/v1/chat/completions');
  assert.equal(mock.rss, undefined);
  mock.xml = feed;
  mock.result = {reply:'Periksa dulu.', items:Array.from({length:7}, (_,i) =>
    ({ date:'2027-02-0'+(i+1), title:'Kopi', caption:'Hari '+i }))};
  const result = await post('chat', { message:'Buat seri kopi untuk Budi budi@example.com 08123456789',
    history:[{role:'user', content:'rahasia bisnis'}] });
  assert.equal(result.items.length, 7);
  assert.deepEqual(result.sources, [{title:'Kopi & teh', url:'https://example.org/kopi'}]);
  assert.equal(new URL(mock.rss.url).searchParams.get('q'), 'kopi');
  assert.equal(mock.rss.headers, undefined);
  assert.equal(mock.calls.length, 3);
  assert.match(mock.calls.at(-1).messages[1].content, /Kopi & teh/);
  assert.doesNotMatch(JSON.stringify(mock.calls), /budi@example|08123456789/);
});

test('missing Responses evidence falls back to RSS and chat completions', async t => {
  const { mock, post } = await setup(t);
  mock.xml = feed;
  const result = await post('chat', { message:'Riset kopi' });
  assert.equal(result.sources[0].url, 'https://example.org/kopi');
  assert.match(mock.calls.at(-1).url, /chat\/completions$/);
});

test('explicit weekly plan requires RSS before 9router generation', async t => {
  const { mock, post } = await setup(t, true);
  await post('chat', {message:'Buat rencana 7 hari kopi'}, 502);
  assert.equal(mock.calls.length, 0);
  assert.ok(mock.rss);
});

test('action proposals require confirmation, redact secrets, isolate sessions and prevent double execute', async t => {
  const { mock, post, db, base } = await setup(t, true);
  const channel = db.prepare('SELECT id FROM channels WHERE active=1 LIMIT 1').get();
  assert.ok(channel);
  const secretPath = 'hook-rahasia-uji-99';
  const hookUrl = ['https', '://', 'example', '.org/', secretPath].join('');
  db.prepare('UPDATE channels SET connection_mode=?, webhook_url=? WHERE id=?')
    .run('webhook', hookUrl, channel.id);

  mock.result = {
    reply: 'Saya siapkan draft postingan baru. Silakan konfirmasi.',
    actions: [{
      type: 'create_post',
      title: 'Promo Akhir Tahun',
      caption: 'Diskon spesial hari ini!',
      channelIds: [channel.id],
      mode: 'draft',
    }],
  };

  const beforeCount = db.prepare('SELECT COUNT(*) n FROM posts').get().n;
  const chatRes = await post('chat', { message: 'Buatkan postingan draft promo akhir tahun' });
  const lastPrompt = JSON.stringify(mock.calls.at(-1));
  assert.doesNotMatch(lastPrompt, /hook-rahasia-uji-99/);
  assert.ok(chatRes.actionProposal);
  assert.equal(chatRes.actionProposal.status, 'pending');
  const { actionId } = chatRes.actionProposal;
  assert.ok(actionId);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM posts').get().n, beforeCount);

  const otherCookie = await session(base);
  await post('actions/confirm', { actionId }, 404, otherCookie);
  await post('actions/cancel', { actionId }, 404, otherCookie);

  const [firstRun, secondRun] = await Promise.all([
    post('actions/confirm', { actionId }),
    fetch(base + '/api/assistant/actions/confirm', {
      method: 'POST',
      headers: { origin, cookie: otherCookie },
      body: JSON.stringify({ actionId }),
    }),
  ]);
  assert.equal(firstRun.status, 'executed');
  assert.equal(secondRun.status, 404);
  const afterCount = db.prepare('SELECT COUNT(*) n FROM posts').get().n;
  assert.equal(afterCount, beforeCount + 1);

  const replay = await post('actions/confirm', { actionId });
  assert.equal(replay.alreadyExecuted, true);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM posts').get().n, afterCount);
});

test('high-risk actions enforce acknowledge true and cancel blocks execution', async t => {
  const { mock, post, db } = await setup(t, true);
  const channel = db.prepare('SELECT id FROM channels WHERE active=1 LIMIT 1').get();
  const now = new Date().toISOString();
  db.prepare('INSERT INTO posts(id,title,global_caption,created_at,updated_at) VALUES(?,?,?,?,?)')
    .run('post_del_1', 'Hapus Ini', 'Caption', now, now);
  db.prepare(`INSERT INTO post_targets(id,post_id,channel_id,status,scheduled_at,idempotency_key,publish_mode,created_at,updated_at)
    VALUES(?,?,'${channel.id}','draft',NULL,?,'dry_run',?,?)`)
    .run('tgt_del_1', 'post_del_1', 'idem_del_1', now, now);

  mock.result = {
    reply: 'Saya siapkan penghapusan postingan tersebut.',
    actions: [{ type: 'delete_post', postId: 'post_del_1' }],
  };
  const chatRes = await post('chat', { message: 'Hapus postingan post_del_1' });
  const { actionId, risk } = chatRes.actionProposal;
  assert.equal(risk, 'high');

  await post('actions/confirm', { actionId }, 400);
  assert.ok(db.prepare('SELECT id FROM posts WHERE id=?').get('post_del_1'));

  const ok = await post('actions/confirm', { actionId, acknowledge: true });
  assert.equal(ok.status, 'executed');
  assert.equal(db.prepare('SELECT id FROM posts WHERE id=?').get('post_del_1'), undefined);

  db.prepare('INSERT INTO posts(id,title,global_caption,created_at,updated_at) VALUES(?,?,?,?,?)')
    .run('post_del_2', 'Batal Hapus', 'Caption', now, now);
  mock.result = {
    reply: 'Konfirmasi hapus postingan kedua.',
    actions: [{ type: 'delete_post', postId: 'post_del_2' }],
  };
  const second = await post('chat', { message: 'Hapus postingan post_del_2' });
  const cancelRes = await post('actions/cancel', { actionId: second.actionProposal.actionId });
  assert.equal(cancelRes.status, 'cancelled');
  await post('actions/confirm', { actionId: second.actionProposal.actionId, acknowledge: true }, 409);
  assert.ok(db.prepare('SELECT id FROM posts WHERE id=?').get('post_del_2'));
});

test('plan shortcuts schedule confirmed 7-day drafts without slot collision', async t => {
  const { mock, post, db } = await setup(t);
  const researchUrl = ['https', '://', 'example', '.org/riset'].join('');
  mock.search = [{ type:'web_search_call', status:'completed', action:{ sources:[{url:researchUrl}] } }];
  const items = Array.from({length:7}, (_, i) => ({
    date: '2027-03-0' + (i + 1),
    title: 'Konten ' + (i + 1),
    caption: 'Caption ' + (i + 1),
  }));
  mock.result = { reply: 'Rencana siap.', items };
  const { planId } = await post('chat', { message: 'Buat rencana 7 hari' });

  await post('plan-shortcuts', { planId, mode: 'by_date', timeHhmm: '20:30' }, 409);
  assert.deepEqual(await post('confirm', { planId }), { count: 7 });

  const byDate = await post('plan-shortcuts', { planId, mode: 'by_date', timeHhmm: '20:30' });
  assert.equal(byDate.actionProposal.status, 'pending');
  assert.equal(byDate.actionProposal.previews[0].items.length, 7);
  assert.equal(
    db.prepare("SELECT COUNT(*) n FROM post_targets t JOIN posts p ON p.id=t.post_id WHERE p.source_ref LIKE 'assistant:2027-03-%' AND t.status='scheduled'").get().n,
    0
  );

  const scheduled = await post('actions/confirm', { actionId: byDate.actionProposal.actionId });
  assert.equal(scheduled.status, 'executed');
  const rows = db.prepare("SELECT scheduled_at FROM post_targets t JOIN posts p ON p.id=t.post_id WHERE p.source_ref LIKE 'assistant:2027-03-%' AND t.status='scheduled'").all();
  assert.equal(rows.length, 7);
  assert.equal(new Set(rows.map(r => r.scheduled_at)).size, 7);

  const nextSlot = await post('plan-shortcuts', { planId, mode: 'next_slot' });
  assert.equal(nextSlot.actionProposal.status, 'pending');
  assert.equal(nextSlot.actionProposal.previews[0].items.length, 7);
  const nextRun = await post('actions/confirm', { actionId: nextSlot.actionProposal.actionId });
  assert.equal(nextRun.status, 'executed');
  const afterNext = db.prepare("SELECT scheduled_at FROM post_targets t JOIN posts p ON p.id=t.post_id WHERE p.source_ref LIKE 'assistant:2027-03-%' AND t.status='scheduled'").all();
  assert.equal(afterNext.length, 7);
  assert.equal(new Set(afterNext.map(r => r.scheduled_at)).size, 7);
});

test('blocked actions return status blocked with null actionId', async t => {
  const { mock, post, db } = await setup(t, true);
  const mediaId = 'media_in_use_1';
  const now = new Date().toISOString();
  db.prepare(`INSERT INTO media_assets(id,original_name,stored_name,mime_type,media_kind,size_bytes,sha256,created_at)
    VALUES(?,?,?,?,?,?,?,?)`).run(mediaId, 'test.png', 'test_stored.png', 'image/png', 'image', 100, 'abc123', now);
  db.prepare('INSERT INTO posts(id,title,global_caption,created_at,updated_at) VALUES(?,?,?,?,?)')
    .run('post_media_1', 'Pakai Media', 'Caption', now, now);
  db.prepare('INSERT INTO post_media(post_id,media_id,position) VALUES(?,?,?)')
    .run('post_media_1', mediaId, 0);

  mock.result = {
    reply: 'Saya cek permintaan hapus media.',
    actions: [{ type: 'delete_media', mediaId }],
  };
  const chatRes = await post('chat', { message: 'Hapus media media_in_use_1' });
  assert.equal(chatRes.actionProposal.status, 'blocked');
  assert.equal(chatRes.actionProposal.actionId, null);
  assert.ok(chatRes.actionProposal.previews[0].blockedReason);
});

test('same-session parallel confirm is rejected while executing and never double-publishes', async t => {
  const { mock, post, db } = await setup(t, true, { LIVE_PUBLISH_ENABLED: 'true' });
  const channel = db.prepare("SELECT id, platform FROM channels WHERE active=1 AND platform IN ('threads','facebook') LIMIT 1").get()
    || db.prepare('SELECT id, platform FROM channels WHERE active=1 LIMIT 1').get();
  assert.ok(channel);
  const hookUrl = ['https', '://', 'example', '.org/', 'hook-race-owner'].join('');
  db.prepare('UPDATE channels SET connection_mode=?, webhook_url=? WHERE id=?')
    .run('webhook', hookUrl, channel.id);

  let webhookCalls = 0;
  let markStarted;
  let releaseWebhook;
  const started = new Promise(resolve => { markStarted = resolve; });
  const gate = new Promise(resolve => { releaseWebhook = resolve; });

  mock.onFetch = async url => {
    if (url !== hookUrl) return null;
    webhookCalls++;
    markStarted();
    await gate;
    return Response.json({ externalId: 'wh_race_1' });
  };

  mock.result = {
    reply: 'Siap menerbitkan sekarang lewat webhook.',
    actions: [{
      type: 'create_post',
      title: 'Uji Balapan Sesi Sama',
      caption: 'Postingan uji konkurensi atomik.',
      channelIds: [channel.id],
      mode: 'publish_now',
    }],
  };

  const beforeCount = db.prepare('SELECT COUNT(*) n FROM posts').get().n;
  const chatRes = await post('chat', { message: 'Terbitkan postingan uji balapan sekarang' });
  assert.equal(chatRes.actionProposal.status, 'pending');
  const { actionId, risk } = chatRes.actionProposal;
  const confirmBody = risk === 'high' ? { actionId, acknowledge: true } : { actionId };

  const firstPromise = post('actions/confirm', confirmBody);
  await started;

  const rowDuring = db.prepare('SELECT status FROM assistant_actions WHERE id=?').get(actionId);
  assert.equal(rowDuring.status, 'executing');

  const [dupA, dupB, cancelDuring] = await Promise.all([
    post('actions/confirm', confirmBody, 409),
    post('actions/confirm', confirmBody, 409),
    post('actions/cancel', { actionId }, 409),
  ]);
  assert.equal(dupA.error, 'Aksi sedang dijalankan.');
  assert.equal(dupB.error, 'Aksi sedang dijalankan.');
  assert.match(cancelDuring.error, /menunggu konfirmasi/i);

  releaseWebhook();
  const firstResult = await firstPromise;
  assert.equal(firstResult.status, 'executed');
  assert.equal(webhookCalls, 1);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM posts').get().n, beforeCount + 1);

  const replay = await post('actions/confirm', confirmBody);
  assert.equal(replay.alreadyExecuted, true);
  assert.equal(webhookCalls, 1);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM posts').get().n, beforeCount + 1);
});
