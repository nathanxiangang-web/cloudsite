import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,chmodSync,lstatSync,symlinkSync,writeFileSync} from 'node:fs';
import {fork} from 'node:child_process';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {DatabaseSync} from 'node:sqlite';
import {
  DOWNLOAD_LIMIT, DOWNLOAD_WINDOW_MS, normalizeDownloadClientIp, openDownloadLimiter,
} from '../download-limiter.mjs';

const A='192.0.2.10';
const B='2001:db8::2';
const time=1_000_000;
function state(t) {
  const p=mkdtempSync(join(tmpdir(),'cloudsite-limiter-test-'));
  t.after(() => rmSync(p,{recursive:true,force:true}));
  return p;
}
const yes=(remaining) => ({allowed:true,remaining,retryAfterSeconds:null});
const no=(retryAfterSeconds) => ({allowed:false,remaining:0,retryAfterSeconds});

test('any eligible GET shares three requests over a rolling minute; other IPs stay independent',t=>{
  const location=state(t);
  let ms=time;
  const limiter=openDownloadLimiter(location,{clock:()=>ms});
  try {
    assert.equal(DOWNLOAD_LIMIT,3);
    assert.equal(DOWNLOAD_WINDOW_MS,60_000);
    assert.deepEqual(limiter.take(A),yes(2)); // /d/a
    ms=time+10_000;
    assert.deepEqual(limiter.take(A),yes(1)); // /s/b
    ms=time+30_000;
    assert.deepEqual(limiter.take(A),yes(0)); // /official/c
    assert.deepEqual(limiter.take(A),no(30));
    assert.deepEqual(limiter.take(B),yes(2));
    ms=time+59_001;
    assert.deepEqual(limiter.take(A),no(1));
    ms=time+60_000;
    assert.deepEqual(limiter.take(A),yes(0));
    assert.deepEqual(limiter.take(A),no(10));
    ms=time+70_000;
    assert.deepEqual(limiter.take(A),yes(0));
    assert.deepEqual(limiter.take(A),no(20));
  } finally {limiter.close();}
});

test('different wire representations of the same IP share the same bucket',t=>{
  const limiter=openDownloadLimiter(state(t),{clock:()=>time});
  try {
    assert.equal(normalizeDownloadClientIp('2001:0db8:0000:0000:0000:0000:0000:0002'),B);
    assert.equal(normalizeDownloadClientIp('::FFFF:c000:020a'),A);
    assert.deepEqual(limiter.take('::ffff:192.0.2.10'),yes(2));
    assert.deepEqual(limiter.take('::FFFF:c000:020a'),yes(1));
    assert.deepEqual(limiter.take(A),yes(0));
    assert.deepEqual(limiter.take(A),no(60));
    assert.deepEqual(limiter.take('2001:DB8:0:0:0::2'),yes(2));
    assert.deepEqual(limiter.take(B),yes(1));
    for(const value of ['',' 192.0.2.10','192.0.2.10:80','192.0.2.10, 198.51.100.1',
                        'fe80::1%lan','192.000.002.010','[2001:db8::2]',null,{},42]) {
      assert.throws(()=>limiter.take(value),/Verified client IP required/);
    }
  } finally {limiter.close();}
});

test('reopening preserves the limit; cleanup is by event time and denied requests add no row',t=>{
  const location=state(t);
  const dbFile=join(location,'download-rate.sqlite3');
  let ms=time;
  let limiter=openDownloadLimiter(location,{clock:()=>ms});
  try {
    for(let i=0;i<3;i++) assert.equal(limiter.take(A).allowed,true);
  } finally {limiter.close();}
  ms+=10_000;
  limiter=openDownloadLimiter(location,{clock:()=>ms});
  try {
    assert.deepEqual(limiter.take(A),no(50));
    assert.deepEqual(limiter.take(A),no(50));
    assert.deepEqual(limiter.take(B),yes(2));
    ms=time+59_999;
    assert.equal(limiter.pruneExpired(),0);
    ms++;
    assert.equal(limiter.pruneExpired(),3);
    assert.deepEqual(limiter.take(A),yes(2));
    const db=new DatabaseSync(dbFile,{readOnly:true});
    try {
      const rows=db.prepare('SELECT client_ip, at_ms FROM download_rate_events ORDER BY at_ms').all();
      assert.deepEqual(rows.map(x=>[x.client_ip,x.at_ms]),[[B,time+10_000],[A,time+60_000]]);
    } finally {db.close();}
  } finally {limiter.close();}
});

test('private directory/database, safe file permissions, rejects file symlinks',t=>{
  const location=state(t);
  const tmp=state(t);
  chmodSync(location,0o750);
  assert.throws(()=>openDownloadLimiter(location),/state directory/);
  chmodSync(location,0o700);
  const limiter=openDownloadLimiter(location);
  limiter.close();
  const f=join(location,'download-rate.sqlite3');
  assert.equal(lstatSync(f).mode & 0o777,0o600);
  chmodSync(f,0o644);
  assert.throws(()=>openDownloadLimiter(location),/private regular file/);
  const redirect=join(tmp,'out-of-db.txt');
  writeFileSync(redirect,'fixture',{mode:0o600});
  const elsewhere=state(t);
  symlinkSync(redirect,join(elsewhere,'download-rate.sqlite3'));
  assert.throws(()=>openDownloadLimiter(elsewhere),/private regular file/);
});

test('an accounting error rolls back cleanly and never grants an implied download',t=>{
  const location=state(t);
  let ms=NaN;
  const limiter=openDownloadLimiter(location,{clock:()=>ms});
  try {
    assert.throws(()=>limiter.take(A),/Invalid limiter timestamp/);
    ms=time;
    assert.deepEqual(limiter.take(A),yes(2));
  } finally {limiter.close();}
});

test('independent processes cannot issue more than three permits for one IP', {timeout:15_000}, async t=>{
  const location=state(t);
  const db=openDownloadLimiter(location,{clock:()=>time});
  const script=new URL('./download-limiter-worker.mjs',import.meta.url);
  const children=Array.from({length:9},() => fork(script,[location],{
    env:{PATH:process.env.PATH || ''},
    execArgv:[],stdio:['ignore','ignore','inherit','ipc'],
  }));
  t.after(()=>{
    db.close();
    for(const child of children) if (child.exitCode===null && child.signalCode===null) child.kill();
  });
  const untilMessage=(child,isExpected)=>new Promise((ok,fail)=>{
    child.on('message',msg=>{if(isExpected(msg)) ok(msg);});
    child.once('error',fail);
    child.once('exit',status=>fail(new Error('Worker exited before expected message: '+status)));
  });
  const finished=children.map(child=>new Promise(ok=>child.once('exit',ok)));
  await Promise.all(children.map(child=>untilMessage(child,msg=>msg==='ready')));
  const permits=children.map(child=>untilMessage(child,msg=>msg && typeof msg.allowed==='boolean'));
  for(const child of children) child.send('go');
  const results=await Promise.all(permits);
  assert.equal(results.filter(x=>x.allowed).length,3);
  assert.deepEqual(results.filter(x=>x.allowed).map(x=>x.remaining).sort(),[0,1,2]);
  assert.equal(results.filter(x=>!x.allowed).length,6);
  for(const denial of results.filter(x=>!x.allowed)) assert.deepEqual(denial,no(60));
  assert.deepEqual(await Promise.all(finished),Array(9).fill(0));
  assert.deepEqual(db.take(A),no(60));
});
