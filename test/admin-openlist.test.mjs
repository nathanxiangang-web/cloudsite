import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync} from 'node:fs';
import {request} from 'node:http';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {createHub} from '../server.mjs';

const connection={url:'https://drive.example.com',username:'private-reader',root:'/软件',accountBase:''};
const input={...connection,password:'test-drive-password'};
const adminPassword='local-admin-password';
const token='mock-upstream-session';
const diagnostic='private-upstream-detail';
const digest=password=>createHash('sha256').update(password+'-https://github.com/alist-org/alist').digest('hex');
const file={name:'Editor.exe',is_dir:false,size:3456,modified:'2026-11-14T07:00:00Z'};
const optionsPath='/api/admin/openlist';
const resourcesPath='/api/admin/resources';

async function fixture(t,env={}) {
  const dir=mkdtempSync(join(tmpdir(),'cloudsite-settings-'));
  const settingsFile=join(dir,'openlist-settings.json');
  const mock={calls:[],logins:[],paths:[],failDirectory:false,wait:null};
  async function provider(url,options) {
    mock.calls.push(url);
    assert.equal(options.redirect,'error');
    if (url===connection.url+'/api/me') {
      assert.equal(options.method,'GET');
      assert.equal(options.headers.Authorization,token);
      return Response.json({code:200,data:{base_path:'/drive'}});
    }
    assert.equal(options.method,'POST');
    const body=JSON.parse(options.body);
    if (url===(env.OPENLIST_URL || connection.url)+'/api/auth/login/hash') {
      mock.logins.push(body);
      assert.equal(options.headers.Authorization,undefined);
      if (body.password!==digest(input.password) || body.username!==connection.username)
        return Response.json({code:401,message:diagnostic});
      return Response.json({code:200,data:{token}});
    }
    assert.ok(url.endsWith('/api/fs/list'));
    assert.equal(options.headers.Authorization,token);
    mock.paths.push(body.path);
    const wait=mock.wait;
    mock.wait=null;
    if (wait) await wait();
    if (mock.failDirectory || body.path===mock.denied) return Response.json({code:403,message:diagnostic});
    if (mock.entries) {
      const content=mock.entries[body.path] ?? [];
      return Response.json({code:200,data:{total:content.length,content}});
    }
    // Both mappings contain the very same filename and metadata.
    return Response.json({code:200,data:{total:1,content:[file]}});
  }
  let server, cookie='';
  const close=async()=>{if (server?.listening) await new Promise(done=>server.close(done));};
  t.after(async()=>{await close(); rmSync(dir,{recursive:true,force:true});});
  async function restart() {
    await close();
    server=createHub({STATE_DIR:dir,ADMIN_PASSWORD:adminPassword,CLOUDSITE_AUTO_PUBLISH:'true',...env},provider).server;
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
  }
  await restart();
  async function api(path,method='GET',data,origin='http://127.0.0.1:8787') {
    const req=request({host:'127.0.0.1',port:server.address().port,path,method,headers:{
      Host:'127.0.0.1:8787',Origin:origin,Cookie:cookie,'Content-Type':'application/json'
    }});
    req.end(data===undefined ? undefined : JSON.stringify(data));
    const [res]=await once(req,'response');
    if (res.headers['set-cookie']) cookie=res.headers['set-cookie'][0].split(';')[0];
    const chunks=[];
    for await (const chunk of res) chunks.push(chunk);
    const text=Buffer.concat(chunks).toString();
    const response=JSON.stringify(res.headers)+text;
    const secrets=[input.password,digest(input.password),adminPassword,token,diagnostic];
    if (data?.password) secrets.push(data.password,digest(data.password));
    if (!path.startsWith('/api/admin/')) secrets.push(connection.username,connection.url);
    for (const secret of secrets) assert.ok(!response.includes(secret),method+' '+path+' exposed private data');
    return {status:res.statusCode,body:res.headers['content-type']?.startsWith('application/json') ? JSON.parse(text) : text};
  }
  const login=async()=>assert.equal((await api('/api/admin/login','POST',{password:adminPassword})).status,200);
  const configure=(overrides={})=>api(optionsPath,'POST',{...input,...overrides});
  const sync=()=>api('/api/admin/sync','POST');
  const catalog=async()=> (await api('/api/resources')).body.resources;
  const saved=()=>readFileSync(settingsFile,'utf8');
  async function publish() {
    await login();
    assert.equal((await configure()).status,200);
    assert.equal((await sync()).body.visible,1);
    return (await catalog())[0];
  }
  return {mock,api,login,configure,sync,catalog,saved,settingsFile,publish,restart};
}

test('unconfigured hub starts empty and restricts setup to authenticated same-origin requests',async t=>{
  const {mock,api,login,configure,sync,catalog,settingsFile}=await fixture(t);
  assert.deepEqual(await catalog(),[]);
  for (const path of ['/','/index.html','/admin']) {
    const page=await api(path);
    assert.equal(page.status,200);
    assert.match(page.body,/"firstRun":true/);
    assert.match(page.body,/id="login"/);
  }
  assert.equal((await api(resourcesPath)).status,401);
  assert.equal((await api('/api/admin/sync')).status,401);
  assert.equal((await configure()).status,401);
  await login();
  const {setup}= (await api(resourcesPath)).body;
  assert.equal(setup.configured,false);
  assert.equal(setup.synced,false);
  assert.equal(setup.connection,null);
  assert.equal((await sync()).status,409);
  assert.equal((await api(optionsPath,'POST',input,'https://other.example')).status,403);
  assert.equal((await configure({password:''})).status,400);
  assert.equal(mock.calls.length,0);
  assert.equal(existsSync(settingsFile),false);
});

test('probe does not save, verified setup persists privately and can log in again after restart',async t=>{
  const {mock,api,login,configure,sync,catalog,saved,settingsFile,restart}=await fixture(t);
  await login();
  assert.deepEqual(await configure({testOnly:true}),{status:200,body:{total:1}});
  assert.deepEqual(mock.logins,[{username:connection.username,password:digest(input.password)}]);
  assert.deepEqual(mock.paths,[connection.root]);
  assert.equal(existsSync(settingsFile),false);
  assert.equal((await api(resourcesPath)).body.setup.configured,false);
  const result=await configure();
  assert.equal(result.status,200);
  assert.deepEqual(result.body.setup.connection,connection);
  assert.equal(result.body.setup.configured,true);
  assert.equal(result.body.setup.synced,false);
  assert.equal(statSync(settingsFile).mode&0o777,0o600);
  assert.equal(JSON.parse(saved()).password,digest(input.password));
  for (const secret of [input.password,adminPassword,token]) assert.ok(!saved().includes(secret));
  assert.deepEqual(await catalog(),[]);
  assert.equal((await sync()).body.visible,1);
  const [first]=await catalog();
  assert.equal(first.filename,file.name);
  const logins=mock.logins.length;
  await restart();
  assert.equal((await api(resourcesPath)).status,401);
  assert.deepEqual(await catalog(),[first]);
  await login();
  const {setup}=(await api(resourcesPath)).body;
  assert.equal(setup.synced,true);
  assert.deepEqual(setup.connection,connection);
  assert.equal((await sync()).body.visible,1);
  assert.equal(mock.logins.length,logins+1);
});

test('failed login, denied directories and test-only changes leave live and saved settings intact',async t=>{
  const {mock,api,configure,publish,catalog,saved}=await fixture(t);
  const first=await publish(), before=saved();
  const bad=await configure({password:'wrong-upstream-password'});
  assert.equal(bad.status,502);
  assert.match(bad.body.error,/登录/);
  assert.equal(mock.logins.at(-1).password,digest('wrong-upstream-password'));
  assert.equal(saved(),before);
  mock.failDirectory=true;
  const denied=await configure({password:'',root:'/受限'});
  assert.equal(denied.status,502);
  assert.match(denied.body.error,/目录/);
  assert.equal(mock.paths.at(-1),'/受限');
  mock.failDirectory=false;
  assert.equal((await configure({password:'',root:'/备份',testOnly:true})).status,200);
  const calls=mock.calls.length;
  for (const change of [{url:'https://other.example.com'},{username:'different-reader'}]) {
    assert.equal((await configure({...change,password:''})).status,400);
  }
  assert.equal(mock.calls.length,calls);
  assert.equal(saved(),before);
  assert.deepEqual((await api(resourcesPath)).body.setup.connection,connection);
  assert.deepEqual(await catalog(),[first]);
});

test('switching mappings isolates identical names, edits and short links, then restores the original index',async t=>{
  const {api,configure,publish,catalog}=await fixture(t);
  const {id,shareCode}=await publish();
  assert.equal((await api(resourcesPath+'/'+id,'PATCH',{title:'Manually edited'})).status,200);
  const original=await catalog();
  assert.equal(original[0].title,'Manually edited');
  assert.equal((await api('/s/'+shareCode)).status,200);
  const changed=await configure({root:'/备份',password:''});
  assert.equal(changed.status,200);
  assert.equal(changed.body.setup.synced,true);
  assert.equal(changed.body.result.visible,1);
  const [other]=await catalog();
  assert.notEqual(other.id,id);
  assert.notEqual(other.shareCode,shareCode);
  assert.notEqual(other.title,original[0].title);
  for (const path of ['/api/resources/'+id,'/api/shares/'+shareCode,'/s/'+shareCode,'/share/'+id,'/d/'+id,'/s/'+id])
    assert.equal((await api(path)).status,404,path);
  assert.equal((await configure({password:''})).body.setup.synced,true);
  assert.deepEqual(await catalog(),original);
  assert.equal((await api('/api/shares/'+shareCode)).body.id,id);
  assert.equal((await api('/s/'+other.shareCode)).status,404);
});

test('configuration and sync exclude conflicting writes, and logout cancels an in-flight save',async t=>{
  const {mock,api,configure,sync,publish,saved}=await fixture(t);
  const {id}=await publish(), before=saved();
  for (const start of [sync,()=>configure({root:'/备份'})]) {
    const entered=Promise.withResolvers(), release=Promise.withResolvers();
    mock.wait=()=>{entered.resolve(); return release.promise;};
    const pending=start();
    try {
      assert.equal(await Promise.race([entered.promise,pending]),undefined);
      assert.equal((await api('/api/admin/sync')).body.syncing,start===sync);
      assert.equal((await configure()).status,409);
      assert.equal((await sync()).status,409);
      assert.equal((await api(resourcesPath+'/'+id,'PATCH',{visible:false})).status,409);
      if (start!==sync) assert.equal((await api('/api/admin/logout','POST')).status,200);
    } finally {release.resolve();}
    assert.equal((await pending).status,start===sync ? 200 : 401);
  }
  assert.equal(saved(),before);
});

test('guided setup previews folders privately, syncs once and keeps publication preferences after restart', async t=>{
  const {login,configure,mock,api,catalog,restart,settingsFile,saved}=await fixture(t);
  await login();
  const folder=name=>({name,is_dir:true});
  mock.entries={'/':[folder('工具'),folder('.private'),file],'/工具':[file,{...file,name:'说明.MD'}]};
  const options={root:'/',detectBase:true,autoPublish:false,skipMarkdown:true};
  const preview=await configure({...options,testOnly:true,preview:true});
  assert.deepEqual(preview.body,{total:3,accountBase:'/drive',root:'/',folders:['/工具'],more:false});
  assert.equal(existsSync(settingsFile),false);
  const savedSetup=await configure({...options,root:'/工具',sync:true});
  assert.equal(savedSetup.body.setup.synced,true);
  assert.deepEqual(savedSetup.body.result,{count:1,skipped:1});
  assert.equal(JSON.parse(saved()).accountBase,'/drive');
  assert.deepEqual(await catalog(),[]);
  await restart();
  assert.doesNotMatch((await api('/')).body,/firstRun|\/admin/);
  assert.equal((await api(resourcesPath)).status,401);
  await login();
  const {setup,resources}= (await api(resourcesPath)).body;
  assert.equal(setup.autoPublish,false);
  assert.equal(resources.length,1);
  const updated=await configure({...options,root:'/工具',password:'',autoPublish:true,sync:true,mappingId:setup.mappingId});
  assert.equal(updated.body.result,null,'no rescan on same mapping');
  assert.equal((await api(resourcesPath+'/'+resources[0].id+'?mapping='+setup.mappingId,'PATCH',{visible:true})).status,409);
  assert.equal((await configure({...options,mappingId:setup.mappingId})).status,409);
  assert.deepEqual(await catalog(),[]);
  assert.equal((await api('/api/admin/sync','POST')).body.visible,1);
  assert.equal((await catalog())[0].filename,file.name);
});

test('a failing recursive switch leaves the old settings, edits and short links live', async t=>{
  const {api,publish,mock,configure,saved,catalog,restart}=await fixture(t);
  const {shareCode,id}=await publish();
  await api(resourcesPath+'/'+id,'PATCH',{title:'Keep me'});
  const before=saved(), original=await catalog();
  mock.entries={'/new':[{name:'blocked',is_dir:true},file]};
  mock.denied='/new/blocked';
  const result=await configure({root:'/new'});
  assert.equal(result.status,502);
  assert.ok(mock.paths.includes(mock.denied));
  assert.equal(saved(),before);
  assert.deepEqual(await catalog(),original);
  await restart();
  assert.deepEqual(await catalog(),original);
  assert.equal((await api('/api/shares/'+shareCode)).body.title,'Keep me');
});

test('legacy login migrates in place and preserves catalog, edits and aliases without its file', async t=>{
  const dir=mkdtempSync(join(tmpdir(),'cloudsite-legacy-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const path=join(dir,'login.json');
  writeFileSync(path,JSON.stringify({username:input.username,password:digest(input.password)}));
  const legacy={OPENLIST_URL:'https://pan.netioi.com',OPENLIST_LOGIN_FILE:path,OPENLIST_TOKEN:token,OPENLIST_NATIVE_302:'true',
    OPENLIST_ACCOUNT_BASE:'/115网盘/CloudSite',OPENLIST_ROOT:'/115网盘/CloudSite/软件',OPENLIST_RECURSIVE:'true'};
  const {api,login,sync,configure,catalog,restart}=await fixture(t,legacy);
  assert.doesNotMatch((await api('/')).body,/firstRun/);
  await login();
  await sync();
  const [{id}]=await catalog();
  await api(resourcesPath+'/'+id,'PATCH',{title:'Legacy title'});
  const old=await catalog();
  const {connection}= (await api(resourcesPath)).body.setup;
  assert.equal((await configure({...connection,password:'',sync:true})).status,200);
  rmSync(path);
  await restart();
  assert.deepEqual(await catalog(),old);
  assert.equal((await api('/api/shares/'+old[0].shareCode)).body.title,'Legacy title');
});

test('software-only sync keeps private images and documents out of the index, even with automatic publication',async t=>{
  const {login,configure,mock,catalog,settingsFile,restart}=await fixture(t);
  await login();
  mock.entries={'/软件':['app.EXE','os.img','update.msu','readme.md','personal.jpg','photo.PNG'].map(name=>({...file,name}))};
  const {body}=await configure({softwareOnly:true,sync:true});
  assert.equal(body.result.visible,3);
  assert.equal(body.result.skipped,3);
  assert.equal(body.setup.connection.softwareOnly,true);
  await restart();
  assert.deepEqual((await catalog()).map(r=>r.filename),['app.EXE','os.img','update.msu']);
  const dir=dirname(settingsFile);
  const raw=readFileSync(join(dir,readdirSync(dir).find(s=>s.startsWith('catalog-'))),'utf8');
  assert.doesNotMatch(raw,/personal|readme|photo/);
});
