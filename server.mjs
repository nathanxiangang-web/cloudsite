// Single-process, private-metadata pilot. This service has no file-body API.
import {createServer} from 'node:http';
import {createHash, randomBytes, timingSafeEqual} from 'node:crypto';
import {mkdirSync, readFileSync, renameSync, writeFileSync, realpathSync, statSync} from 'node:fs';
import {homedir} from 'node:os';
import {join, resolve, extname, sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {openlist, normalizeSettings} from './openlist.mjs';
import {parseOfficialDownloads} from './official-downloads.mjs';
import {openShareAliases} from './share-aliases.mjs';
import {openDownloadLimiter, normalizeDownloadClientIp} from './download-limiter.mjs';
import {traefikClient} from './traefik-client.mjs';
import {searchResources} from './public/search.js';

const app = fileURLToPath(new URL('.', import.meta.url));
const publicDir = join(app, 'public');
const types = {
  '.css':'text/css; charset=utf-8', '.js':'text/javascript; charset=utf-8',
  '.html':'text/html; charset=utf-8', '.svg':'image/svg+xml', '.png':'image/png',
  '.ico':'image/x-icon', '.woff2':'font/woff2', '.webp':'image/webp', '.jpg':'image/jpeg'
};
const digest = text => createHash('sha256').update(text).digest();
const random = () => randomBytes(32).toString('hex');
class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
function need(condition, status = 400, message = '请求参数无效') {
  if (!condition) throw new HttpError(status, message);
}
async function payload(req) {
  need(/^application\/json(?:;|$)/i.test(req.headers['content-type'] || ''), 415, '请求需要 JSON 格式');
  const chunks = [];
  let size = 0;
  for await (const part of req) {
    size += part.length;
    need(size <= 32768, 413, '提交的内容太长');
    chunks.push(part);
  }
  let data;
  try { data = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { need(false); }
  need(data && typeof data === 'object' && !Array.isArray(data));
  return data;
}
function changes(data) {
  const limits = new Map([['title', 512], ['description', 8000], ['version', 80], ['category', 60]]);
  need(Object.keys(data).length > 0);
  for (const [key,value] of Object.entries(data)) {
    if (key === 'visible') need(typeof value === 'boolean');
    else {
      need(limits.has(key) && typeof value === 'string' && value.length <= limits.get(key));
      need(!/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value));
      data[key] = value.trim();
      if (key === 'title' || key === 'category') need(data[key].length);
    }
  }
  return data;
}
function catalog(directory, source, autoPublish, config) {
  mkdirSync(directory, {recursive:true, mode:0o700});
  const real = realpathSync(directory);
  if ((real + sep).startsWith(app) || (statSync(real).mode & 0o077) !== 0)
    throw new Error('Use a private STATE_DIR outside the project (chmod 700)');
  const file = join(real,config && !config.legacyScope ? 'catalog-'+source.scope+'.json' : 'catalog.json');
  // Filtering is reversible. Keep edits, explicit hides and share IDs on disk.
  const included = r => !config?.skipMarkdown || r.ext !== 'md';
  let synced = false;
  let rows = new Map();
  let hiddenIds = new Set();
  if (!source) return {
    synced:false, list:()=>[], find:()=>need(false,404,'资源不存在或已下架')
  };
  try {
    const stored = JSON.parse(readFileSync(file, 'utf8'));
    if (stored.schema !== 1 || stored.scope !== source.scope)
      throw new Error('Use a new STATE_DIR for this OpenList root');
    rows = new Map(stored.resources.filter(source.inScope).map(row => [row.id, row]));
    synced = true;
    if (Array.isArray(stored.hiddenIds))
      hiddenIds = new Set(stored.hiddenIds.filter(id => typeof id === 'string' && /^[a-f0-9]{32}$/.test(id)));
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  function persist(next, hidden = hiddenIds) {
    const json = JSON.stringify({schema:1, scope:source.scope, resources:[...next.values()], hiddenIds:[...hidden]});
    const temp = file + '.' + random() + '.tmp';
    writeFileSync(temp, json, {mode:0o600, flag:'wx', flush:true});
    renameSync(temp, file);
    synced = true;
    rows = next;
    hiddenIds = hidden;
  }
  return {
    get synced() { return synced; },
    find(id, admin = false) {
      const record = rows.get(id);
      need(record && included(record) && (admin || record.visible === true), 404, '资源不存在或已下架');
      return record;
    },
    list(admin = false) { return [...rows.values()].filter(x => included(x) && (admin || x.visible === true)); },
    patch(id, fields) {
      const validated = changes(fields);
      const updated = {...this.find(id, true), ...validated};
      const nextHidden = new Set(hiddenIds);
      if (validated.visible === false) nextHidden.add(id);
      if (validated.visible === true) nextHidden.delete(id);
      persist(new Map(rows).set(id, updated), nextHidden);
      return updated;
    },
    replace(imports) {
      // Preserve edits only for unchanged files; explicit hides survive syncs and rediscovery.
      const updated = new Map();
      for (const item of imports) {
        const old = rows.get(item.id);
        const same = old && old.modified === item.modified && old.size === item.size;
        const row = same ? old : item;
        updated.set(item.id, autoPublish ? {...row, visible:!hiddenIds.has(item.id)} : row);
      }
      persist(updated);
    }
  };
}
// The container's public directory is read-only. Fingerprint referenced assets
// once per process so a new deployment does not reuse an old browser bundle.
const files = new Map();
function asset(name) {
  if (files.has(name)) return files.get(name);
  const type = types[extname(name)];
  need(type, 404, '页面不存在');
  const target = realpathSync(join(publicDir, name));
  need(target.startsWith(publicDir + sep), 404, '页面不存在');
  let data = readFileSync(target);
  if (name.endsWith('.html')) {
    data = Buffer.from(data.toString().replace(/(src|href)="\/([\w-]+\.(?:css|js|svg))"/g,
      (_,attr,file) => attr+'="/'+file+'?v='+asset(file).version+'"'));
  }
  const result = {type,data,version:digest(data).toString('hex').slice(0,16)};
  files.set(name,result);
  return result;
}
function staticFile(pathname, res, {status=200, initial, version}={}) {
  let name;
  if (pathname === '/' || /^\/resource\/[a-f0-9]{32}\/?$/.test(pathname)) name = 'index.html';
  else if (pathname === '/admin' || pathname === '/admin/') name = 'admin.html';
  else if (/^\/(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)+$/.test(pathname))
    name = pathname.slice(1);
  need(name, 404, '页面不存在');
  try {
    const file = asset(name);
    let {type,data} = file;
    if (!name.endsWith('.html')) {
      res.setHeader('Cache-Control',version === file.version
        ? 'public, max-age=31536000, immutable' : 'no-cache');
    } else if (initial) {
      // Inert JSON, never executable markup, even for user-edited descriptions.
      const json = JSON.stringify(initial).replace(/</g,'\\u003c');
      if (Buffer.byteLength(json) <= 256*1024) {
        data = Buffer.from(data.toString().replace('</body>', () =>
          '<script id="initial" type="application/json">'+json+'</script></body>'));
      }
    }
    res.writeHead(status, {'Content-Type':type, 'Content-Length':data.length});
    res.end(data);
  } catch { throw new HttpError(404, '页面不存在'); }
}
export function createHub(env = process.env, request = fetch) {
  const port = Number(env.PORT || 8787);
  const host = env.HOST || '127.0.0.1';
  const site = new URL(env.PUBLIC_ORIGIN || 'http://127.0.0.1:' + port);
  const secure = site.protocol === 'https:';
  if ((!secure && !(site.protocol === 'http:' && ['127.0.0.1','localhost'].includes(site.hostname) &&
      ['127.0.0.1','localhost'].includes(host))) || site.href !== site.origin + '/')
    throw new Error('PUBLIC_ORIGIN must be an HTTPS origin or local development origin');
  if (!env.ADMIN_PASSWORD || env.ADMIN_PASSWORD.trim().length < 12)
    throw new Error('ADMIN_PASSWORD must be at least 12 characters');
  const expected = digest(env.ADMIN_PASSWORD);
  const officialDownloadFor = parseOfficialDownloads(env.CLOUDSITE_OFFICIAL_DOWNLOADS);
  const autoPublish = env.CLOUDSITE_AUTO_PUBLISH === 'true';
  const stateDir = env.STATE_DIR || join(homedir(), '.cloudsite-software-hub');
  const settingsFile = join(stateDir,'openlist-settings.json');
  const readSettings = path => {
    if (!path) return null;
    try { return JSON.parse(readFileSync(path,'utf8')); }
    catch (error) { if (error.code !== 'ENOENT') throw error; return null; }
  };
  const saved = readSettings(settingsFile);
  const legacy = !saved && readSettings(env.OPENLIST_LOGIN_FILE);
  const identity = ({url,username,root,accountBase}) =>
    digest(JSON.stringify([url,username,root,accountBase])).toString('hex');
  let settings = saved || (legacy ? {
    url:new URL(env.OPENLIST_URL).origin, username:legacy.username, password:legacy.password,
    accountBase:env.OPENLIST_ACCOUNT_BASE || '', root:env.OPENLIST_ROOT.slice((env.OPENLIST_ACCOUNT_BASE || '').length) || '/',
    legacyScope:true
  } : null);
  // Keep only a fingerprint of the original mapping when leaving a legacy site.
  const legacyId = settings?.legacyScope ? identity(settings) : settings?.legacyId;
  let mappingId = random();
  let source = saved ? openlist(env,site.origin,request,saved) :
    (env.OPENLIST_TOKEN || legacy) ? openlist(env,site.origin,request) : null;
  // Old installations keep their catalog and share IDs. Every new mapping has
  // a separate index so returning to the same account restores manual edits.
  const openCatalog = (provider,config) => catalog(stateDir,provider,autoPublish,config);
  let db = openCatalog(source,settings);
  const shareAliases = openShareAliases(stateDir);
  const limitDownloads = env.CLOUDSITE_DOWNLOAD_LIMIT === 'true';
  const limiter = limitDownloads ? openDownloadLimiter(stateDir) : null;
  const rateCleanup = limiter ? setInterval(() => {
    try { limiter.pruneExpired(); } catch {}
  },60_000) : null;
  rateCleanup?.unref();
  const proxySecret = env.CLOUDSITE_PROXY_SECRET || '';
  if (limitDownloads && proxySecret && !/^[a-f0-9]{64}$/.test(proxySecret))
    throw new Error('Invalid download proxy configuration');
  const behindTraefik = env.CLOUDSITE_TRAEFIK === 'true';
  if (behindTraefik && (!secure || proxySecret)) throw new Error('Incompatible proxy settings');
  async function clientIp(req) {
    if (!behindTraefik) return req.socket.remoteAddress;
    try { return await traefikClient(req); }
    catch { throw new HttpError(503,'暂时无法确认访问来源，请稍后重试'); }
  }
  function takeDownload(req,res,peer) {
    if (!limiter) return;
    if (req.method !== 'GET') {
      res.setHeader('Allow','GET');
      throw new HttpError(405,'请从资源页点击下载');
    }
    const normalize = value => {
      try { return normalizeDownloadClientIp(value); }
      catch { throw new HttpError(503,'暂时无法确认下载来源，请稍后重试'); }
    };
    let ip=normalize(peer);
    if (proxySecret) {
      const proof=req.headers['x-cloudsite-proxy-secret'];
      need((ip==='127.0.0.1' || ip==='::1') && typeof proof==='string' &&
        timingSafeEqual(digest(proof),digest(proxySecret)),403,'请使用软件站的内网入口下载');
      ip=normalize(req.headers['x-cloudsite-client-ip']);
    }
    need(ip,503,'暂时无法确认下载来源，请稍后重试');
    let result;
    try { result=limiter.take(ip); }
    catch { throw new HttpError(503,'下载通道暂不可用，请稍后重试'); }
    if (!result.allowed) {
      res.setHeader('Retry-After',String(result.retryAfterSeconds));
      throw new HttpError(429,'每个 IP 每 60 秒最多请求 3 次，请稍后重试');
    }
  }
  const sessions = new Map(), failures = new Map();
  let syncing = false, configuring = false, resolving = 0;
  let progress = null;
  const cookieName = secure ? '__Host-hub' : 'hub';
  const cookie = (sid, age) => cookieName + '=' + sid + '; Path=/; HttpOnly; SameSite=Strict; Max-Age=' + age +
    (secure ? '; Secure' : '');
  const expose = ({id,title,description,version,category,visible,size,modified,ext,filename}) =>
    ({id,title,description,version,category,visible,size,modified,ext,filename,available:source.available});
  const exposePublic = item => {
    const url=officialDownloadFor(item);
    return {...expose(item), shareCode:shareAliases.forId(item.id), officialDownload:limitDownloads && url ? '/official/'+item.id : url};
  };
  let snapshot;
  function publicRows() {
    return snapshot ??= db.list().map(exposePublic);
  }
  const prepared = new Map(), budgets = new Map();
  function invalidateCatalog() {
    snapshot = undefined;
    prepared.clear();
  }
  function setupStatus() {
    const {url,username,root,accountBase} = settings || {};
    return {mappingId,configured:!!source, synced:db.synced, syncing, autoPublish,
      recursive:source?.recursive ?? true,
      connection:settings ? {url,username,root,accountBase,...(settings.skipMarkdown ? {skipMarkdown:true} : {})} : source ? {
        url:env.OPENLIST_URL, username:'', root:env.OPENLIST_ROOT.slice((env.OPENLIST_ACCOUNT_BASE || '').length),
        accountBase:env.OPENLIST_ACCOUNT_BASE || ''
      } : null};
  }
  function prepareKey(item,peer,agent) {
    return digest(JSON.stringify([item.id,peer,agent])).toString('hex');
  }
  function prepare(item,peer,agent) {
    if (!source.useNative302 || !agent || agent.length > 512 || resolving >= 3) return;
    const now = Date.now();
    for (const [key,entry] of prepared) if (entry.until <= now) prepared.delete(key);
    for (const [ip,quota] of budgets) if (quota.until <= now) budgets.delete(ip);
    const key = prepareKey(item,peer,agent);
    if (prepared.has(key) || prepared.size >= 128) return;
    // Foreground downloads keep their own persistent quota and concurrency slots.
    const budget = budgets.get(peer) || {count:0,until:now+60_000};
    if (budget.count >= 6 || (!budgets.has(peer) && budgets.size >= 512)) return;
    budget.count++;
    budgets.set(peer,budget);
    resolving++;
    const entry = {item,until:now+30_000};
    prepared.set(key,entry);
    function discard() {
      if (prepared.get(key) === entry) prepared.delete(key);
    }
    setTimeout(discard,30_000).unref();
    entry.promise = source.resolve(item,agent).catch(() => {
      discard();
      return null;
    }).finally(() => { resolving--; });
  }
  const server = createServer(async (req,res) => {
    res.setHeader('Cache-Control','no-store');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('X-Frame-Options','DENY');
    res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'self'");
    function json(data, status = 200) {
      res.writeHead(status, {'Content-Type':'application/json; charset=utf-8'});
      res.end(JSON.stringify(data));
    }
    let download = false;
    try {
      need(req.headers.host === site.host, 421, '请求域名不匹配');
      need(req.url.startsWith('/') && !req.url.startsWith('//') && !req.url.includes('\\'));
      const {pathname:path, searchParams:params} = new URL(req.url, site);
      const read = req.method === 'GET' || req.method === 'HEAD';
      const post = req.method === 'POST';
      if (!read) need(req.headers.origin === site.origin, 403, '只接受本站请求');
      const sid = req.headers.cookie?.split(/;\s*/).find(s => s.startsWith(cookieName + '='))?.slice(cookieName.length + 1);
      const authenticated = () => (sessions.get(sid) || 0) > Date.now();
      if (path === '/api/admin/session' && read) return json({authenticated:authenticated()});
      if (path === '/api/admin/login' && post) {
        const peer = await clientIp(req);
        const now = Date.now();
        for (const [k,v] of failures) if (v.until <= now) failures.delete(k);
        for (const [k,v] of sessions) if (v <= now) sessions.delete(k);
        const attempt = failures.get(peer) || {count:0, until:now + 300_000};
        need(attempt.count < 8 && failures.size < 5000, 429, '尝试次数过多，请稍后再试');
        attempt.count++;
        failures.set(peer, attempt);
        const {password} = await payload(req);
        need(typeof password === 'string' && timingSafeEqual(expected, digest(password)), 401, '管理密码错误');
        failures.delete(peer);
        sessions.delete(sid);
        if (sessions.size >= 100) sessions.delete(sessions.keys().next().value);
        const token = random();
        sessions.set(token, Date.now() + 8 * 3600_000);
        res.setHeader('Set-Cookie',cookie(token, 8 * 3600));
        return json({authenticated:true});
      }
      if (path.startsWith('/api/admin/')) {
        need(authenticated(), 401, '请先登录管理后台');
        if (path === '/api/admin/logout' && post) {
          sessions.delete(sid);
          res.setHeader('Set-Cookie',cookie('', 0));
          return json({authenticated:false});
        }
        if (path === '/api/admin/openlist' && post) {
          const input = await payload(req);
          need(authenticated(),401,'登录已失效');
          need(input.mappingId===undefined || input.mappingId===mappingId,409,'网盘设置已变更，请刷新页面');
          need(!configuring && !syncing,409,'请等待当前操作完成');
          configuring = true;
          try {
            let next, candidate;
            try {
              next = normalizeSettings(input,settings);
              if (input.skipMarkdown===true) next.skipMarkdown=true;
              candidate = openlist(env,site.origin,request,next);
            } catch (err) {
              throw new HttpError(400,err.message==='password' ? '请填写此地址和账号对应的密码。' :
                '请检查 OpenList 地址、账号和目录。地址应为独立的 HTTPS 站点，目录以 / 开头。');
            }
            const probe = await candidate.probe(input.detectBase===true).catch(err=>{
              if (err.message==='base') throw new HttpError(502,'无法识别账号根目录，请展开高级设置手动填写。');
              throw new HttpError(502,err.message==='login' ? '无法登录 OpenList，请检查站点地址、账号和密码。' :
                '已登录，但无法读取映射目录。请核对账号可见的路径和读取权限。');
            });
            need(authenticated(),401,'登录已失效');
            if (input.testOnly === true) return json(probe);
            const detected=probe.accountBase !== undefined && probe.accountBase!==next.accountBase;
            if (detected) next.accountBase=probe.accountBase;
            if (legacyId) {
              if (legacyId===identity(next)) next.legacyScope=true;
              else next.legacyId=legacyId;
            }
            if (detected || next.legacyScope) {
              candidate=openlist(env,site.origin,request,next);
            }
            const nextDb = openCatalog(candidate,next);
            const temp = settingsFile+'.'+random()+'.tmp';
            writeFileSync(temp,JSON.stringify(next),{mode:0o600, flag:'wx', flush:true});
            renameSync(temp,settingsFile);
            settings=next;
            source=candidate;
            db=nextDb;
            mappingId=random();
            invalidateCatalog();
            return json({total:probe.total,setup:setupStatus()});
          } finally { configuring=false; }
        }
        if (path === '/api/admin/sync' && read) return json({syncing,progress});
        if (path === '/api/admin/sync' && post) {
          need(!params.has('mapping') || params.get('mapping')===mappingId,409,'网盘设置已变更，请刷新页面');
          need(source && !configuring && !syncing, 409, '请先完成网盘配置并等待当前操作结束');
          syncing = true;
          progress = null;
          try {
            const stats = {};
            const full = params.get('mode') === 'full';
            const items = await source.list({full,stats,onProgress:status=>{progress=status;}}).catch(() => {
              throw new HttpError(502, '网盘目录读取失败，已保留上次同步结果');
            });
            need(authenticated(), 401, '登录已失效');
            db.replace(items);
            invalidateCatalog();
            const count=db.list(true).length;
            const summary={count,...(count<items.length ? {skipped:items.length-count} : {})};
            return json(autoPublish ? {...summary, visible:db.list().length, autoPublish:true,
              ...(source.recursive ? {stats} : {})} : summary);
          } finally { syncing = false; progress=null; }
        }
        if (path === '/api/admin/resources' && read) return json({
          resources:db.list(true).map(expose),
          setup:setupStatus()
        });
        const edit = path.match(/^\/api\/admin\/resources\/([a-f0-9]{32})$/);
        if (edit && req.method === 'PATCH') {
          const data = await payload(req);
          need(authenticated(), 401, '登录已失效');
          need(source && !configuring && !syncing,409,'请先完成网盘配置并等待当前操作结束');
          const updated = db.patch(edit[1],data);
          invalidateCatalog();
          return json(expose(updated));
        }
      }
      if (path === '/api/resources' && read) {
        const q = (params.get('q') || '').trim();
        const category = params.get('category') || '';
        need(q.length <= 256 && category.length <= 80);
        const rows = category ? publicRows().filter(x => x.category === category) : publicRows();
        return json({resources:searchResources(rows,q)});
      }
      const warm = path.match(/^\/api\/resources\/([a-f0-9]{32})\/prepare$/);
      if (warm && post) {
        const peer = await clientIp(req);
        const item = db.find(warm[1]);
        if (!proxySecret) prepare(item,peer,req.headers['user-agent']);
        res.writeHead(204);
        return res.end();
      }
      const detail = path.match(/^\/api\/resources\/([a-f0-9]{32})(\/share)?$/);
      if (detail && !detail[2] && read) return json(exposePublic(db.find(detail[1])));
      if (detail && detail[2] && post) {
        db.find(detail[1]);
        need(source.available, 503, '下载通道尚未配置');
        return json({url:site.origin + '/s/' + detail[1]});
      }
      const shortApi = path.match(/^\/api\/shares\/([A-Za-z0-9_-]{8})$/);
      if (shortApi && read) {
        const id = shareAliases.idFor(shortApi[1]);
        need(id,404,'资源不存在或已下架');
        return json(exposePublic(db.find(id)));
      }
      // Eight-character /s/ aliases are pages. Legacy 32-hex /s/ remains a download route.
      const shortShare = path.match(/^\/s\/([A-Za-z0-9_-]{8})\/?$/);
      const shared = path.match(/^\/share\/([a-f0-9]{32})\/?$/);
      if ((shortShare || shared) && read) {
        let status = 200, initial;
        try {
          const id = shortShare ? shareAliases.idFor(shortShare[1]) : shared[1];
          need(id,404,'资源不存在或已下架');
          initial = {resource:exposePublic(db.find(id))};
        } catch (err) {
          if (!(err instanceof HttpError) || err.status !== 404) throw err;
          status = 404;
        }
        return staticFile('/share.html', res, {status,initial});
      }
      need(path !== '/share.html' && !path.startsWith('/share/'), 404, '页面不存在');
      const official = path.match(/^\/official\/([a-f0-9]{32})$/);
      if (official && read) {
        download = true;
        const peer = await clientIp(req);
        const item = db.find(official[1]);
        const url = officialDownloadFor(item);
        need(limitDownloads && url,404,'未配置该资源的官网下载');
        takeDownload(req,res,peer);
        res.writeHead(302,{Location:url,'Content-Length':0});
        return res.end();
      }
      const delivery = path.match(/^\/(?:d|s)\/([a-f0-9]{32})$/);
      if (delivery && read) {
        download = true;
        const peer = await clientIp(req);
        const item = db.find(delivery[1]);
        need(source.available, 503, '下载通道尚未配置');
        const agent = req.headers['user-agent'];
        const key = prepareKey(item,peer,agent);
        const entry = prepared.get(key);
        const ready = entry?.item === item && entry.until > Date.now();
        need(ready || resolving < 10, 503, '下载通道繁忙，请稍后重试');
        takeDownload(req,res,peer);
        prepared.delete(key);
        let location = ready && await entry.promise;
        if (!location) {
          need(db.find(item.id) === item, 409, '资源已更新，请重试');
          need(resolving < 10, 503, '下载通道繁忙，请稍后重试');
          resolving++;
          try {
            location = await source.resolve(item,agent).catch(() => {
              throw new HttpError(502, '网盘暂未提供可用的直连地址，请稍后重试');
            });
          } finally { resolving--; }
        }
        // Re-check after async work; a hide or source change wins over an in-flight resolve.
        need(db.find(item.id) === item, 409, '资源已更新，请重试');
        res.writeHead(302, {Location:location, 'Content-Length':0});
        return res.end();
      }
      if (read && !/^\/(?:api|d|s|official)(?:\/|$)/.test(path)) {
        let initial;
        if (path === '/' || path === '/index.html') initial = {resources:publicRows()};
        const resource = path.match(/^\/resource\/([a-f0-9]{32})\/?$/);
        if (resource) {
          const item = publicRows().find(r => r.id === resource[1]);
          if (item) initial = {resource:item};
        }
        return staticFile(path,res,{initial,version:params.get('v')});
      }
      throw new HttpError(404, '接口不存在');
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      const message = err instanceof HttpError ? err.message : '服务暂时不可用';
      if (download && req.headers.accept?.includes('text/html')) {
        res.writeHead(status, {'Content-Type':'text/html; charset=utf-8'});
        return res.end('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>下载暂不可用</title><style>body{margin:15vh auto;padding:24px;max-width:34rem;color:#182636;font:16px/1.7 system-ui}a{color:#1557d7}</style><main><h1>下载暂不可用</h1><p>' + message + '</p><a href="/">返回软件库</a></main></html>');
      }
      json({error:message},status);
    }
  });
  server.once('close',()=>{shareAliases.close(); if (limiter) {clearInterval(rateCleanup); limiter.close();}});
  return {server,host,port};
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const {server,host,port} = createHub();
    server.listen(port,host,() => console.log('Software Hub listening on port ' + port));
  } catch {
    console.error('Startup failed: check origin, credentials, source scope and private STATE_DIR.');
    process.exitCode = 1;
  }
}
