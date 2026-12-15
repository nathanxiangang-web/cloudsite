import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseOfficialDownloads} from '../official-downloads.mjs';

const id = '12345678'.repeat(4);
const other = '87654321'.repeat(4);
const url = 'https://cdn.fastly.steamstatic.com/client/installer/SteamSetup.exe';
const show = {id, visible:true};

test('only an explicitly mapped and visible catalog record receives its reviewed publisher link', () => {
  const get = parseOfficialDownloads(JSON.stringify({[id]:url}));
  assert.equal(get(show), url);
  for (const row of [null, undefined, id, {id}, {id,visible:false},
                     {id,visible:'true'}, {id:other,visible:true}]) {
    assert.equal(get(row), null);
  }
  assert.equal(get({...show, officialDownload:'https://unverified.test/'}), url);
});

test('unchecked, malformed, oversized and partially invalid config disables the optional channel', () => {
  for (const bad of [undefined, '', '{', 'null', '[]', '42', '{"__proto__":{} }',
                    JSON.stringify({[id]:url,[other]:'https://unverified.test/'}),
                    JSON.stringify({[id.toUpperCase().replace(/^1/, 'F')]:url}),
                    JSON.stringify({[id+'\n']:url}), JSON.stringify({[id+' ']:url}),
                    JSON.stringify({[id]:url,constructor:url}),
                    ' '.repeat(32769)+JSON.stringify({[id]:url}),
                    JSON.stringify(Object.fromEntries(Array.from({length:129},(_,i)=>
                      [i.toString(16).padStart(32,'0'),url])))]) {
    assert.equal(parseOfficialDownloads(bad)(show), null);
  }
});

test('only the exact canonical HTTPS publisher address is accepted, not equivalent spellings', () => {
  for (const bad of [
    url.replace('https:', 'http:'),
    url.replace('https:', 'HTTPS:'),
    url.replace('cdn.fastly', 'CDN.fastly'),
    url.replace('cdn.fastly', 'login@cdn.fastly'),
    url.replace('cdn.fastly', 'login:pass@cdn.fastly'),
    url.replace('steamstatic.com/', 'steamstatic.com:443/'),
    url.replace('steamstatic.com/', 'steamstatic.com:8443/'),
    url.replace('steamstatic.com/', 'steamstatic.com.evil.test/'),
    url.replace('steamstatic.com/', 'steamstatic.com./'),
    url.replace('steamstatic.com/', 'steamstatic.com//'),
    url.replace('/client/', '/abc/../client/'),
    url.replace('/client/', '/client/%2e/'),
    url.replace('SteamSetup', '%53teamSetup'),
    url.replace('SteamSetup', 'steamsetup'),
    url.replace('/installer/', '/installer\\'),
    url.replace('SteamSetup.exe', 'DifferentSetup.exe'),
    url+'\n', url+' ', url+'?', url+'?x=y', url+'#', url+'#fragment',
  ]) {
    assert.equal(parseOfficialDownloads(JSON.stringify({[id]:bad}))(show), null, bad);
  }
});

