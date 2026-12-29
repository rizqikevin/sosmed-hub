'use strict';
const crypto = require('node:crypto');
const { makeId } = require('./db');
const { jsonParser, sendError, sendJson } = require('../backend/http');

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
    const cipher = crypto.createCipheriv('aes-256-gcm',key,iv);
    cipher.setAAD(Buffer.from(slot));
    const ciphertext = Buffer.concat([cipher.update(JSON.stringify(value)),cipher.final()]);
    const sealed = Buffer.concat([iv,cipher.getAuthTag(),ciphertext]).toString('base64');
    db.prepare('INSERT OR REPLACE INTO meta_vault VALUES (?,?)').run(slot,sealed);
  }
  function read(slot) {
    const row = db.prepare('SELECT sealed FROM meta_vault WHERE slot=?').get(slot);
    if (!row) return null;
    const bytes = Buffer.from(row.sealed,'base64');
    const decipher = crypto.createDecipheriv('aes-256-gcm',key,bytes.subarray(0,12));
    decipher.setAAD(Buffer.from(slot));
    decipher.setAuthTag(bytes.subarray(12,28));
    return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)),decipher.final()]).toString());
  }
  function app(provider) {
    const prefix = provider === 'threads' ? 'THREADS' : 'META';
    return read('app:'+provider) || {
      id:secrets[prefix+'_APP_ID'],secret:secrets[prefix+'_APP_SECRET']
    };
  }
  const callback = provider => origin+'/auth/meta/'+provider+'/callback';
  const redirect = (res,location) => { res.writeHead(303,{Location:location}); res.end(); };
  function status() {
    return Object.fromEntries(['facebook','threads'].map(provider=>{
      const {id,secret} = app(provider);
      return [provider,{ready:!!(id && secret && key.length===32),callback:callback(provider)}];
    }));
  }
  async function call(url, params, method='GET', bearer) {
    const form = new URLSearchParams(params);
    const response = await request(url+(method==='GET'?'?'+form:''),{
      method,redirect:'error',signal:AbortSignal.timeout(20000),
      headers:bearer?{Authorization:'Bearer '+bearer}:{},
      body:method==='POST'?form:undefined
    });
    const data = await response.json();
    if (!response.ok || data.error) throw Error('Meta menolak permintaan. Periksa izin dan hubungkan ulang.');
    return data;
  }
  async function discover(provider,code) {
    const {id,secret} = app(provider);
    const auth = {client_id:id,client_secret:secret,redirect_uri:callback(provider),code};
    if (provider==='threads') {
      const short = await call(threadsGraph+'/oauth/access_token',{...auth,grant_type:'authorization_code'},'POST');
      if (!short.access_token) throw Error();
      const long = await call(threadsGraph+'/access_token',{grant_type:'th_exchange_token',client_secret:secret,access_token:short.access_token});
      if (!long.access_token) throw Error();
      const me = await call(threadsGraph+'/v1.0/me',{fields:'id,username'},'GET',long.access_token);
      if (!me.id || !me.username) throw Error();
      return [{platform:'threads',id:me.id,name:'@'+me.username,token:long.access_token,
        expiry:Date.now()+Number(long.expires_in || 5184000)*1000}];
    }
    const short = await call(graph+'/oauth/access_token',auth);
    if (!short.access_token) throw Error();
    const long = await call(graph+'/oauth/access_token',{client_id:id,client_secret:secret,
      grant_type:'fb_exchange_token',fb_exchange_token:short.access_token});
    if (!long.access_token) throw Error();
    const results=[];
    let after;
    for(let n=0;n<20;n++) {
      const pages=await call(graph+'/me/accounts',{fields:'id,name,access_token,tasks,instagram_business_account{id,username}',limit:'100',...(after?{after}:{})},'GET',long.access_token);
      for(const page of pages.data || []) {
        if (!page.access_token || !page.id) continue;
        if (!page.tasks?.length || page.tasks.some(t=>['CREATE_CONTENT','MANAGE','PROFILE_PLUS_CREATE_CONTENT','PROFILE_PLUS_FULL_CONTROL'].includes(t))) {
          results.push({platform:'facebook',id:page.id,name:page.name,token:page.access_token});
        }
        const ig=page.instagram_business_account;
        if (ig?.id) results.push({platform:'instagram',id:ig.id,name:'@'+ig.username,token:page.access_token});
      }
      after=pages.paging?.next && pages.paging?.cursors?.after;
      if (!after) break;
    }
    return results;
  }
  function account(ch) {
    const record = read('channel:'+ch.id);
    return record && ch.platform===record.platform && ch.account_external_id===record.id ? record : null;
  }
  async function token(ch) {
    const rec=account(ch);
    if (!rec) throw Error('Akun Meta tidak terhubung. Hubungkan ulang di Akun & Integrasi.');
    if (rec.expiry && rec.expiry<=Date.now()) throw Error('Token Threads kedaluwarsa. Hubungkan ulang.');
    if (rec.expiry && rec.expiry<Date.now()+7*day) {
      const fresh=await call(threadsGraph+'/refresh_access_token',{grant_type:'th_refresh_token',access_token:rec.token});
      if (!fresh.access_token || account(ch)?.token!==rec.token) throw Error('Hubungkan ulang Threads.');
      rec.token=fresh.access_token;
      rec.expiry=Date.now()+Number(fresh.expires_in || 5184000)*1000;
      save('channel:'+ch.id,rec);
    }
    return rec.token;
  }
  function connect(rec) {
    const existing=db.prepare('SELECT * FROM channels WHERE platform=? AND account_external_id=? AND env_token_key=?').get(rec.platform,rec.id,'META_OAUTH');
    const id=existing?.id || makeId('ch');
    const now=new Date().toISOString();
    db.exec('BEGIN IMMEDIATE');
    try {
      if (!existing) {
        db.prepare(`INSERT INTO channels(id,platform,name,handle,brand_group,connection_mode,env_token_key,account_external_id,created_at,updated_at)
          VALUES(?,?,?,?,'Meta','live','META_OAUTH',?,?,?)`).run(id,rec.platform,rec.name,rec.name,rec.id,now,now);
      } else {
        db.prepare('UPDATE channels SET active=1,updated_at=? WHERE id=?').run(now,id);
      }
      save('channel:'+id,rec);
      db.exec('COMMIT');
    } catch(e) { db.exec('ROLLBACK'); throw e; }
    return id;
  }
  async function route(req,res,url,body,send) {
    const path=url.pathname;
    const session=crypto.createHash('sha256').update(req.headers.cookie?.match(/(?:^|;\s*)__Host-sh-session=([^;]+)/)?.[1] || '').digest('hex');
    for (const [k,v] of pending) if(v.until<Date.now()) pending.delete(k);
    const fail=message=>send(res,400,{error:message});
    const match=path.match(/^\/auth\/meta\/(facebook|threads)\/(start|callback)$/);
    const back=msg=>redirect(res,'/?meta='+msg);
    if (match && req.method==='GET') {
      const [,provider,step]=match;
  function sessionKey(req) {
    return crypto
  }
  function registerRoutes(router) {
    const metaPaths = /^\/(?:api|auth)\/meta\//;
    const parseBody = jsonParser(16384);
    const notFound = (req, res) => sendError(res, 404, 'Rute tidak tersedia.');
    router.all(metaPaths, (req, res, next) => {
      const now = Date.now();
      for (const [k, v] of pending) if (v.until < now) pending.delete(k);
      next();
    });
    // Express otherwise runs GET handlers for HEAD, even for OAuth callbacks.
    router.head(metaPaths, notFound);

    const back = (res, msg) => redirect(res, '/?meta=' + msg);
    const oauth = (handler) => async (req, res) => {
      const provider = req.params[0];
      try {
        const {id,secret}=app(provider);
        if (!id || !secret || key.length!==32) return back('setup');
        const threads=provider==='threads';
        if (step==='start') {
          const state=random();
          pending.set(state,{session,provider,until:Date.now()+600000});
          const endpoint=threads?'https://www.threads.net/oauth/authorize':'https://www.facebook.com/'+config.metaGraphVersion+'/dialog/oauth';
          const scope=threads?'threads_basic,threads_content_publish':'pages_show_list,pages_read_engagement,pages_manage_posts,instagram_basic,instagram_content_publish';
          const options={client_id:id,redirect_uri:callback(provider),response_type:'code',state,scope};
            options.config_id=secrets.META_CONFIG_ID;
          return redirect(res,endpoint+'?'+new URLSearchParams(options));
        const state=url.searchParams.get('state');
        const flow=pending.get(state);
        if (flow?.session!==session || flow.provider!==provider) return back('expired');
        const accounts=await discover(provider,url.searchParams.get('code'));
        pending.set('choices:'+session,{accounts,until:Date.now()+600000});
        if (!id || !secret || key.length !== 32) return back(res, 'setup');
        return await handler(req, res, provider, id);
      } catch { return back('denied'); }
        return back(res, 'denied');
    const choices=pending.get('choices:'+session);
    if (req.method==='GET' && path==='/api/meta/accounts') {
      return send(res,200,{accounts:(choices?.accounts || []).map(({platform,id,name})=>({platform,id,name}))});
    };
    router.get(/^\/auth\/meta\/(facebook|threads)\/start$/, oauth((req, res, provider, id) => {
      const threads = provider === 'threads';
      const state = random();
      pending.set(state, { session: sessionKey(req), provider, until: Date.now() + 600000 });
      const endpoint = threads
        ? 'https://www.threads.net/oauth/authorize'
        : 'https://www.facebook.com/' + config.metaGraphVersion + '/dialog/oauth';
      const scope = threads
        ? 'threads_basic,threads_content_publish'
        : 'pages_show_list,pages_manage_engagement,pages_manage_posts,pages_read_engagement,pages_read_user_engagement,publish_video,instagram_basic,instagram_content_publish';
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
      return redirect(res, endpoint + '?' + new URLSearchParams(options));
    }));
    router.get(/^\/auth\/meta\/(facebook|threads)\/callback$/, oauth(async (req, res, provider) => {
      const { searchParams } = new URL(req.originalUrl, origin);
      const session = sessionKey(req);
      const state = searchParams.get('state');
      const flow = pending.get(state);
      if (flow?.session !== session || flow.provider !== provider)
        return back(res, 'expired');
      pending.delete(state);
      const code = searchParams.get('code');
      if (!code) return back(res, 'cancelled');
      const accounts = await discover(provider, code);
      if (!accounts.length) return back(res, 'empty');
      pending.set('choices:' + session, { accounts, until: Date.now() + 600000 });
      return back(res, 'choose');
    }));
    router.get(/^\/api\/meta\/accounts$/, (req, res) => {
      const choices = pending.get('choices:' + sessionKey(req));
      return sendJson(res, 200, {
    if(req.method!=='POST') return send(res,404,{error:'Rute tidak tersedia.'});
    const data=await body(req,16384);
    if (path==='/api/meta/app') {
      if (!['facebook','threads'].includes(data.provider) || !/^\d{5,32}$/.test(data.id) ||
          !/^[a-zA-Z0-9_-]{16,256}$/.test(data.secret)) return fail('Periksa App ID dan App Secret.');
      save('app:'+data.provider,{id:data.id,secret:data.secret});
      return send(res,200,{ok:true});
    });
    router.post(/^\/api\/meta\/app$/, parseBody, (req, res) => {
      const data = req.body ?? {};
        return sendError(res, 400, 'Periksa App ID dan App Secret.');
    if (path==='/api/meta/connect') {
      const rec=choices?.accounts.find(a=>a.id===data.id && a.platform===data.platform);
      return sendJson(res, 200, { ok: true });
    });
    router.post(/^\/api\/meta\/connect$/, parseBody, (req, res) => {
      const data = req.body ?? {};
      const choices = pending.get('choices:' + sessionKey(req));
      if (!rec) return sendError(res, 400, 'Pilihan kedaluwarsa. Hubungkan kembali.');
      const channelId=connect(rec);
      choices.accounts=choices.accounts.filter(a=>a!==rec);
      return send(res,200,{channelId});
    if(path==='/api/meta/disconnect') {
      const ch=db.prepare("SELECT * FROM channels WHERE id=? AND env_token_key='META_OAUTH'").get(data.channelId);
      return sendJson(res, 200, { channelId });
    });
    router.post(/^\/api\/meta\/disconnect$/, parseBody, (req, res) => {
      const data = req.body ?? {};
      if (!ch) return sendError(res, 400, 'Channel tidak ditemukan.');
      if (db.prepare("SELECT 1 FROM post_targets WHERE channel_id=? AND status IN ('scheduled','publishing')").get(ch.id))
        return fail('Batalkan atau pindahkan jadwal aktif sebelum memutus akun.');
      db.prepare('DELETE FROM meta_vault WHERE slot=?').run('channel:'+ch.id);
        return sendError(
          res, 400, 'Batalkan atau pindahkan jadwal aktif sebelum memutus akun.'
      db.prepare('UPDATE channels SET active=0 WHERE id=?').run(ch.id);
      return send(res,200,{ok:true});
      return sendJson(res, 200, { ok: true });
    });
    router.post(metaPaths, parseBody, (req, res) =>
      sendError(res, 400, 'Permintaan tidak tersedia.')
    );
    router.all(metaPaths, notFound);
  }
  return {route,account,token,status};
  return { registerRoutes, account, token, status };
}
module.exports={metaConnect};
