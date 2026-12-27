import {test} from 'node:test';
import assert from 'node:assert/strict';
import {request} from 'node:http';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {once} from 'node:events';
import {createHub} from '../server.mjs';

const root = '/115网盘/CloudSite/软件';
const folder = '开发工具/编辑器';
const cdn = 'cdn.vendor.test';
const url = 'https://' + cdn + '/file?temp=do-not-store';
const origin = 'http://127.0.0.1:8787';
const file = {name:'Mini Editor v2.4.exe',size:12131,modified:'2026-11-19T15:15:00Z',is_dir:false};
const env = {ADMIN_PASSWORD:'a-local-testing-password', OPENLIST_TOKEN:'unit-test-only', OPENLIST_URL:'https://drive.vendor.test',
  OPENLIST_ROOT:root, OPENLIST_FOLDERS:JSON.stringify([folder]), DIRECT_HOSTS:cdn};

async function setup(t, config={}) {
  const dir = mkdtempSync(join(tmpdir(),'software-hub-test-'));
  t.after(() => rmSync(dir,{recursive:true, force:true}));
  const mock = {
    calls:[], link:{url,header:null}, meta:{...file},
    pages: [[{name:'sub',is_dir:true},{name:'docs.pdf',is_dir:false,size:55},file]]
  };
  async function provider(path, options) {
    const data = JSON.parse(options.body);
    assert.equal(options.headers.Authorization, env.OPENLIST_TOKEN);
    assert.equal(options.method, 'POST');
    assert.equal(options.redirect, 'error');
    mock.calls.push(path);
    assert.ok(path.startsWith((config.OPENLIST_URL || env.OPENLIST_URL) + '/api/fs/'));
    const action = path.split('/').pop();
    assert.ok(['list','link','get'].includes(action));
    assert.equal(data.path, root + '/' + folder + (action === 'list' ? '' : '/' + file.name));
    if (mock.failure) throw Error('Sensitive token: ' + env.OPENLIST_TOKEN);
    if (action === 'list') return Response.json({code:200,data:{
      content:mock.pages[data.page - 1], total:mock.pages.flat().length
    }});
    if (action === 'get') {
      if (mock.onGet) await mock.onGet();
      return Response.json({code:200,data:mock.meta});
    }
    if (mock.pending) await mock.pending();
    return Response.json({code:200,data:mock.link});
  }
  let server;
  async function start() {
    if (server) await new Promise(r => server.close(r));
    server = createHub({...env,STATE_DIR:dir,...config},provider).server;
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
  }
  await start();
  t.after(() => new Promise(r => server.close(r)));
  let cookie = '';
  async function api(path, method='GET', body, headers={}) {
    const req = request({host:'127.0.0.1',port:server.address().port,path,method,
      headers:{Host:'127.0.0.1:8787',Origin:origin,'Content-Type':'application/json',Cookie:cookie,...headers}});
    req.end(body ? JSON.stringify(body) : undefined);
    const [res] = await once(req,'response');
    if (res.headers['set-cookie']) cookie = res.headers['set-cookie'][0].split(';')[0];
    const chunks = [];
    for await (const chunk of res) chunks.push(chunk);
    const text = Buffer.concat(chunks).toString();
    return {status:res.statusCode,headers:res.headers,text,
      body:text && res.headers['content-type']?.startsWith('application/json') ? JSON.parse(text) : null};
  }
  const login = () => api('/api/admin/login','POST',{password:env.ADMIN_PASSWORD});
  const sync = () => api('/api/admin/sync','POST');
  const edit = (id, fields) => api('/api/admin/resources/'+id,'PATCH',fields);
  const admin = async () => (await api('/api/admin/resources')).body.resources;
  async function publish() {
    assert.equal((await login()).status,200);
    assert.deepEqual((await sync()).body,{count:1});
    const [{id}] = await admin();
    assert.equal((await edit(id,{visible:true})).status,200);
    return id;
  }
  return {mock,api,start,login,edit,admin,publish,sync,state:() => readFileSync(join(dir,'catalog.json'),'utf8')};
}

test('preparation is private, one-use, joins in-flight work and never bypasses the download quota',async t=>{
  const {api,publish,mock,state,edit}=await setup(t,{OPENLIST_URL:'https://pan.netioi.com',
    OPENLIST_NATIVE_302:'true',CLOUDSITE_DOWNLOAD_LIMIT:'true'});
  const id=await publish();
  const warm='/api/resources/'+id+'/prepare', download='/d/'+id;
  const browser={'User-Agent':'Test Browser'};
  const direct='https://test.115cdn.net/test?t='+(Math.floor(Date.now()/1000)+1200);
  mock.meta={...file,raw_url:direct,sign:'private-signature'};
  assert.equal((await api(warm,'POST',null,{...browser,Origin:'https://example.invalid'})).status,403);
  let finish;
  mock.onGet=()=>new Promise(resolve=>{finish=resolve;});
  for (let i=0;i<2;i++) {
    const res=await api(warm,'POST',null,browser);
    assert.equal(res.status,204);
    assert.equal(res.headers.location,undefined);
    assert.equal(res.text,'');
  }
  assert.equal(mock.calls.length,2);
  const pending=api(download,'GET',null,browser);
  mock.onGet=null;
  finish();
  assert.equal((await pending).headers.location,direct);
  assert.equal(mock.calls.length,2);
  assert.equal((await api(warm,'POST',null,browser)).status,204);
  assert.equal((await api(download,'GET',null,{'User-Agent':'Other Browser'})).status,302);
  assert.equal(mock.calls.length,4);
  assert.equal((await api(download,'GET',null,browser)).status,302);
  assert.equal(mock.calls.length,4);
  assert.equal((await api(warm,'POST',null,browser)).status,204);
  assert.equal((await api(download,'GET',null,browser)).status,429);
  assert(!state().includes(direct));
  await edit(id,{visible:false});
  assert.equal((await api(warm,'POST',null,browser)).status,404);
  assert.equal((await api(download,'GET',null,browser)).status,404);
});

test('public pages omit admin navigation while direct login and session checks still work',async t=>{
  const {api,publish,login}=await setup(t);
  const id=await publish();
  const {shareCode}=(await api('/api/resources/'+id)).body;
  await api('/api/admin/logout','POST');
  for (const path of ['/','/resource/'+id,'/s/'+shareCode,'/share/'+id]) {
    const page=await api(path);
    assert.equal(page.status,200);
    assert.doesNotMatch(page.text,/管理后台|manageLink|href=["']\/admin/i);
  }
  assert.match((await api('/admin')).text,/管理员登录/);
  assert.equal((await api('/api/admin/resources')).status,401);
  assert.equal((await login()).status,200);
  assert.equal((await api('/api/admin/resources')).status,200);
});

test('setup status is private and distinguishes an empty sync from no successful sync across restarts', async t => {
  const {mock,api,start,login,sync}=await setup(t,{CLOUDSITE_AUTO_PUBLISH:'true'});
  const status=async ()=>(await api('/api/admin/resources')).body.setup;
  assert.equal((await api('/api/admin/resources')).status,401);
  assert.deepEqual((await api('/api/resources')).body,{resources:[]});
  await login();
  const {mappingId,...initial}=await status();
  assert.ok(mappingId);
  assert.deepEqual(initial,{configured:true, synced:false,syncing:false,autoPublish:true,recursive:false,
    connection:{url:env.OPENLIST_URL,username:'',root,accountBase:''}});
  mock.failure=true;
  assert.equal((await sync()).status,502);
  assert.equal((await status()).synced,false);
  mock.failure=false;
  mock.pages=[[]];
  assert.equal((await api('/api/admin/sync?mode=full','POST')).body.count,0);
  assert.equal((await status()).synced,true);
  await start();
  await login();
  assert.equal((await status()).synced,true);
});

test('manual sync drafts, edited metadata, filtering, persistence, private session, replacement quarantine',async t => {
  const {mock,api,start,login,edit,admin,sync,state} = await setup(t);
  assert.equal((await api('/api/admin/resources')).status,401);
  assert.equal((await sync()).status,401);
  assert.equal((await api('/api/admin/login','POST',{password:env.ADMIN_PASSWORD},{Origin:'https://evil.test'})).status,403);
  assert.equal((await api('/api/admin/login','POST',{password:'wrong'})).status,401);
  const auth = await login();
  assert.match(auth.headers['set-cookie'][0], /HttpOnly; SameSite=Strict/);
  assert.equal((await api('/api/admin/session')).body.authenticated,true);
  mock.pages = [[{name:'nest',is_dir:true}], [file]];
  assert.equal((await sync()).body.count,1);
  const [record] = await admin();
  const {id} = record;
  assert.equal(record.visible,false);
  assert.equal(record.category,'开发工具');
  assert.equal(record.version,'2.4');
  assert(!('folder' in record));
  assert.equal((await api('/api/resources')).body.resources.length,0);
  const search=async query=>(await api('/api/resources?q='+encodeURIComponent(query))).body.resources;
  assert.deepEqual(await search('editor mini'),[]);
  for (const path of ['/d/'+id,'/s/'+id,'/api/resources/'+id])
    assert.equal((await api(path)).status,404);
  assert.equal((await api('/api/resources/'+id+'/share','POST')).status,404);
  assert.equal(mock.calls.length,2);
  assert.equal((await edit(id,{filename:'../other.exe'})).status,400);
  assert.equal((await edit(id,{visible:'true'})).status,400);
  assert.equal((await edit(id,{visible:true,title:'Turbo',description:'文档编辑器',version:'2.4.1'})).status,200);
  assert.equal((await api('/api/resources?q=TuRbO&category='+encodeURIComponent('开发工具'))).body.resources.length,1);
  for (const q of ['开发 ＴＵＲＢＯ 2.4.1','editor mini','MiniEditor','文档 2.4.1']) {
    assert.deepEqual((await search(q)).map(x=>x.id),[id],q);
  }
  assert.deepEqual(await search('turbo 4.2'),[]);
  assert.equal((await api('/api/resources?q=turbo&category=Other')).body.resources.length,0);
  assert.equal((await api('/api/resources?q='+'a'.repeat(257))).status,400);
  assert.equal((await api('/api/resources?category=Other')).body.resources.length,0);
  await sync();
  await start();
  assert.equal((await api('/api/admin/session')).body.authenticated,false);
  const detail = await api('/api/resources/'+id);
  assert.equal(detail.body.title,'Turbo');
  assert(!detail.text.includes(root));
  await login();
  mock.failure = true;
  assert.equal((await sync()).status,502);
  assert.equal((await admin())[0].visible,true);
  mock.failure = false;
  mock.pages = [[{...file,size:901}]];
  await sync();
  assert.equal((await admin())[0].visible,false);
  mock.pages = [[]];
  assert.equal((await sync()).body.count,0);
  assert.deepEqual(await admin(),[]);
  assert(!state().includes(env.OPENLIST_TOKEN));
  assert(!state().includes(env.ADMIN_PASSWORD));
  await api('/api/admin/logout','POST');
  assert.equal((await sync()).status,401);
});

test('ordinary and shared GET, HEAD and Range issue only empty 302s; no upstream file request', async t => {
  const {publish,api,mock,edit,state} = await setup(t);
  const id = await publish();
  const share = await api('/api/resources/'+id+'/share','POST');
  assert.deepEqual(share.body,{url:origin+'/s/'+id});
  for (const kind of ['d','s']) {
    for (const method of ['GET','HEAD']) {
      const reply = await api('/'+kind+'/'+id,method,null,{Range:'bytes=0-4',Cookie:''});
      assert.equal(reply.status,302);
      assert.equal(reply.headers.location,url);
      assert.equal(reply.headers['content-length'],'0');
      assert.equal(reply.headers['cache-control'],'no-store');
      assert.equal(reply.headers['referrer-policy'],'no-referrer');
      assert.equal(reply.text,'');
    }
  }
  assert.equal(mock.calls.length,9);
  assert(!state().includes(url));
  await edit(id,{visible:false});
  assert.equal((await api('/s/'+id)).status,404);
  assert.equal(mock.calls.length,9);
});

test('missing, unsafe, expired, private, proxy, or header-bound links never redirect or expose secrets',async t => {
  const {publish,api,mock} = await setup(t);
  const id = await publish();
  const invalid = [
    {}, {url}, {url,header:{Cookie:['secret']}},{url,headers:{Referer:'required'},header:null},
    {url,header:{'User-Agent':'restricted'}},{url,header:{'X-Test':['yes']}},
    {url,header:{},expires_at:'2020-01-01T00:00:00Z'},
    ...['http://'+cdn+'/file','https://127.0.0.1/file','https://'+cdn+':8443/file','https://'+cdn+'.evil.test/file',
      'https://drive.vendor.test/p/file','https://'+cdn+'/p/private','https://'+cdn+'/d/file',
      'https://user@'+cdn+'/file',url+'#suffix',url+'&expires=1000000000',url+'%0a',''].map(value=>({url:value,header:null}))
  ];
  for (const [i,link] of invalid.entries()) {
    mock.link = link;
    const r = await api((i%2 ? '/s/' : '/d/')+id);
    assert.equal(r.status,502);
    assert.equal(r.headers.location,undefined);
    assert(!r.text.includes('secret') && !r.text.includes(cdn));
  }
  mock.link = {url,header:{}};
  mock.meta.size++;
  assert.equal((await api('/s/'+id)).status,502);
  mock.failure = true;
  const r = await api('/d/'+id,'GET',null,{Accept:'text/html'});
  assert.equal(r.status,502);
  assert.match(r.text,/下载暂不可用/);
  assert(!r.text.includes(env.OPENLIST_TOKEN));
});

test('fail closed on invalid host policies; incorrect root, arbitrary folders and unsafe paths forbidden',async t => {
  for (const DIRECT_HOSTS of ['', '*.vendor.test','drive.vendor.test','127.0.0.1', 'system.internal',cdn+','+cdn]) {
    const {publish,api,mock} = await setup(t,{DIRECT_HOSTS});
    const id = await publish();
    assert.equal((await api('/d/'+id)).status,503);
    assert.equal((await api('/s/'+id)).status,503);
    assert.equal(mock.calls.length,1);
  }
  for (const override of [{OPENLIST_ROOT:'/115网盘/CloudSite'},{OPENLIST_URL:'http://drive.vendor.test'},
    {OPENLIST_FOLDERS:'["开发工具/../other"]'},{OPENLIST_FOLDERS:'["DriveSpace"]'}])
    assert.throws(()=>createHub({...env,...override}));
  const {mock,api,sync,publish,admin} = await setup(t);
  await publish();
  mock.pages = [[{...file,name:'../unsafe.exe'}]];
  assert.equal((await sync()).status,502);
  assert.equal((await admin()).length,1);
  for (const path of ['/server.mjs','/.env','/../catalog.json','/%2e%2e/openlist.mjs','/d/%2fsecret'])
    assert.equal((await api(path)).status,404);
});

test('revocation while a driver lookup is in flight prevents issuing a 302', async t => {
  const {publish,api,edit,mock} = await setup(t);
  const id = await publish();
  const wait = Promise.withResolvers(), ready = Promise.withResolvers();
  mock.pending = () => {ready.resolve(); return wait.promise};
  const pending = api('/s/'+id);
  await ready.promise;
  await edit(id,{visible:false});
  wait.resolve();
  const reply = await pending;
  assert.equal(reply.status,404);
  assert(!reply.headers.location);
});

test('115-like signed URL with mandatory User-Agent is never issued, including shared HEAD and Range',async t => {
  const {mock,publish,api} = await setup(t);
  const id = await publish();
  mock.link = {url, Expiration:null, header:{'User-Agent':['sample-required-browser']},
    concurrency:0, content_length:0, part_size:0};
  for (const route of ['/d/','/s/']) {
    for (const method of ['GET','HEAD']) {
      for (const headers of [{}, {Range:'bytes=0-0', 'User-Agent':'sample-required-browser'}]) {
        const reply = await api(route+id, method, null, headers);
        assert.equal(reply.status,502);
        assert.equal(reply.headers.location,undefined);
        assert.equal(reply.headers['content-range'],undefined);
        assert.equal(reply.headers['cache-control'],'no-store');
        assert.equal(reply.headers['referrer-policy'],'no-referrer');
        if (method === 'GET') assert.deepEqual(reply.body,{error:'网盘暂未提供可用的直连地址，请稍后重试'});
        else assert.equal(reply.text,'');
      }
    }
  }
  assert.equal(mock.calls.length,17);
  mock.link = {url, header:{}, Expiration:1_000_000_000};
  assert.equal((await api('/d/'+id)).status,302); // local cache duration, not an absolute date
  mock.link.content_length = 200;
  assert.equal((await api('/d/'+id)).status,502);
});

test('auto-publish migrates existing drafts, and an explicit hide persists on rediscovery', async t => {
  const {mock,api,login,edit,admin,sync,start}=await setup(t,{CLOUDSITE_AUTO_PUBLISH:'true'});
  assert.equal((await login()).status,200);
  assert.deepEqual((await sync()).body,{count:1,visible:1,autoPublish:true});
  const [{id}]=await admin();
  assert.equal((await edit(id,{visible:false})).status,200);
  mock.pages=[[]];
  assert.deepEqual((await sync()).body,{count:0,visible:0,autoPublish:true});
  await start();
  assert.equal((await login()).status,200);
  mock.pages=[[file]];
  assert.deepEqual((await sync()).body,{count:1,visible:0,autoPublish:true});
  assert.equal((await api('/api/resources')).body.resources.length,0);
});

test('share page needs a published ID, not a download provider; never issues a link',async t => {
  for (const DIRECT_HOSTS of ['',cdn]) {
    const {api,publish,edit,mock}=await setup(t,{DIRECT_HOSTS});
    const id=await publish();
    const before=mock.calls.length;
    for (const suffix of ['','/']) {
      const path='/share/'+id+suffix;
      const page=await api(path,'GET',null,{Cookie:''});
      assert.equal(page.status,200);
      assert.match(page.headers['content-type'],/^text\/html/);
      assert.equal(page.headers['cache-control'],'no-store');
      assert.equal(page.headers.location,undefined);
      assert.match(page.text,/src="\/share\.js\?v=[a-f0-9]{16}"/);
      for (const hidden of [root,folder,cdn,url,env.OPENLIST_TOKEN]) assert(!page.text.includes(hidden));
      const head=await api(path,'HEAD');
      assert.equal(head.status,200);
      assert.equal(head.text,'');
    }
    assert.equal((await api('/share.js')).status,200);
    assert.equal((await api('/share.html')).status,404);
    assert.equal((await api('/share/'+id,'POST')).status,404);
    assert.equal((await api('/share/'+'0'.repeat(32))).status,404);
    assert.equal((await api('/share/not-an-id')).status,404);
    assert.equal((await api('/api/resources/'+id)).body.available,!!DIRECT_HOSTS);
    await edit(id,{visible:false});
    for (const method of ['GET','HEAD']) {
      const hidden=await api('/share/'+id,method);
      assert.equal(hidden.status,404);
      assert(!hidden.text.includes(file.name));
    }
    assert.equal(mock.calls.length,before);
  }
});

test('page embeds only visible data, escapes markup and versions public assets',async t=>{
  const {api,publish,edit}=await setup(t);
  const id=await publish();
  const description='</script><p>untrusted</p> $&';
  await edit(id,{description});
  const row=(await api('/api/resources/'+id)).body;
  for (const path of ['/','/resource/'+id,'/s/'+row.shareCode]) {
    const page=await api(path);
    assert.equal(page.headers['cache-control'],'no-store');
    assert(!page.text.includes('<p>untrusted</p>'));
    const data=JSON.parse(page.text.match(/<script id="initial" type="application\/json">([^<]*)<\/script>/)[1]);
    assert.deepEqual(data,path==='/'?{resources:[row]}:{resource:row});
    assert(!page.text.includes(folder));
    const js=page.text.match(/src="(\/common\.js\?v=[a-f0-9]{16})"/)[1];
    assert.match((await api(js)).headers['cache-control'],/immutable/);
  }
  assert.equal((await api('/common.js?v=old')).headers['cache-control'],'no-cache');
  assert.equal((await api('/api/admin/session')).headers['cache-control'],'no-store');
  await edit(id,{visible:false});
  assert.equal((await api('/api/resources')).body.resources.length,0);
  for (const path of ['/','/resource/'+id,'/s/'+row.shareCode]) {
    assert(!(await api(path)).text.includes('untrusted'));
  }
});

test('LAN downloads use a shared persistent limit and do not issue a HEAD redirect',async t=>{
  const key='ab'.repeat(32);
  const {api,publish,mock,start}=await setup(t,{CLOUDSITE_DOWNLOAD_LIMIT:'true',CLOUDSITE_PROXY_SECRET:key});
  const id=await publish();
  const req1={'X-CloudSite-Proxy-Secret':key,'X-CloudSite-Client-IP':'192.0.2.8'};
  const req2={'X-CloudSite-Proxy-Secret':key,'X-CloudSite-Client-IP':'192.0.2.9'};
  const before=mock.calls.length;
  assert.equal((await api('/d/'+id,'GET',null,{'X-CloudSite-Client-IP':'192.0.2.8'})).status,403);
  const head=await api('/d/'+id,'HEAD',null,req1);
  assert.equal(head.status,405);
  assert.equal(head.headers.location,undefined);
  assert.equal(mock.calls.length,before);
  for (const route of ['/d/','/s/','/d/']) assert.equal((await api(route+id,'GET',null,req1)).status,302);
  const counted=mock.calls.length;
  await start();
  const limited=await api('/s/'+id,'GET',null,req1);
  assert.equal(limited.status,429);
  assert.ok(Number(limited.headers['retry-after'])>0);
  assert.equal(limited.headers.location,undefined);
  assert.equal(mock.calls.length,counted);
  assert.equal((await api('/d/'+id,'GET',null,req2)).status,302);
});

test('stable short share aliases survive a service restart, and do not alter legacy downloads',async t=>{
  const {api,publish,edit,start,login}=await setup(t);
  const id=await publish();
  const info=(await api('/api/resources/'+id)).body;
  const code=info.shareCode;
  assert.match(code,/^[A-Za-z0-9_-]{8}$/);
  assert.equal((await api('/s/'+code)).status,200);
  assert.equal((await api('/s/'+code,'HEAD')).text,'');
  assert.equal((await api('/api/shares/'+code)).body.id,id);
  assert.equal((await api('/share/'+id)).status,200);
  assert.equal((await api('/s/'+id)).status,302);
  await start();
  assert.equal((await api('/api/resources/'+id)).body.shareCode,code);
  assert.equal((await api('/s/'+code)).status,200);
  assert.equal((await login()).status,200);
  assert.equal((await edit(id,{visible:false})).status,200);
  assert.equal((await api('/s/'+code)).status,404);
  assert.equal((await api('/api/shares/'+code)).status,404);
  assert.equal((await edit(id,{visible:true})).status,200);
  assert.equal((await api('/api/resources/'+id)).body.shareCode,code);
  assert.equal((await api('/s/'+code)).status,200);
});
