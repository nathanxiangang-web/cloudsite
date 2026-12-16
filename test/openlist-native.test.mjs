import {test} from 'node:test';
import assert from 'node:assert/strict';
import {openlist} from '../openlist.mjs';

const root='/115网盘/CloudSite/软件';
const folder='自定义';
const file={name:'演示 + 样本.exe',is_dir:false,size:318,modified:'2026-12-12T07:00:00Z'};
const nativeLocation='https://download.115cdn.net/files/example?test=synthetic';
const config={OPENLIST_URL:'https://pan.netioi.com',OPENLIST_ROOT:root,
  OPENLIST_ACCOUNT_BASE:'/115网盘/CloudSite',OPENLIST_RECURSIVE:'true',
  OPENLIST_NATIVE_302:'true',OPENLIST_TOKEN:'synthetic-read-only-token'};
function create(getResponse,extra={}) {
  const calls=[];
  const source=openlist(config,'http://127.0.0.1:8787',async(url,req)=>{
    calls.push({url,req});
    const p=new URL(url);
    if (p.pathname==='/api/fs/list') {
      const path=JSON.parse(req.body).path;
      return Response.json({code:200,data:{total:1,content:[path==='/软件'?{name:folder,is_dir:true}:file]}});
    }
    if (p.pathname==='/api/fs/get') {
      assert.equal(JSON.parse(req.body).path,'/软件/'+folder+'/'+file.name);
      assert.equal(req.headers.Authorization,config.OPENLIST_TOKEN);
      assert.equal(req.headers['User-Agent'],'CloudSite-Test/1.0');
      return Response.json({code:200,data:{...file,sign:'fake_file_signature:123456',...extra}});
    }
    assert.equal(decodeURIComponent(p.pathname),'/d'+root+'/'+folder+'/'+file.name);
    assert.equal(p.searchParams.get('sign'),'fake_file_signature:123456');
    assert.equal(req.headers.Authorization,undefined);
    assert.equal(req.redirect,'manual');
    assert.equal(req.headers.Range,'bytes=0-0');
    assert.equal(req.headers['User-Agent'],'CloudSite-Test/1.0');
    return getResponse();
  });
  return {source,calls};
}
test('native channel requests the OpenList signed endpoint, does not follow 302, never returns the OpenList signature',async()=>{
  const {source,calls}=create(()=>new Response('',{status:302,headers:{Location:nativeLocation}}));
  const [item]=await source.list();
  assert.equal(source.available,true);
  assert.equal(await source.resolve(item,'CloudSite-Test/1.0'),nativeLocation);
  assert.equal(calls.length,4);
  assert(!nativeLocation.includes('fake_file_signature'));
  await assert.rejects(source.resolve({...item,folder:'../部署包'}));
  assert.equal(calls.length,4);
});
test('native 115 reuses only a fresh direct URL for the exact requested file',async()=>{
  const direct=nativeLocation+'&t='+(Math.floor(Date.now()/1000)+1800);
  const {source,calls}=create(()=>assert.fail('redundant second request'),{raw_url:direct,header:''});
  const [item]=await source.list();
  assert.equal(await source.resolve(item,'CloudSite-Test/1.0'),direct);
  assert.equal(calls.length,3);
  await assert.rejects(source.resolve({...item,size:12},'CloudSite-Test/1.0'));
  await assert.rejects(source.resolve(item,'invalid\n'));
  for (const extra of [
    {raw_url:direct.replace('115cdn.net','115cdn.net.invalid')},
    {raw_url:direct.replace('https:','http:')},
    {raw_url:direct+'&sign=private'}, {raw_url:direct+'#fragment'},
    {raw_url:direct,header:{Cookie:'private'}},
    {raw_url:nativeLocation}, {raw_url:nativeLocation+'&t=1000000000'}
  ]) {
    const fallback=create(()=>new Response(null,{status:302,headers:{Location:nativeLocation}}),extra);
    const [record]=await fallback.source.list();
    assert.equal(await fallback.source.resolve(record,'CloudSite-Test/1.0'),nativeLocation);
    assert.equal(fallback.calls.length,4);
  }
});
test('native channel will not forward a proxy body or redirect outside approved 115 CDN',async()=>{
  for (const response of [
    ()=>new Response('not delivered',{status:200}),
    ()=>new Response('',{status:302,headers:{Location:'https://115cdn.net.example.invalid/else'}}),
    ()=>new Response('',{status:302,headers:{Location:'https://localhost/file'}}),
  ]) {
    const {source}=create(response);
    const [item]=await source.list();
    await assert.rejects(source.resolve(item,'CloudSite-Test/1.0'));
  }
});
