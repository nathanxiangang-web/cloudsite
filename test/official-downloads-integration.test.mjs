import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {once} from 'node:events';
import {request} from 'node:http';
import {createHash} from 'node:crypto';
import {createHub} from '../server.mjs';

const host = '127.0.0.1';
const origin = 'http://' + host + ':8787';
const fakeSource = 'https://test-unreachable.invalid/';
const root = '/115网盘/CloudSite/软件';
const folder = '游戏与娱乐';
const dummyPassword = 'official-tests-dummy-password';
const candidate = {name:'FixtureSteam.exe',size:1337,is_dir:false,modified:'2026-12-12T08:00:00Z'};
const mockOther = {...candidate,name:'FixtureOther.exe'};
const publisher = 'https://cdn.fastly.steamstatic.com/client/installer/SteamSetup.exe';
const hash = parts => createHash('sha256').update(JSON.stringify(parts)).digest('hex');
const scope = hash([fakeSource,root]);
const id = hash([scope,folder,candidate.name]).slice(0,32);
const otherId = hash([scope,folder,mockOther.name]).slice(0,32);

test('public list/detail distinguish official downloads, honor hiding, and keep 115 disabled', async t => {
  const dir = mkdtempSync(join(tmpdir(),'cloudsite-official-test-'));
  let cookie;
  let calls = 0;
  const {server} = createHub({
    HOST:host, PORT:'8787', PUBLIC_ORIGIN:origin,
    STATE_DIR:dir, ADMIN_PASSWORD:dummyPassword, OPENLIST_TOKEN:'test-only-mock-not-a-real-token',
    OPENLIST_URL:fakeSource, OPENLIST_ROOT:root, OPENLIST_FOLDERS:JSON.stringify([folder]),
    CLOUDSITE_OFFICIAL_DOWNLOADS:JSON.stringify({[id]:publisher})
  }, async (path,req) => {
    ++calls;
    assert.equal(path,fakeSource+'api/fs/list');
    assert.equal(JSON.parse(req.body).path,root+'/'+folder);
    return Response.json({code:200,data:{total:2,content:[candidate,mockOther]}});
  });
  t.after(async () => {
    if (server.listening) {
      const closed=once(server,'close');
      server.close();
      server.closeAllConnections?.();
      await closed;
    }
    rmSync(dir,{recursive:true,force:true});
  });
  server.listen(0,host);
  await once(server,'listening');
  const call = (path,method='GET',body) => new Promise((resolve,reject) => {
    const data=body===undefined?'':JSON.stringify(body);
    const req=request({host,port:server.address().port,path,method,headers:{
      host:host+':8787',origin,...cookie&&{cookie},
      'Content-Type':'application/json','Content-Length':Buffer.byteLength(data)
    }},res=>{
      let text='';
      res.setEncoding('utf8');
      res.on('error',reject);
      res.on('data',chunk=>text+=chunk);
      res.on('end',()=>resolve({
        status:res.statusCode,
        headers:{get:name=>{
          const value=res.headers[name.toLowerCase()];
          return (Array.isArray(value)?value[0]:value)??null;
        }},
        json:async()=>JSON.parse(text)
      }));
    });
    req.on('error',reject);
    req.end(data);
  });
  const login = await call('/api/admin/login','POST',{password:dummyPassword});
  assert.equal(login.status,200);
  cookie = login.headers.get('Set-Cookie').split(';')[0];
  assert.equal((await call('/api/admin/sync','POST')).status,200);
  assert.equal(calls,1);
  const detail='/api/resources/'+id;
  const edit='/api/admin/resources/'+id;
  assert.equal((await call(detail)).status,404);
  assert.deepEqual((await (await call('/api/resources')).json()).resources,[]);
  assert.equal((await call(edit,'PATCH',{visible:true})).status,200);
  assert.equal((await call('/api/admin/resources/'+otherId,'PATCH',{visible:true})).status,200);
  cookie = undefined;
  const {resources} = await (await call('/api/resources')).json();
  assert.deepEqual(resources.map(x=>[x.id,x.available,x.officialDownload]),[[id,false,publisher],[otherId,false,null]]);
  const info = await (await call(detail)).json();
  assert.equal(info.officialDownload,publisher);
  assert.equal(info.available,false);
  const redirect=await call('/official/'+id);
  assert.equal(redirect.status,302);
  assert.equal(redirect.headers.get('Location'),publisher);
  assert.equal((await call('/official/'+otherId)).status,404);
  assert.equal((await call(detail,'HEAD')).status,200);
  for(const p of ['/d/'+id,'/s/'+id]) {
    const res = await call(p,'HEAD');
    assert.equal(res.status,503);
    assert.equal(res.headers.get('Location'),null);
  }
  assert.equal((await call(detail+'/share','POST')).status,503);
  assert.equal(calls,1,'the official pathway must not invoke any provider for delivery');
  const auth = await call('/api/admin/login','POST',{password:dummyPassword});
  cookie = auth.headers.get('Set-Cookie').split(';')[0];
  assert.equal((await call(edit,'PATCH',{visible:false})).status,200);
  cookie = undefined;
  assert.equal((await call(detail)).status,404);
  assert.equal((await call(detail,'HEAD')).status,404);
  assert.equal((await call('/official/'+id)).status,404);
  assert.deepEqual((await (await call('/api/resources')).json()).resources.map(x=>x.id),[otherId]);
});

