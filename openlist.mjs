// Read-only OpenList adapter. Traversal stays within the configured root.
// https://openlistteam.github.io/docs/guide/api/fs.html
// https://fox.oplist.org/538914370e0
import {createHash} from 'node:crypto';
import {BlockList, isIP} from 'node:net';
import {readFileSync, writeFileSync, renameSync, unlinkSync} from 'node:fs';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

const hash = data => createHash('sha256').update(JSON.stringify(data)).digest('hex');
const softwareRoot = '/115网盘/CloudSite/软件';
const sections = new Set(['游戏与娱乐','系统与装机','网络与通信','图像与设计','开发工具','多媒体','CAD与工程','办公与文档']);
const categories = {
  Windows: 'exe msi msu msix msixbundle appx appxbundle',
  macOS: 'dmg pkg',
  Linux: 'deb rpm appimage flatpak snap',
  Android: 'apk aab xapk apks',
  压缩包: 'zip 7z rar tar gz bz2 xz zst tgz',
  镜像: 'iso img',
  其他: 'ipa hap vsix crx jar bin'
};
const extensions = new Map(Object.entries(categories).flatMap(([group, list]) =>
  list.split(' ').map(ext => [ext, group])));
export const softwareFile = ext => extensions.has(ext);

function check(condition) {
  if (!condition) throw new Error('OpenList metadata or delivery policy mismatch');
}
function segment(name) {
  return typeof name === 'string' && name.length > 0 && name.length <= 512 &&
    name === name.trim() && name !== '.' && name !== '..' &&
    !/[\x00-\x1f\x7f\\/]|%[a-f0-9]{2}/i.test(name);
}

// An administrator may use a private HTTPS host, but never a loopback or link-local literal.
const blocked = new BlockList();
for (const [ip,bits] of [['0.0.0.0',8],['127.0.0.0',8],['169.254.0.0',16],['224.0.0.0',3]])
  blocked.addSubnet(ip,bits);
blocked.addSubnet('::',127,'ipv6');
blocked.addSubnet('fe80::',10,'ipv6');
blocked.addSubnet('ff00::',8,'ipv6');

function requireSetting(condition) {
  if (!condition) throw new Error('settings');
}
function serverOrigin(value) {
  requireSetting(typeof value === 'string' && value.length <= 512 && !/[\x00-\x1f\x7f]/.test(value));
  const raw = value.trim();
  const match = /^https:\/\/([a-z0-9.-]+|\[[0-9a-f:.]+\])(?::[1-9]\d{0,4})?\/?$/i.exec(raw);
  requireSetting(match && URL.canParse(raw));
  const url = new URL(raw);
  const host = url.hostname;
  const ip = host.startsWith('[') ? host.slice(1,-1) : host;
  const family = isIP(ip);
  if (family) {
    requireSetting((family === 6 || ip === match[1]) && !blocked.check(ip,family === 6 ? 'ipv6' : 'ipv4'));
  } else {
    requireSetting(host.length <= 253 && !/(^|\.)localhost$/.test(host) &&
      host.split('.').every(s => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(s)));
  }
  return url.origin;
}
function directory(value) {
  requireSetting(typeof value === 'string' && value.isWellFormed() && value.startsWith('/') && value.length <= 4096);
  if (value === '/') return value;
  const path = value.replace(/\/$/, '');
  const parts = path.slice(1).split('/');
  requireSetting(parts.length <= 64 && parts.every(s => segment(s) && !s.startsWith('.')));
  return path;
}
function physicalRoot({root,accountBase}) {
  return root === '/' ? accountBase || '/' : accountBase + root;
}
function settingsFields(input) {
  requireSetting(input && typeof input === 'object' && !Array.isArray(input));
  const url = serverOrigin(input.url);
  requireSetting(typeof input.username === 'string' && input.username.length <= 256 &&
    input.username.trim() && input.username.isWellFormed() && !/[\x00-\x1f\x7f]/.test(input.username));
  const root = directory(input.root);
  const accountBase = input.accountBase === undefined || input.accountBase === '' || input.accountBase === '/'
    ? '' : directory(input.accountBase);
  requireSetting(physicalRoot({root,accountBase}).length <= 4096);
  return {url, username:input.username.trim(), root, accountBase};
}
const isDigest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

// Only a trusted migration may retain the old catalogue scope. Never copy flags from a form.
export function normalizeSettings(input, previous = null) {
  const fields = settingsFields(input);
  requireSetting(!Object.hasOwn(input,'legacyScope'));
  const {password = ''} = input;
  requireSetting(typeof password === 'string' && password.length <= 1024 && password.isWellFormed());
  if (!password) {
    if (previous?.url !== fields.url || previous.username !== fields.username || !isDigest(previous.password))
      throw new Error('password');
    return {...fields, password:previous.password};
  }
  const digest = createHash('sha256').update(password + '-https://github.com/alist-org/alist').digest('hex');
  return {...fields, password:digest};
}

function directHosts(raw, forbidden) {
  if (!raw) return new Set();
  const hosts = raw.split(',').map(x => x.trim());
  const valid = hosts.length <= 128 && new Set(hosts).size === hosts.length &&
    hosts.every(h => h.length <= 253 && h.includes('.') &&
      h.split('.').every(x => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(x)) &&
      !isIP(h) && !forbidden.includes(h) && /\.[a-z]{2,}$/.test(h) &&
      !/\.(?:localhost|local|internal|lan|home|invalid|onion|arpa)$/.test(h));
  // Invalid policy disables download but never forces a file proxy.
  return new Set(valid ? hosts : []);
}

function fresh(value) {
  const s = String(value);
  const ms = /^\d{10}$/.test(s) ? Number(s) * 1000 :
    /^\d{13}$/.test(s) ? Number(s) : /^\d{4}-\d\d-\d\dT/.test(s) ? Date.parse(s) : NaN;
  check(ms > Date.now());
}
function nativeTarget(location) {
  check(typeof location === 'string' && location.length <= 8192 &&
    /^https:\/\/[a-z0-9.-]+(?::443)?\//.test(location) &&
    !/[^\x21-\x7e]|[#\\]|%0[ad]/i.test(location));
  const url = new URL(location);
  check(url.hostname.endsWith('.115cdn.net') && !url.username && !url.password &&
    !url.port && !url.hash);
  return url;
}

// A freshly resolved 115 URL can already be included in fs/get. Only use the
// time-bound, header-free form. Other driver responses still use native /d.
function directNativeLink(meta) {
  if (!meta.raw_url || meta.header || meta.headers || meta.request_headers) return null;
  try {
    const url = nativeTarget(meta.raw_url);
    const expires = url.searchParams.getAll('t');
    if (expires.length !== 1 || !/^\d{10}$/.test(expires[0]) ||
        Number(expires[0])*1000 <= Date.now()+60_000) return null;
    if (meta.raw_url.includes(meta.sign) || url.searchParams.has('sign')) return null;
    return meta.raw_url;
  } catch { return null; }
}
function validateLink(link, hosts) {
  // fs/get.header is page metadata. fs/link includes the driver's request headers.
  check(link && Object.hasOwn(link, 'header'));
  for (const h of [link.header, link.headers, link.request_headers]) {
    check(h == null || h === '' || (typeof h === 'object' && !Array.isArray(h) && !Object.keys(h).length));
  }
  const raw = link.url;
  check(typeof raw === 'string' && raw.length <= 8192 && /^https:\/\/[a-z0-9.-]+(?::443)?\//.test(raw));
  check(!/[^\x21-\x7e]|[#\\]|%0[ad]/i.test(raw));
  const url = new URL(raw);
  check(hosts.has(url.hostname) && !url.port && !url.username && !url.password);
  check(!/^\/(?:p|d)(?:\/|$)/i.test(decodeURIComponent(url.pathname)));
  // OpenList model.Link.Expiration is a local cache duration, NOT CDN TTL.
  // See https://github.com/OpenListTeam/OpenList/blob/main/internal/model/args.go
  // Never convert it to an absolute expiry, or infer instant revocation.
  for (const key of ['expires_at', 'expires', 'expire_at', 'ExpiresAt']) {
    if (link[key] != null) fresh(link[key]);
  }
  for (const [key, value] of url.searchParams) {
    if (/^(?:expires|expire|expires_at|exp|x-oss-expires-at)$/i.test(key)) fresh(value);
    if (key === 't' && /^\d{10}(?:\d{3})?$/.test(value)) fresh(value);
    if (/^x-(amz|oss|goog)-expires$/i.test(key)) {
      const dateKey = key.replace(/expires$/i, 'Date');
      const date = url.searchParams.get(dateKey) || url.searchParams.get(dateKey.toLowerCase()) || '';
      const ms = Date.parse(date.replace(/^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/, '$1-$2-$3T$4:$5:$6Z'));
      check(Number.isFinite(+value) && +value > 0 && ms + Number(value) * 1000 > Date.now());
    }
  }
  return raw;
}

function entry(file, folder, scope, includeOther = false) {
  check(segment(file.name) && file.is_dir === false && Number.isSafeInteger(file.size) && file.size >= 0);
  const filename = file.name;
  const dot = filename.lastIndexOf('.');
  const ext = dot > 0 ? filename.slice(dot + 1).toLowerCase() : '';
  if ((!includeOther && !softwareFile(ext)) || filename.startsWith('.')) return null;
  check(typeof file.modified === 'string' && Number.isFinite(Date.parse(file.modified)));
  const id = hash([scope, folder, filename]).slice(0, 32);
  const stem = dot > 0 ? filename.slice(0, dot) : filename;
  const version = stem.match(/(?:^|[\s_-]|(?<=\D)v)(?:v)?(\d+(?:\.\d+){1,5})(?![\d.])/i)?.[1] || '';
  return {id, folder, filename, ext, size:file.size, modified:file.modified, version,
    title:stem || filename, category:folder.split('/')[0] || extensions.get(ext) || '其他', description:'', visible:false};
}

class SessionExpired extends Error {}
class TemporaryFailure extends Error {}
async function jsonMetadata(response) {
  if ([401,502,503,504].includes(response.status)) {
    await response.body?.cancel();
    throw response.status===401 ? new SessionExpired() : new TemporaryFailure();
  }
  check(response.status === 200 && /^application\/json\b/i.test(response.headers.get('content-type') || ''));
  const chunks = [];
  let size = 0;
  for await (const part of response.body) {
    size += part.length;
    check(size <= 4 * 1024 * 1024);
    chunks.push(part);
  }
  const result = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (result.code === 401) throw new SessionExpired();
  if ([502,503,504].includes(result.code)) throw new TemporaryFailure();
  check(result.code === 200 && result.data && typeof result.data === 'object');
  return result.data;
}

function pageContent({total,content}) {
  check(Number.isSafeInteger(total) && total >= 0 && total <= 20000);
  if (total === 0 && content == null) return [];
  check(Array.isArray(content) && content.length <= total && (content.length || !total));
  return content;
}
function childPath(parent, name) {
  return name ? (parent === '/' ? '' : parent) + '/' + name : parent;
}
export function openlist(env, origin, request = fetch, settings = null) {
  if (settings !== null) {
    const fields = settingsFields(settings);
    requireSetting(isDigest(settings.password) && fields.url !== new URL(origin).origin);
    settings = {...fields, password:settings.password, legacyScope:settings.legacyScope === true};
  }
  const base = new URL(settings?.url ?? env.OPENLIST_URL);
  check(base.protocol === 'https:' && !base.username && !base.password && !base.search && !base.hash);
  let token = settings ? null : env.OPENLIST_TOKEN;
  const validToken = value => typeof value === 'string' && value.trim() && !/[\x00-\x1f\x7f]/.test(value);
  const loginFile = settings ? null : env.OPENLIST_LOGIN_FILE;
  if (loginFile) check(base.href === 'https://pan.netioi.com/');
  const canLogin = Boolean(settings || loginFile);
  check(validToken(token) || (canLogin && !token));
  let loginInFlight, nextLogin = 0;
  async function renew() {
    if (loginInFlight) return loginInFlight;
    check(canLogin && Date.now() >= nextLogin);
    // A wrong or revoked credential must not cause a burst of login attempts.
    nextLogin = Date.now() + 600_000;
    loginInFlight = (async () => {
      const {username,password} = settings ?? JSON.parse(readFileSync(loginFile,'utf8'));
      check(typeof username === 'string' && username && isDigest(password));
      const response = await request(base.origin + '/api/auth/login/hash', {
        method:'POST', redirect:'error', signal:AbortSignal.timeout(12000),
        headers:{'Content-Type':'application/json',Accept:'application/json'},
        body:JSON.stringify({username,password})
      });
      const result = await jsonMetadata(response);
      check(validToken(result.token));
      token = result.token;
    })();
    try { await loginInFlight; } finally { loginInFlight = null; }
  }
  const root = settings ? physicalRoot(settings) : env.OPENLIST_ROOT;
  if (!settings) check(root === softwareRoot);
  const folders = settings ? [''] : JSON.parse(env.OPENLIST_FOLDERS || '[""]');
  check(Array.isArray(folders) && folders.length && folders.length <= 100 &&
    folders.every(f => f === '' || (typeof f === 'string' && sections.has(f.split('/')[0]) && f.split('/').every(segment))) &&
    new Set(folders).size === folders.length);
  const recursive = Boolean(settings) || env.OPENLIST_RECURSIVE === 'true';
  const isRelativeFolder = f => f === '' || (typeof f === 'string' && f.length <= 4096 &&
    f.split('/').length <= 64 && f.split('/').every(s => segment(s) && !s.startsWith('.')));
  const hosts = settings ? new Set() : directHosts(env.DIRECT_HOSTS, [base.hostname, new URL(origin).hostname]);
  const useNative302 = env.OPENLIST_NATIVE_302 === 'true' && (!settings ||
    (base.origin === 'https://pan.netioi.com' && /^\/115网盘(?:\/|$)/.test(root)));
  const available = Boolean(settings) || useNative302 || hosts.size > 0;
  if (useNative302) check(base.pathname === '/' && base.hostname === 'pan.netioi.com');
  const scope = settings && !settings.legacyScope
    ? hash([base.href,root,settings.username,settings.accountBase]) : hash([base.href,root]);
  const accountBase = settings?.accountBase ?? (env.OPENLIST_ACCOUNT_BASE || '');
  if (!settings) check(accountBase === '' || accountBase === '/115网盘/CloudSite');
  const apiRoot = settings?.root ?? root.slice(accountBase.length);
  const pathFor = dir => childPath(apiRoot, dir);
  const cacheSeconds = Number(env.OPENLIST_EMPTY_CACHE_SECONDS || 0);
  check(Number.isInteger(cacheSeconds) && cacheSeconds >= 0 && cacheSeconds <= 1800);
  const cacheFile = recursive && cacheSeconds && env.STATE_DIR ? join(env.STATE_DIR,'openlist-empty-dirs.json') : null;
  function readEmptyCache(start) {
    if (!cacheFile) return new Map();
    try {
      const data = JSON.parse(readFileSync(cacheFile,'utf8'));
      if (data.scope !== scope || data.version !== 1 || !Array.isArray(data.rows) || data.rows.length > 600)
        return new Map();
      return new Map(data.rows.filter(row => Array.isArray(row) && row.length===2 &&
        isRelativeFolder(row[0]) && Number.isSafeInteger(row[1]) && row[1] <= start &&
        start - row[1] < cacheSeconds * 1000));
    } catch { return new Map(); }
  }
  function writeEmptyCache(rows) {
    if (!cacheFile) return;
    const temp = cacheFile + '.tmp-' + process.pid;
    try {
      writeFileSync(temp,JSON.stringify({version:1,scope,rows:[...rows]}),{flag:'wx',mode:0o600,flush:true});
      renameSync(temp,cacheFile);
    } catch {
      try { unlinkSync(temp); } catch {}
      console.warn('software-sync empty-directory cache could not be saved');
    }
  }
  async function metadata(endpoint, data, userAgent) {
    if (!token) await renew();
    const used = token;
    const send = async () => jsonMetadata(await request(base.href.replace(/\/$/, '') + '/api/fs/' + endpoint, {
      method:'POST', redirect:'error', signal:AbortSignal.timeout(12000),
      headers:{Authorization:token, 'Content-Type':'application/json', Accept:'application/json',
        ...(userAgent ? {'User-Agent':userAgent} : {})},
      body:JSON.stringify(data)
    }));
    try { return await send(); } catch (error) {
      if (!(error instanceof SessionExpired) || !canLogin) throw error;
      if (used === token) await renew();
      return send();
    }
  }
  return {
    scope, available, useNative302, recursive,
    async probe(detectBase=false,preview=false) {
      try {
        if (!token) await renew();
      } catch { throw new Error('login'); }
      let accountBase;
      if (detectBase) {
        try {
          const me=await jsonMetadata(await request(base.origin+'/api/me',{
            method:'GET',redirect:'error',signal:AbortSignal.timeout(12000),
            headers:{Authorization:token,Accept:'application/json'}
          }));
          accountBase=directory(me.base_path || '/');
          if (accountBase==='/') accountBase='';
        } catch { throw new Error('base'); }
      }
      try {
        const page = await metadata('list', {path:apiRoot, password:'', refresh:false, page:1, per_page:200});
        const entries=pageContent(page);
        check(entries.every(item => item && segment(item.name) && typeof item.is_dir === 'boolean'));
        const result={total:page.total,...(detectBase ? {accountBase} : {})};
        if (preview) {
          result.root=apiRoot;
          result.folders=entries.filter(item=>item.is_dir && !item.name.startsWith('.'))
            .map(item=>childPath(apiRoot,item.name));
          result.more=entries.length<page.total;
        }
        return result;
      } catch { throw new Error('directory'); }
    },
    inScope: item => (recursive ? isRelativeFolder(item.folder) : folders.includes(item.folder)) &&
      segment(item.filename) && !item.filename.startsWith('.') &&
      item.id === hash([scope, item.folder, item.filename]).slice(0, 32),
    async list({full = false, stats, onProgress} = {}) {
      const files = [];
      const queue = recursive ? [''] : [...folders];
      let budget = recursive ? 800 : 200;
      let scanned = 0, completed = 0, requests = 0, upstreamMs = 0, maxMs = 0;
      const started = Date.now();
      const deadline = started + 600_000;
      const cachedEmpty = full ? new Map() : readEmptyCache(started);
      const newEmpty = new Map();
      let emptyCacheHits = 0;
      const progress = phase => {
        if (recursive) console.info(JSON.stringify({event:'software-sync',phase,
          directories:completed, discovered:queue.length, files:files.length,
          requests, upstreamMs, maxMs, emptyDirectories:newEmpty.size, emptyCacheHits,
          durationMs:Date.now()-started}));
      };
      // Retry just the affected list page. Authentication and invalid metadata fail closed.
      async function readPage(path,page,retry=true) {
        if (--budget < 0) throw new Error('request-budget');
        if (Date.now() >= deadline) throw new Error('scan-deadline');
        const start=Date.now();
        try {
          return await metadata('list',{path,password:'',refresh:false,page,per_page:200});
        } catch (error) {
          const temporary=error instanceof TemporaryFailure || error.name==='TimeoutError' ||
            ['ECONNRESET','ETIMEDOUT','UND_ERR_SOCKET','UND_ERR_CONNECT_TIMEOUT','EAI_AGAIN'].includes(error.cause?.code);
          if (!retry || !token || !temporary) throw error;
        } finally {
          const took=Date.now()-start;
          requests++;
          upstreamMs+=took;
          maxMs=Math.max(maxMs,took);
        }
        await delay(350);
        return readPage(path,page,false);
      }
      async function scanFolder(folder) {
        const savedAt = cachedEmpty.get(folder);
        if (savedAt !== undefined) {
          newEmpty.set(folder,savedAt);
          emptyCacheHits++;
          return;
        }
        const seen = new Set();
        let total;
        for (let page = 1; ; page++) {
          const data=await readPage(pathFor(folder),page);
          if (total === undefined) total = data.total;
          check(total === data.total);
          const content = pageContent(data);
          for (const item of content) {
            check(segment(item.name) && !seen.has(item.name));
            seen.add(item.name);
            check(++scanned <= 50_000);
            if (item.is_dir === true) {
              if (recursive && !item.name.startsWith('.')) {
                const child = folder ? folder + '/' + item.name : item.name;
                check(isRelativeFolder(child));
                if (queue.length >= 600) throw new Error('directory-budget');
                queue.push(child);
              }
              continue;
            }
            const record = entry(item, folder, scope, recursive);
            if (record) files.push(record);
          }
          check(seen.size <= total && files.length <= 20000);
          if (seen.size === total) {
            if (cacheFile && folder && total === 0) newEmpty.set(folder,Date.now());
            break;
          }
        }
      }
      const width = recursive ? 2 : 1;
      const active = new Set();
      let cursor = 0;
      const collect = async folder => {
        await scanFolder(folder);
        if (++completed % 10 === 0) progress('running');
        onProgress?.({directories:completed,discovered:queue.length,files:files.length});
      };
      try {
        while (cursor < queue.length || active.size) {
          while (active.size < width && cursor < queue.length) {
            const task = collect(queue[cursor++]).then(
              () => ({task}), error => ({task,error}));
            active.add(task);
          }
          const result = await Promise.race(active);
          active.delete(result.task);
          if (result.error) {
            await Promise.all(active);
            throw result.error;
          }
        }
        writeEmptyCache(newEmpty);
        progress('complete');
        if (stats) Object.assign(stats,{directories:completed, requests, emptyCacheHits,
          durationMs:Date.now()-started});
        return files;
      } catch(error) {
        const expected = ['request-budget','scan-deadline','directory-budget'];
        progress(expected.includes(error.message) ? error.message :
          error.name === 'TimeoutError' ? 'upstream-timeout' : 'upstream-or-data-error');
        throw error;
      }
    },
    async resolve(item, clientUserAgent) {
      check(available && this.inScope(item));
      const path = childPath(pathFor(item.folder), item.filename);
      // 115 may bind a link to the actual browser. Use the same agent on both paths.
      if (useNative302) check(typeof clientUserAgent === 'string' && /^[\x20-\x7e]{1,512}$/.test(clientUserAgent));
      const meta = await metadata('get', {path, password:'', refresh:false, page:1, per_page:0},
        useNative302 ? clientUserAgent : undefined);
      check(meta.is_dir === false && meta.name === item.filename && meta.size === item.size &&
        meta.modified === item.modified);
      if (useNative302 || settings) {
        // Custom sources can issue only a signed /d/ URL on their configured origin.
        check(typeof meta.sign === 'string' && meta.sign.length > 0 && meta.sign.length <= 1024 &&
          /^[A-Za-z0-9._~+:=/-]+$/.test(meta.sign));
        const direct = useNative302 && directNativeLink(meta);
        if (direct) return direct;
        const full = childPath(childPath(root, item.folder), item.filename);
        const encode = value => encodeURIComponent(value).replace(/[!'()*]/g, c =>
          '%' + c.charCodeAt(0).toString(16).toUpperCase());
        const native = new URL('/d' + full.split('/').map(encode).join('/'), base);
        native.searchParams.set('sign',meta.sign);
        if (!useNative302) {
          check(meta.sign !== token && meta.sign !== settings.password);
          return native.href;
        }
        const response = await request(native.href,{method:'GET',redirect:'manual',
          signal:AbortSignal.timeout(12000),headers:{Range:'bytes=0-0',Accept:'*/*','User-Agent':clientUserAgent}});
        const location = response.headers.get('Location');
        // A proxy body is never served or followed by CloudSite.
        if (response.body) await response.body.cancel();
        check(response.status === 302);
        nativeTarget(location);
        return location;
      }
      const link = await metadata('link', {path});
      if (link.content_length) check(link.content_length === item.size);
      return validateLink(link, hosts);
    }
  };
}
