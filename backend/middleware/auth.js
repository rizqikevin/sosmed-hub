'use strict';
const { randomBytes, createHash } = require('node:crypto');

const ORIGIN = 'https://sosmedhub.rizqikevin.my.id';
const OWNER = 'rizqikevino@gmail.com';
const CALLBACK = ORIGIN + '/auth/google/callback';
const SESSION = '__Host-sh-session';
const FLOW = '__Host-sh-google';
const TTL = 12 * 3600;
const signedMedia = /^\/api\/public\/media\/([a-zA-Z0-9_-]+)\/(\d+)\/([a-fA-F0-9]{64})\/([^/]+)$/;
const shortRedirect = /^\/r\/[a-z0-9][a-z0-9_-]{0,63}$/;
const random = () => randomBytes(32).toString('base64url');
const digest = text => createHash('sha256').update(text).digest('base64url');
const cookieOptions = (seconds) => ({
  path: '/',
  httpOnly: true,
  secure: true,
  sameSite: 'lax',
  maxAge: seconds * 1000,
});
function readCookie(req, key) {
  const pair = (req.headers.cookie || '').split(/;\s*/).find((v) => v.startsWith(key + '='));
  return pair?.slice(key.length + 1) || '';
}
function page(res, status, message) {
  res
    .status(status)
    .set('Content-Type', 'text/html; charset=utf-8')
    .send('<!doctype html><html lang="id"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Masuk · SosmedHub</title><style>body{margin:0;background:#f3f5fc;color:#17243a;display:grid;place-items:center;min-height:100svh;font:16px system-ui}main{width:min(340px,75vw);padding:36px;border-radius:24px;background:white;box-shadow:0 15px 55px #263a6b12}h1{margin:0;letter-spacing:-1px}span{color:#5344cd}p{line-height:1.6;color:#56627a;margin:15px 0 24px}a{display:block;background:#493bc4;color:white;text-align:center;padding:14px;border-radius:12px;text-decoration:none;font-weight:600}</style><main><h1>Sosmed<span>Hub</span></h1><p>' + message + '</p><a href="' + ORIGIN + '/auth/google">Masuk dengan Google</a></main></html>');
  return false;
}

function createAuth(env, request = fetch) {
  const sessions = new Map();
  const client = env.GOOGLE_CLIENT_ID;
  const secret = env.GOOGLE_CLIENT_SECRET;
  return async function authorize(req,res,url) {
    const path = url.pathname;
    const read = req.method === 'GET' || req.method === 'HEAD';
    if (read && signedMedia.test(path)) return true; // handler validates HMAC, name and expiry
    if (read && shortRedirect.test(path)) return true; // handler validates slug, active flag & safe URL
    if (req.method === 'POST' && path === '/api/telegram/webhook') return true; // handler validates Telegram secret token & chat allowlist
    if ((req.method === 'GET' || req.method === 'POST') && path === '/api/meta/webhook') return true; // handler validates Meta verify token / X-Hub-Signature-256
    if ((req.method === 'GET' || req.method === 'POST') && path === '/api/threads/webhook') return true; // handler validates Threads verify token / X-Hub-Signature-256
    const now = Date.now();
    for (const [id, expiry] of sessions) if (expiry <= now) sessions.delete(id);
    const sid = digest(readCookie(req,SESSION));
    const redirect = (location) => {
      res.redirect(303, location);
      return false;
    };
    if (req.method === 'GET' && path === '/auth/google') {
      if (!client || !secret) return page(res,503,'Login belum dikonfigurasi.');
      const verifier = random();
      const state = random();
      res.cookie(FLOW, state + '.' + verifier, cookieOptions(600));
      return redirect('https://accounts.google.com/o/oauth2/v2/auth?'+new URLSearchParams({
        client_id:client,redirect_uri:CALLBACK,response_type:'code',scope:'openid email',
        state,code_challenge:digest(verifier),code_challenge_method:'S256',prompt:'select_account'
      }));
    }
    if (req.method === 'GET' && path === '/auth/google/callback') {
      const [state,verifier] = readCookie(req,FLOW).split('.');
      res.cookie(FLOW, '', cookieOptions(0));
      const code = url.searchParams.get('code');
      if (!client || !secret || !state || !verifier || !code || state !== url.searchParams.get('state'))
        return page(res,400,'Permintaan masuk tidak valid atau sudah kedaluwarsa.');
      try {
        const options = () => ({redirect:'error',signal:AbortSignal.timeout(12000)});
        const token = await request('https://oauth2.googleapis.com/token',{
          ...options(),method:'POST',body:new URLSearchParams({client_id:client,client_secret:secret,
            grant_type:'authorization_code',redirect_uri:CALLBACK,code,code_verifier:verifier})
        });
        if (!token.ok) throw Error();
        const {access_token} = await token.json();
        if (!access_token) throw Error();
        // Only trust the identity fetched directly from Google with this code's access token.
        const info = await request('https://openidconnect.googleapis.com/v1/userinfo',{
          ...options(),headers:{Authorization:'Bearer '+access_token}
        });
        if (!info.ok) throw Error();
        const profile = await info.json();
        if (!profile.sub || profile.email_verified !== true || profile.email?.toLowerCase() !== OWNER)
          return page(res,403,'Akun ini tidak memiliki izin. Gunakan akun pemilik.');
        sessions.delete(sid);
        const key = random();
        sessions.set(digest(key),Date.now()+TTL*1000);
        res.cookie(SESSION, key, cookieOptions(TTL));
        return redirect('/');
      } catch {
        return page(res,502,'Google belum dapat memverifikasi akun. Silakan coba lagi.');
      }
    }
    const api = path === '/api' || path.startsWith('/api/');
    const deny = (status, error) => {
      res.status(status).json({ error });
      return false;
    };
    if (!sessions.has(sid)) {
      if (api) return deny(401,'Silakan login.');
      if (path === '/' || path === '/login') return page(res,200,'Masuk dengan akun pemilik untuk mengelola konten dan jadwal publikasi.');
      return redirect('/login');
    }
    if (!read && req.headers.origin !== ORIGIN) return deny(403,'Asal permintaan ditolak.');
    if (req.method === 'POST' && path === '/auth/logout') {
      sessions.delete(sid);
      res.cookie(SESSION, '', cookieOptions(0));
      return redirect('/login');
    }
    if (path === '/login') return redirect('/');
    req.sessionId = sid;
    return true;
  };
}
module.exports = {createAuth,signedMedia,shortRedirect};
