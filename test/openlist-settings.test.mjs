import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {openlist,normalizeSettings} from '../openlist.mjs';

const site = 'https://site.example';
const form = {url:'https://drive.example',username:'reader',password:'fixture',root:'/软件',accountBase:'/网盘'};
const file = {name:"示例 #1 + ('?').exe",is_dir:false,size:42,modified:'2026-01-02T00:00:00Z'};
const sign = 'fixture+/=:123';
const ok = data => Response.json({code:200,data});
const digest = text => createHash('sha256').update(text).digest('hex');

test('the form normalizes fields, hashes the entered secret, and reuses it only for the same login',()=>{
  const saved = normalizeSettings({...form,url:'https://DRIVE.example:443/',username:' reader ',
    root:'/软件/',accountBase:'/网盘/',testOnly:true});
  assert.deepEqual(saved,{...form,password:digest('fixture-https://github.com/alist-org/alist')});
  const changed = normalizeSettings({...form,root:'/',accountBase:'/',password:''},saved);
  assert.deepEqual(changed,{...saved,root:'/',accountBase:''});
  for (const previous of [null,{...saved,password:'invalid'},{...saved,url:'https://other.example'},
    {...saved,username:'someone'}])
    assert.throws(()=>normalizeSettings({...form,password:''},previous),{message:'password'});
  assert.throws(()=>normalizeSettings({...form,legacyScope:true}),{message:'settings'});
  assert.throws(()=>openlist({},site,undefined,form),{message:'settings'});
});

test('invalid origins and ambiguous mapping paths are rejected before sending a request',()=>{
  for (const url of ['http://drive.example','https://me:pwd@drive.example','https://drive.example/?',
    'https://drive.example/#','https://drive.example/a/..','https://drive.example/./','https://drive..example',
    'https://drive.example:65536','https://localhost','https://127.0.0.1','https://169.254.1.1',
    'https://[::1]','https://[::ffff:127.0.0.1]','https://0x7f000001','https://drive.example\\user','https://drive.example\n'])
    assert.throws(()=>normalizeSettings({...form,url}),{message:'settings'});
  for (const path of ['relative','//','/a//b','/../b','/a/.','/a\\b','/a%2Fb','/.secret','/a\nb','/'+ 'x'.repeat(513)])
    for (const key of ['root','accountBase'])
      assert.throws(()=>normalizeSettings({...form,[key]:path}),{message:'settings'});
  for (const invalid of [{root:''},{root:null},{username:' '},{username:'a'.repeat(257)},{password:'a'.repeat(1025)}])
    assert.throws(()=>normalizeSettings({...form,...invalid}),{message:'settings'});
  assert.throws(()=>openlist({},site,undefined,normalizeSettings({...form,url:site})),{message:'settings'});
});

test('probe distinguishes login failures from inaccessible or malformed directories',async()=>{
  const saved = normalizeSettings(form);
  for (const answer of [Response.json({code:401}),new Response('',{status:403}),ok({token:''}),ok({token:'bad\nvalue'})]) {
    const source = openlist({},site,async()=>answer,saved);
    await assert.rejects(source.probe(),{message:'login'});
  }
  for (const answer of [Response.json({code:403}),ok({}),ok({total:1,content:null}),ok({total:0,content:[file]}),
    ok({total:-1,content:[]}),ok({total:1,content:[]}),ok({total:1,content:'invalid'}),ok({total:1,content:[null]})]) {
    const source = openlist({},site,async url=>url.endsWith('/hash')?ok({token:'session'}):answer,saved);
    await assert.rejects(source.probe(),{message:'directory'});
  }
  const empty = openlist({},site,async url=>url.endsWith('/hash')?ok({token:'session'}):ok({total:0,content:null}),saved);
  assert.deepEqual(await empty.probe(),{total:0});
});

test('detects the account root separately from the visible mapping and reports sync counts',async()=>{
  const saved=normalizeSettings({...form,root:'/',accountBase:''});
  const source=openlist({},site,async(url,options)=>{
    if (url.endsWith('/hash')) return ok({token:'session'});
    assert.equal(options.headers.Authorization,'session');
    if (url.endsWith('/me')) {
      assert.equal(options.method,'GET');
      return ok({base_path:'/存储/站点/'});
    }
    assert.equal(JSON.parse(options.body).path,'/');
    return ok({total:1,content:[file]});
  },saved);
  assert.deepEqual(await source.probe(true),{total:1,accountBase:'/存储/站点'});
  const updates=[];
  await source.list({onProgress:data=>updates.push(data)});
  assert.deepEqual(updates,[{directories:1,discovered:1,files:1}]);
});

test('custom sources ignore old credentials, scan recursively and issue only a signed same-origin /d/ URL',async()=>{
  const env = {OPENLIST_TOKEN:'old-token',OPENLIST_LOGIN_FILE:'not-a-real-file',OPENLIST_FOLDERS:'invalid',
    OPENLIST_NATIVE_302:'true',OPENLIST_RECURSIVE:'false'};
  const saved = normalizeSettings(form);
  const calls = [];
  let meta = {...file,sign,raw_url:'https://other.example/private'};
  const source = openlist(env,site,async(url,options)=>{
    assert.equal(options.redirect,'error');
    assert.equal(options.method,'POST');
    assert.equal(new URL(url).origin,form.url);
    const body = JSON.parse(options.body);
    calls.push(body.path);
    if (url.endsWith('/api/auth/login/hash')) {
      assert.equal(options.headers.Authorization,undefined);
      assert.deepEqual(body,{username:form.username,password:saved.password});
      return ok({token:'new-session'});
    }
    assert.equal(options.headers.Authorization,'new-session');
    if (url.endsWith('/api/fs/list')) {
      assert.equal(body.page,1);
      return ok({total:1,content:[body.path==='/软件'?{name:'任意',is_dir:true}:file]});
    }
    assert.equal(url,form.url+'/api/fs/get');
    assert.equal(body.path,'/软件/任意/'+file.name);
    return ok(meta);
  },saved);
  saved.username = 'changed-after-construction';
  assert.equal(source.useNative302,false);
  assert.deepEqual(await source.probe(),{total:1});
  assert.deepEqual(calls,[undefined,'/软件']);
  const [item] = await source.list();
  const result = new URL(await source.resolve(item));
  assert.equal(result.origin,form.url);
  assert.equal(decodeURIComponent(result.pathname),'/d/网盘/软件/任意/'+file.name);
  assert.equal(result.hash,'');
  assert.deepEqual([...result.searchParams],[['sign',sign]]);
  assert.deepEqual(calls,[undefined,'/软件','/软件','/软件/任意','/软件/任意/'+file.name]);
  const invalidMetadata = [{sign:''},{sign:'bad&sign'},{sign:'new-session'},{sign:saved.password},
    {size:43},{name:'other'},{modified:'changed'},{is_dir:true}];
  for (const invalid of invalidMetadata) {
    meta = {...file,sign,...invalid};
    await assert.rejects(source.resolve(item));
  }
  await assert.rejects(source.resolve({...item,folder:'../private'}));
  assert.equal(calls.length,5+invalidMetadata.length);
});

test('root mappings join paths once and only the exact configured 115 origin may use native delivery',async()=>{
  const pan = 'https://pan.netioi.com';
  for (const [url,accountBase,enabled] of [[pan,'',false],[pan,'/115网盘/软件',true],[pan,'/网盘',true],[pan+':8443','',true],
    ['https://192.168.1.3:8443','/网盘',true]]) {
    const settings = normalizeSettings({...form,url,accountBase,root:'/'});
    const native = enabled && url===pan && accountBase.startsWith('/115网盘/');
    const direct = 'https://files.115cdn.net/example?t='+(Math.floor(Date.now()/1000)+1200);
    const source = openlist({OPENLIST_NATIVE_302:String(enabled)},site,async(path,options)=>{
      const body = JSON.parse(options.body);
      if (path.endsWith('/hash')) return ok({token:'session'});
      if (path.endsWith('/list')) {
        assert.equal(body.path,'/');
        return ok({total:1,content:[file]});
      }
      assert.equal(path,url+'/api/fs/get');
      assert.equal(body.path,'/'+file.name);
      return ok({...file,sign,raw_url:direct});
    },settings);
    const [item] = await source.list();
    const result = await source.resolve(item,'Test Browser');
    assert.equal(source.useNative302,native);
    if (native) assert.equal(result,direct);
    else assert.equal(decodeURIComponent(new URL(result).pathname),'/d'+accountBase+'/'+file.name);
  }
});

test('new scopes isolate account names and mappings, trusted migrations retain prior identifiers',()=>{
  const url = 'https://pan.netioi.com';
  const root = '/115网盘/CloudSite/软件';
  const saved = normalizeSettings({...form,url,accountBase:'/115网盘/CloudSite'});
  const scope = settings => openlist({},site,undefined,settings).scope;
  const original = openlist({OPENLIST_URL:url,OPENLIST_ROOT:root,OPENLIST_TOKEN:'old'},site).scope;
  assert.equal(scope(saved),digest(JSON.stringify([url+'/',root,saved.username,saved.accountBase])));
  assert.notEqual(scope(saved),scope({...saved,username:'other'}));
  assert.notEqual(scope(saved),scope({...saved,accountBase:'',root}));
  assert.notEqual(scope(saved),original);
  assert.equal(scope({...saved,legacyScope:true}),original);
});
