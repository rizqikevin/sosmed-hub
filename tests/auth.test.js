const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {createApp}=require('../backend/app');
const {origin,owner,fakeGoogle,callback,session}=require('./google-helper');
async function setup(t,profile) {
  const dir=fs.mkdtempSync(require('node:path').join(require('node:os').tmpdir(),'hub-auth-'));
  const app=createApp({dataDir:dir,env:{GOOGLE_CLIENT_ID:'test',GOOGLE_CLIENT_SECRET:'test'},googleFetch:fakeGoogle(profile)});
  await new Promise(r=>app.server.listen(0,'127.0.0.1',r));
  t.after(async()=>{await app.stop(); fs.rmSync(dir,{recursive:true,force:true})});
  return 'http://127.0.0.1:'+app.server.address().port;
}
test('Anonymous and forged sessions cannot access internal routes',async t=>{
  const base=await setup(t);
  for(const path of ['health','bootstrap','channels','posts','export','media/test/file','importer/scan','public/media/invalid','unknown']) {
    const r=await fetch(base+'/api/'+path,{headers:{cookie:'__Host-sh-session=bogus'}});
    assert.equal(r.status,401,path);
  }
  assert.equal((await fetch(base+'/api/demo/load',{method:'POST'})).status,401);
  assert.equal((await callback(base,false)).status,400);
});
test('Wrong email, unverified and missing verification are denied',async t=>{
  for (const profile of [{...owner,email:'other@gmail.com'},{...owner,email_verified:false},{...owner,email_verified:undefined}]) {
    const res=await callback(await setup(t,profile));
    assert.equal(res.status,403);
    assert.ok(!res.headers.get('set-cookie').includes('__Host-sh-session'));
  }
});
test('Owner session, origin guard and logout revocation',async t=>{
  const base=await setup(t);
  const cookie=await session(base);
  const read=()=>fetch(base+'/api/bootstrap',{headers:{cookie}});
  assert.equal((await read()).status,200);
  for(const source of ['https://other.example','null','']) {
    assert.equal((await fetch(base+'/api/demo/load',{method:'POST',headers:{cookie,origin:source}})).status,403);
  }
  assert.equal((await fetch(base+'/auth/logout',{method:'POST',redirect:'manual',headers:{cookie,origin}})).status,303);
  assert.equal((await read()).status,401);
});
test('Only POST /api/telegram/webhook bypasses Google session auth',async t=>{
  const base=await setup(t);
  for(const [method,p] of [['GET','/api/telegram/status'],['POST','/api/telegram/test'],['GET','/api/telegram/webhook']]){
    const r=await fetch(base+p,{method});
    assert.equal(r.status,401,method+' '+p);
    const body=await r.json();
    assert.equal(body.error,'Silakan login.');
  }
  const hook=await fetch(base+'/api/telegram/webhook',{method:'POST',headers:{'content-type':'application/json'},body:'{}'});
  assert.ok([401,503].includes(hook.status));
  const hookBody=await hook.json();
  assert.notEqual(hookBody.error,'Silakan login.');
  assert.match(hookBody.error,/TELEGRAM_WEBHOOK_SECRET|Secret token webhook Telegram/);
});
test('Only GET/POST /api/meta/webhook bypass Google session auth',async t=>{
  const base=await setup(t);
  for(const [method,p] of [['GET','/api/automations/status'],['GET','/api/automations/rules'],['POST','/api/automations/simulate'],['PUT','/api/meta/webhook'],['DELETE','/api/meta/webhook']]){
    const r=await fetch(base+p,{method});
    assert.equal(r.status,401,method+' '+p);
    const body=await r.json();
    assert.equal(body.error,'Silakan login.');
  }
  const verifyRes=await fetch(base+'/api/meta/webhook?hub.mode=subscribe&hub.verify_token=x&hub.challenge=123');
  assert.equal(verifyRes.status,503);
  const verifyBody=await verifyRes.json();
  assert.match(verifyBody.error,/META_WEBHOOK_VERIFY_TOKEN/);

  const postRes=await fetch(base+'/api/meta/webhook',{method:'POST',headers:{'content-type':'application/json'},body:'{}'});
  assert.ok([401,503].includes(postRes.status));
  const postBody=await postRes.json();
  assert.notEqual(postBody.error,'Silakan login.');
  assert.match(postBody.error,/App Secret Meta|X-Hub-Signature-256/);
});
test('Only GET/POST /api/threads/webhook bypass Google session auth',async t=>{
  const base=await setup(t);
  for(const [method,p] of [['PUT','/api/threads/webhook'],['DELETE','/api/threads/webhook']]){
    const r=await fetch(base+p,{method});
    assert.equal(r.status,401,method+' '+p);
    const body=await r.json();
    assert.equal(body.error,'Silakan login.');
  }
  const verifyRes=await fetch(base+'/api/threads/webhook?hub.mode=subscribe&hub.verify_token=x&hub.challenge=123');
  assert.equal(verifyRes.status,503);
  const verifyBody=await verifyRes.json();
  assert.match(verifyBody.error,/META_WEBHOOK_VERIFY_TOKEN|verify/i);

  const postRes=await fetch(base+'/api/threads/webhook',{method:'POST',headers:{'content-type':'application/json'},body:'{}'});
  assert.ok([401,503].includes(postRes.status));
  const postBody=await postRes.json();
  assert.notEqual(postBody.error,'Silakan login.');
  assert.match(postBody.error,/App Secret Threads|X-Hub-Signature-256/);
});
test('Only GET/HEAD /r/:slug bypass Google session auth',async t=>{
  const base=await setup(t);
  for(const [method,p] of [
    ['GET','/api/templates'],
    ['POST','/api/templates'],
    ['GET','/api/links'],
    ['POST','/api/links'],
  ]){
    const r=await fetch(base+p,{method,redirect:'manual'});
    assert.equal(r.status,401,method+' '+p);
    const body=await r.json();
    assert.equal(body.error,'Silakan login.');
  }
  for(const [method,p] of [
    ['POST','/r/promo-demo'],
    ['PUT','/r/promo-demo'],
    ['DELETE','/r/promo-demo'],
    ['GET','/r/INVALID'],
    ['GET','/r/a/b'],
  ]){
    const r=await fetch(base+p,{method,redirect:'manual'});
    assert.equal(r.status,303,method+' '+p);
    assert.equal(r.headers.get('location'),'/login',method+' '+p);
  }
  const getRes=await fetch(base+'/r/tidak-ada',{redirect:'manual'});
  assert.equal(getRes.status,404);
  const getBody=await getRes.json();
  assert.match(getBody.error,/Tautan pendek/);

  const headRes=await fetch(base+'/r/tidak-ada',{method:'HEAD',redirect:'manual'});
  assert.equal(headRes.status,404);

  const reservedRes=await fetch(base+'/r/api',{redirect:'manual'});
  assert.equal(reservedRes.status,404);
});
