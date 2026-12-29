import {test} from 'node:test';
import assert from 'node:assert/strict';
import {openlist} from '../openlist.mjs';

const folder = name => ({name,is_dir:true});
const file = name => ({name,is_dir:false,size:3,modified:'2026-10-01T00:00:00Z'});
const config = {
  OPENLIST_URL:'https://source.example',
  OPENLIST_TOKEN:'test',
  OPENLIST_ROOT:'/115网盘/CloudSite/软件',
  OPENLIST_ACCOUNT_BASE:'/115网盘/CloudSite',
  OPENLIST_FOLDERS:'["游戏与娱乐"]',
  OPENLIST_RECURSIVE:'true',
};

test('scans only software subtree, follows appended children, and keeps all normal files as drafts', async () => {
  const calls=[];
  const contents={
    '/软件':[file('Readme'),folder('游戏与娱乐'),folder('自定义目录'),folder('.hidden')],
    '/软件/游戏与娱乐':[folder('深层')],
    '/软件/自定义目录':[file('sample.misc')],
    '/软件/游戏与娱乐/深层':[file('setup.exe'),file('.ignored')],
  };
  const source=openlist(config,'http://127.0.0.1:8787',async(url,req)=>{
    assert.equal(new URL(url).pathname,'/api/fs/list');
    const {path}=JSON.parse(req.body);
    assert.ok(Object.hasOwn(contents,path),path);
    calls.push(path);
    return Response.json({code:200,data:{total:contents[path].length,content:contents[path]}});
  });
  const rows=await source.list();
  assert.deepEqual(rows.map(r=>r.filename).sort(),['Readme','sample.misc','setup.exe']);
  assert.ok(rows.every(r=>r.visible===false && source.inScope(r)));
  assert.equal(calls.length,4);
  assert.equal(source.inScope({...rows[0],folder:'../部署包'}),false);
});

test('quick sync caches only confirmed empty leaves and full sync bypasses it',async t=>{
  const {mkdtempSync,rmSync}=await import('node:fs');
  const {tmpdir}=await import('node:os');
  const {join}=await import('node:path');
  const state=mkdtempSync(join(tmpdir(),'software-hub-empty-'));
  t.after(()=>rmSync(state,{recursive:true,force:true}));
  let newContents=[];
  let calls=[];
  const opts={...config,STATE_DIR:state,OPENLIST_EMPTY_CACHE_SECONDS:'600'};
  const reader=async (url, req)=>{
    const {path,refresh}=JSON.parse(req.body);
    assert.equal(refresh,false);
    calls.push(path);
    const content=path==='/软件'?[folder('empty')]:newContents;
    return Response.json({code:200,data:{total:content.length,content}});
  };
  const first=openlist(opts,'http://127.0.0.1:8787',reader);
  assert.equal((await first.list()).length,0);
  assert.deepEqual(calls,['/软件','/软件/empty']);
  newContents=[file('later.exe')];
  calls=[];
  const second=openlist(opts,'http://127.0.0.1:8787',reader);
  const stats={};
  assert.equal((await second.list({stats})).length,0);
  assert.deepEqual(calls,['/软件']);
  assert.equal(stats.emptyCacheHits,1);
  calls=[];
  assert.equal((await second.list({full:true}))[0].filename,'later.exe');
  assert.deepEqual(calls,['/软件','/软件/empty']);
  calls=[];
  assert.equal((await second.list())[0].filename,'later.exe');
  assert.deepEqual(calls,['/软件','/软件/empty']);
});

test('a transient failure retries only the affected page once and never retries permission errors',async()=>{
  const calls=[];
  let failure=503;
  const source=openlist(config,'http://127.0.0.1:8787',async(url,req)=>{
    const {page}=JSON.parse(req.body);
    calls.push(page);
    if (page===2 && failure) {
      const status=failure;
      if (status===503) failure=null;
      return new Response(null,{status});
    }
    return Response.json({code:200,data:{total:2,content:[file(page+'.exe')]}});
  });
  const stats={};
  assert.equal((await source.list({stats})).length,2);
  assert.deepEqual(calls,[1,2,2]);
  assert.equal(stats.requests,3);
  for (const status of [403,504]) {
    failure=status;
    calls.length=0;
    await assert.rejects(source.list());
    assert.deepEqual(calls,status===403?[1,2]:[1,2,2]);
  }
});
