import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {traefikClient} from '../traefik-client.mjs';
import {openlist} from '../openlist.mjs';

const lookup = async name => {
  assert.equal(name,'traefik');
  return [{address:'172.16.0.3'}];
};
const client = (peer,upstream,edge) => traefikClient({
  socket:{remoteAddress:peer},
  headers:{'x-real-ip':upstream,'cf-connecting-ip':edge,'x-forwarded-for':'192.0.2.30'}
},lookup);

test('only the Traefik peer can supply a client address, and only Cloudflare can supply its extra hop',async()=>{
  assert.equal(await client('172.16.0.4','104.16.4.1','192.0.2.1'),'172.16.0.4');
  assert.equal(await client('172.16.0.3','203.0.113.1','192.0.2.1'),'203.0.113.1');
  assert.equal(await client('::ffff:172.16.0.3','104.16.4.1','192.0.2.1'),'192.0.2.1');
  assert.equal(await client('172.16.0.3','2606:4700::1','2001:db8::a'),'2001:db8::a');
  await assert.rejects(client('172.16.0.3','104.16.4.1','bad address'));
  await assert.rejects(client('172.16.0.3','192.0.2.1, 192.0.2.2','192.0.2.3'));
});

function config(t) {
  const dir = mkdtempSync(join(tmpdir(),'cloudsite-login-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file = join(dir,'login.json');
  writeFileSync(file,JSON.stringify({username:'test',password:'a'.repeat(64)}));
  return {OPENLIST_URL:'https://pan.netioi.com',OPENLIST_LOGIN_FILE:file,
    OPENLIST_ROOT:'/115网盘/CloudSite/软件',OPENLIST_ACCOUNT_BASE:'/115网盘/CloudSite'};
}
const origin = 'https://software.example';

test('expired concurrent OpenList requests share one renewal, then use the new session',async t=>{
  const env = {...config(t),OPENLIST_TOKEN:'expired'};
  let logins=0;
  const source=openlist(env,origin,async(url,request)=>{
    assert.equal(request.redirect,'error');
    if (url.endsWith('/api/auth/login/hash')) {
      logins++;
      assert.equal(request.headers.Authorization,undefined);
      assert.equal(JSON.parse(request.body).username,'test');
      return Response.json({code:200,data:{token:'current'}});
    }
    assert.equal(url,'https://pan.netioi.com/api/fs/list');
    if (request.headers.Authorization==='expired') return Response.json({code:401});
    assert.equal(request.headers.Authorization,'current');
    return Response.json({code:200,data:{total:0,content:[]}});
  });
  await Promise.all([source.list(),source.list()]);
  assert.equal(logins,1);
  assert.deepEqual(await source.list(),[]);
  assert.equal(logins,1);
  assert.throws(()=>openlist({...env,OPENLIST_URL:'https://other.example'},origin));
});

test('the first request can log in without a stored token, and failures are throttled',async t=>{
  let attempts=0;
  const source=openlist(config(t),origin,async()=>{
    attempts++;
    return Response.json({code:401});
  });
  await assert.rejects(source.list());
  await assert.rejects(source.list());
  assert.equal(attempts,1);
});
