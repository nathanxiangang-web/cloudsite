import {test} from 'node:test';
import assert from 'node:assert/strict';
import {searchResources} from '../public/search.js';

const search = (rows,q) => searchResources(rows,q).map(r=>r.title);
const titles = (...names) => names.map(title=>({title}));

test('matches every term independently across exposed fields in any order',()=>{
  const rows=[{title:'Turbo',filename:'Mini Editor v2.4.exe',category:'开发工具',
    version:'2.4.1',description:'文档编辑器',folder:'私有路径',id:'internal'}];
  for (const q of ['开发 ＴＵＲＢＯ 2.4.1','editor mini','MiniEditor','mini-editor.exe',
    '文档 v2.4.1','Ｔｕｒｂｏ＿ＥＸＥ','Turbo Turbo  开发']) {
    assert.deepEqual(search(rows,q),['Turbo'],q);
  }
  for (const q of ['turbo 图片','私有路径','internal','...','- _','###']) {
    assert.deepEqual(search(rows,q),[],q);
  }
});

test('software aliases cover real installer names without matching unrelated abbreviations',()=>{
  const rows = titles('Jianying_21697485242018_installer','ChromeSetup','Firefox Setup 84.0',
    'MicrosoftEdgeSetup','РotРlayer 1.7.22581 x64 mod','PS2024(64bit)','PS插件','Pr2025v25.5(64bit)',
    'DiskGenius-Pro','WinFSP','Apps','FoxmailSetup');
  for (const [q,n] of [['剪映',0],['谷歌浏览器',1],['谷歌',1],['火狐浏览器',2],['edge浏览器',3],
    ['PotPlayer',4],['Photoshop 2024',5],['ＰＳ２０２４',5],['PS 插件',6],['pr',7]]) {
    assert.deepEqual(search(rows,q),[rows[n].title],q);
  }
  assert.deepEqual(search(rows,'浏览器'),rows.slice(1,4).map(r=>r.title));
  assert.deepEqual(search(rows,'ps'),['PS2024(64bit)','PS插件']);
  assert.deepEqual(search(rows,'Adobe Photoshop'),['PS2024(64bit)','PS插件']);
  assert.deepEqual(search(titles('火狐浏览器','剪映专业版'),'jianying'),['剪映专业版']);
  assert.deepEqual(search([{title:'素材包',description:'剪映模板',category:'PS插件'}],'剪映 PS'),['素材包']);
});

test('distinguishes OS releases and version components from larger numbers',()=>{
  const rows = titles('Windows10_22H2','Windows11_23H2','Win11_24H2_x64','windows11.0-kb5053656-x64',
    'Win110','python-3.12.10-amd64','v2rayN','Tool 2.40','Tool 12.4','Tool 1.2.4','Tool v2.4.3');
  for (const q of ['Win11','Ｗｉｎ １１','windows 11']) {
    assert.deepEqual(new Set(search(rows,q)),new Set(rows.slice(1,4).map(r=>r.title)),q);
  }
  assert.deepEqual(search(rows,'windows11 24h2'),['Win11_24H2_x64']);
  assert.deepEqual(search(rows,'python 3.1'),[]);
  assert.deepEqual(search(rows,'v2.4'),['Tool v2.4.3']);
  assert.deepEqual(search(rows,'v2rayn'),['v2rayN']);
});

test('bounded typo handling uses Latin name tokens including CamelCase, never description or version',()=>{
  const rows=titles('SteamSetup','ChromeSetup','python-3.12.10','微信','微型通信','C++','C#');
  rows.push({title:'Backup',description:'Firefox',category:'图像与设计'});
  for (const query of ['steem','stema','steamm','STEAM SETPU']) assert.deepEqual(search(rows,query),['SteamSetup'],query);
  assert.deepEqual(search(rows,'chroe'),['ChromeSetup']);
  for (const q of ['stem','sxeem','firefx','python 3.12.11','微讯','信微']) assert.deepEqual(search(rows,q),[],q);
  for (const q of ['微信','C++','C#']) assert.deepEqual(search(rows,q),[q]);
  assert.deepEqual(search(rows,'图像设计'),['Backup']);
});

test('ranking is stable, returns original objects, and refreshes edited fields',()=>{
  const rows=Object.freeze([{title:'Summary',description:'Steam'}, ...titles('Steem','SteamSetup','SteamClient','Steam')]);
  const result=searchResources(rows,'steam');
  assert.deepEqual(result,[rows[4],rows[2],rows[3],rows[0],rows[1]]);
  assert.equal(result[0],rows[4]);
  assert.notEqual(searchResources(rows,' '),rows);
  assert.deepEqual(searchResources(rows,''),rows);
  Object.assign(rows[4],{title:'Archive',description:'新说明'});
  assert.equal(searchResources(rows,'steam').includes(rows[4]),false);
  assert.equal(searchResources(rows,'新说明')[0],rows[4]);
});
