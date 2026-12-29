const assert = require('node:assert/strict');
const origin = 'https://sosmedhub.rizqikevin.my.id';
const owner = {sub:'123',email:'rizqikevino@gmail.com',email_verified:true};
const fakeGoogle = (profile=owner) => async (url, opts) => {
  if (url === 'https://oauth2.googleapis.com/token') {
    assert.equal(opts.body.get('redirect_uri'),origin+'/auth/google/callback');
    assert.ok(opts.body.get('code_verifier'));
    return Response.json({access_token:'test'});
  }
  assert.equal(url,'https://openidconnect.googleapis.com/v1/userinfo');
  assert.equal(opts.headers.Authorization,'Bearer test');
  return Response.json(profile);
};
async function callback(base, valid=true) {
  const start=await fetch(base+'/auth/google',{redirect:'manual'});
  const state=new URL(start.headers.get('location')).searchParams.get('state');
  return fetch(base+'/auth/google/callback?code=test&state='+(valid?state:'bad'),{
    redirect:'manual',headers:{cookie:start.headers.get('set-cookie').split(';')[0]}
  });
}
async function session(base) {
  const res=await callback(base);
  assert.equal(res.status,303);
  return res.headers.getSetCookie().find(x=>x.startsWith('__Host-sh-session=')).split(';')[0];
}
module.exports={origin,owner,fakeGoogle,callback,session};
