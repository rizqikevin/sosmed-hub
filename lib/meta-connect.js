'use strict';
const crypto = require('node:crypto');
const { makeId } = require('./db');

const origin = 'https://sosmedhub.rizqikevin.my.id';
const threadsGraph = 'https://graph.threads.net';
const random = () => crypto.randomBytes(32).toString('base64url');
const day = 86400000;

function metaConnect(db, config, secrets, request = fetch) {
  const key = Buffer.from(secrets.META_VAULT_KEY || '', 'base64');
  const pending = new Map();
  const graph = 'https://graph.facebook.com/' + config.metaGraphVersion;
  db.exec(`CREATE TABLE IF NOT EXISTS meta_vault (
    slot TEXT PRIMARY KEY, sealed TEXT NOT NULL
  )`);

  function save(slot, value) {
    if (key.length !== 32) throw Error('Kunci penyimpanan belum tersedia.');
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(Buffer.from(slot));
    const ciphertext = Buffer.concat([
      cipher.update(JSON.stringify(value)),
      cipher.final(),
    ]);
    const sealed = Buffer.concat([
      iv,
      cipher.getAuthTag(),
      ciphertext,
    ]).toString('base64');
    db.prepare('INSERT OR REPLACE INTO meta_vault VALUES (?,?)').run(
      slot,
      sealed
    );
  }
  function read(slot) {
    const row = db
      .prepare('SELECT sealed FROM meta_vault WHERE slot=?')
      .get(slot);
    if (!row) return null;
    const bytes = Buffer.from(row.sealed, 'base64');
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      key,
      bytes.subarray(0, 12)
    );
    decipher.setAAD(Buffer.from(slot));
    decipher.setAuthTag(bytes.subarray(12, 28));
    return JSON.parse(
      Buffer.concat([
        decipher.update(bytes.subarray(28)),
        decipher.final(),
      ]).toString()
    );
  }
  function app(provider) {
    const prefix = provider === 'threads' ? 'THREADS' : 'META';
    return (
      read('app:' + provider) || {
        id: secrets[prefix + '_APP_ID'],
        secret: secrets[prefix + '_APP_SECRET'],
      }
    );
  }
  const callback = (provider) =>
    origin + '/auth/meta/' + provider + '/callback';
  function prunePending() {
    const now = Date.now();
    for (const [k, v] of pending) if (v.until < now) pending.delete(k);
  }
  function status() {
    return Object.fromEntries(
      ['facebook', 'threads'].map((provider) => {
        const { id, secret } = app(provider);
        return [
          provider,
          {
            ready: !!(id && secret && key.length === 32),
            callback: callback(provider),
          },
        ];
      })
    );
  }
  async function call(url, params, method = 'GET', bearer) {
    const form = new URLSearchParams(params);
    const response = await request(url + (method === 'GET' ? '?' + form : ''), {
      method,
      redirect: 'error',
      signal: AbortSignal.timeout(20000),
      headers: bearer ? { Authorization: 'Bearer ' + bearer } : {},
      body: method === 'POST' ? form : undefined,
    });
    const data = await response.json();
    if (!response.ok || data.error)
      throw Error('Meta menolak permintaan. Periksa izin dan hubungkan ulang.');
    return data;
  }
  async function discover(provider, code) {
    const { id, secret } = app(provider);
    const auth = {
      client_id: id,
      client_secret: secret,
      redirect_uri: callback(provider),
      code,
    };
    if (provider === 'threads') {
      const short = await call(
        threadsGraph + '/oauth/access_token',
        { ...auth, grant_type: 'authorization_code' },
        'POST'
      );
      if (!short.access_token) throw Error();
      const long = await call(threadsGraph + '/access_token', {
        grant_type: 'th_exchange_token',
        client_secret: secret,
        access_token: short.access_token,
      });
      if (!long.access_token) throw Error();
      const me = await call(
        threadsGraph + '/v1.0/me',
        { fields: 'id,username' },
        'GET',
        long.access_token
      );
      if (!me.id || !me.username) throw Error();
      return [
        {
          platform: 'threads',
          id: me.id,
          name: '@' + me.username,
          token: long.access_token,
          expiry: Date.now() + Number(long.expires_in || 5184000) * 1000,
        },
      ];
    }
    const short = await call(graph + '/oauth/access_token', auth);
    if (!short.access_token) throw Error();
    const long = await call(graph + '/oauth/access_token', {
      client_id: id,
      client_secret: secret,
      grant_type: 'fb_exchange_token',
      fb_exchange_token: short.access_token,
    });
    if (!long.access_token) throw Error();
    const results = [];
    let after;
    for (let n = 0; n < 20; n++) {
      const pages = await call(
        graph + '/me/accounts',
        {
          fields:
            'id,name,access_token,tasks,instagram_business_account{id,username}',
          limit: '100',
          ...(after ? { after } : {}),
        },
        'GET',
        long.access_token
      );
      for (const page of pages.data || []) {
        if (!page.access_token || !page.id) continue;
        const tasks = Array.isArray(page.tasks) ? page.tasks : [];
        const canPublishPage = tasks.some((t) =>
          [
            'CREATE_CONTENT',
            'MANAGE',
            'PROFILE_PLUS_CREATE_CONTENT',
            'PROFILE_PLUS_FULL_CONTROL',
          ].includes(t)
        );
        if (canPublishPage) {
          results.push({
            platform: 'facebook',
            id: page.id,
            name: page.name,
            token: page.access_token,
          });
          const ig = page.instagram_business_account;
          if (ig?.id)
            results.push({
              platform: 'instagram',
              id: ig.id,
              name: '@' + ig.username,
              token: page.access_token,
            });
        }
      }
      after = pages.paging?.next && pages.paging?.cursors?.after;
      if (!after) break;
    }
    return results;
  }
  function account(ch) {
    const record = read('channel:' + ch.id);
    return record &&
      ch.platform === record.platform &&
      ch.account_external_id === record.id
      ? record
      : null;
  }
  async function token(ch) {
    const rec = account(ch);
    if (!rec)
      throw Error(
        'Akun Meta tidak terhubung. Hubungkan ulang di Akun & Integrasi.'
      );
    if (rec.expiry && rec.expiry <= Date.now())
      throw Error(`Token ${ch.platform === 'threads' ? 'Threads' : 'Meta'} kedaluwarsa. Hubungkan ulang.`);
    if (ch.platform === 'threads' && rec.expiry && rec.expiry < Date.now() + 7 * day) {
      const fresh = await call(threadsGraph + '/refresh_access_token', {
        grant_type: 'th_refresh_token',
        access_token: rec.token,
      });
      if (!fresh.access_token || account(ch)?.token !== rec.token)
        throw Error('Hubungkan ulang Threads.');
      rec.token = fresh.access_token;
      rec.expiry = Date.now() + Number(fresh.expires_in || 5184000) * 1000;
      save('channel:' + ch.id, rec);
    }
    return rec.token;
  }
  function connect(rec) {
    const existing = db
      .prepare(
        'SELECT * FROM channels WHERE platform=? AND account_external_id=? AND env_token_key=?'
      )
      .get(rec.platform, rec.id, 'META_OAUTH');
    const id = existing?.id || makeId('ch');
    const now = new Date().toISOString();
    db.exec('BEGIN IMMEDIATE');
    try {
      if (!existing) {
        db.prepare(
          `INSERT INTO channels(id,platform,name,handle,brand_group,connection_mode,env_token_key,account_external_id,created_at,updated_at)
          VALUES(?,?,?,?,'Meta','live','META_OAUTH',?,?,?)`
        ).run(id, rec.platform, rec.name, rec.name, rec.id, now, now);
      } else {
        db.prepare('UPDATE channels SET active=1,updated_at=? WHERE id=?').run(
          now,
          id
        );
      }
      save('channel:' + id, rec);
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
    return id;
  }
  function beginAuth(provider, session) {
    if (provider !== 'facebook' && provider !== 'threads')
      return { ok: false, reason: 'denied' };
    try {
      const { id, secret } = app(provider);
      if (!id || !secret || key.length !== 32) return { ok: false, reason: 'setup' };
      const threads = provider === 'threads';
      const state = random();
      pending.set(state, { session, provider, until: Date.now() + 600000 });
      const endpoint = threads
        ? 'https://www.threads.net/oauth/authorize'
        : 'https://www.facebook.com/' + config.metaGraphVersion + '/dialog/oauth';
      const scope = threads
        ? 'threads_basic,threads_content_publish,threads_manage_insights,threads_read_replies,threads_manage_replies'
        : 'pages_show_list,pages_manage_engagement,pages_manage_metadata,pages_manage_posts,pages_read_engagement,pages_messaging,read_insights,instagram_basic,instagram_content_publish,instagram_manage_comments,instagram_manage_messages,instagram_manage_insights';
      const options = {
        client_id: id,
        redirect_uri: callback(provider),
        response_type: 'code',
        state,
        scope,
      };
      if (!threads && secrets.META_CONFIG_ID) {
        options.config_id = secrets.META_CONFIG_ID;
        delete options.scope;
      }
      return { ok: true, url: endpoint + '?' + new URLSearchParams(options) };
    } catch {
      return { ok: false, reason: 'denied' };
    }
  }
  async function finishAuth(provider, session, state, code) {
    if (provider !== 'facebook' && provider !== 'threads')
      return { ok: false, reason: 'denied' };
    try {
      const { id, secret } = app(provider);
      if (!id || !secret || key.length !== 32) return { ok: false, reason: 'setup' };
      prunePending();
      const flow = pending.get(state);
      if (flow?.session !== session || flow.provider !== provider)
        return { ok: false, reason: 'expired' };
      pending.delete(state);
      if (!code) return { ok: false, reason: 'cancelled' };
      const accounts = await discover(provider, code);
      if (!accounts.length) return { ok: false, reason: 'empty' };
      pending.set('choices:' + session, { accounts, until: Date.now() + 600000 });
      return { ok: true, status: 'choose' };
    } catch {
      return { ok: false, reason: 'denied' };
    }
  }
  function listPendingAccounts(session) {
    prunePending();
    const choices = pending.get('choices:' + session);
    return (choices?.accounts || []).map(({ platform, id, name }) => ({
      platform,
      id,
      name,
    }));
  }
  function saveApp(provider, id, secret) {
    if (
      !['facebook', 'threads'].includes(provider) ||
      !/^\d{5,32}$/.test(id) ||
      !/^[a-zA-Z0-9_-]{16,256}$/.test(secret)
    )
      return { ok: false, error: 'Periksa App ID dan App Secret.' };
    save('app:' + provider, { id, secret });
    return { ok: true };
  }
  function connectPendingAccount(session, platform, id) {
    prunePending();
    const choices = pending.get('choices:' + session);
    const rec =
      typeof platform === 'string' && typeof id === 'string'
        ? choices?.accounts.find((a) => a.id === id && a.platform === platform)
        : undefined;
    if (!rec)
      return { ok: false, error: 'Pilihan kedaluwarsa. Hubungkan kembali.' };
    const channelId = connect(rec);
    choices.accounts = choices.accounts.filter((a) => a !== rec);
    return { ok: true, channelId };
  }
  function disconnectChannel(channelId) {
    if (typeof channelId !== 'string' || !channelId)
      return { ok: false, error: 'Channel tidak ditemukan.' };
    const ch = db
      .prepare(
        "SELECT * FROM channels WHERE id=? AND env_token_key='META_OAUTH'"
      )
      .get(channelId);
    if (!ch) return { ok: false, error: 'Channel tidak ditemukan.' };
    if (
      db
        .prepare(
          "SELECT 1 FROM post_targets WHERE channel_id=? AND status IN ('scheduled','publishing')"
        )
        .get(ch.id)
    )
      return {
        ok: false,
        error: 'Batalkan atau pindahkan jadwal aktif sebelum memutus akun.',
      };
    db.prepare('DELETE FROM meta_vault WHERE slot=?').run('channel:' + ch.id);
    db.prepare('UPDATE channels SET active=0 WHERE id=?').run(ch.id);
    return { ok: true };
  }
  function getAppSecret(provider = 'facebook') {
    try {
      return app(provider)?.secret || '';
    } catch {
      return '';
    }
  }
  return {
    origin,
    account,
    token,
    status,
    getAppSecret,
    prunePending,
    beginAuth,
    finishAuth,
    listPendingAccounts,
    saveApp,
    connectPendingAccount,
    disconnectChannel,
  };
}
module.exports = { metaConnect };
