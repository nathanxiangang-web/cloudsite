'use strict';
const $ = selector => document.querySelector(selector);
const initialData = JSON.parse($('#initial')?.textContent || '{}');
function el(tag, cls, value) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (value != null) n.textContent = value;
  return n;
}
const strokes = {
  settings:'M3 7h4m4 0h10M3 17h10m4 0h4M7 7a2 2 0 1 0 4 0 2 2 0 1 0-4 0m6 10a2 2 0 1 0 4 0 2 2 0 1 0-4 0',
  folder:'M3 6a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z',
  help:'M22 12a10 10 0 1 0-20 0 10 10 0 0 0 20 0M9 9a3 3 0 1 1 4 2.8c-1 .4-1 1-1 2M12 17h.01',
  game:'M8 6h8c3 0 4 2 5 7l1 5c-.2 2-2.2 3-4 1l-3-3H9l-3 3c-2 2-4 1-4-1l1-5c1-5 2-7 5-7zM6 11h4M8 9v4M15 12h.2M18 10h.2',
  ruler:'M3 15 15 3l6 6L9 21zM7 11l2 2m1-5 3 3m0-6 2 2',
  search:'M17 17l4 4 M19 11a8 8 0 1 0-16 0 8 8 0 1 0 16 0',
  download:'M12 3v12m-5-5 5 5 5-5M3 15v5h18v-5',
  share:'M9 8h8v8M17 8 7 18 M14 3h7v7M5 5H3v16h16v-3',
  close:'M6 6l12 12 M6 18 18 6',
  back:'M20 12H4m7 7-7-7 7-7',
  arrow:'M4 12h16m-7-7 7 7-7 7',
  sort:'M3 5h12M3 11h9M3 17h6M18 8v13m-4-4 4 4 4-4',
  file:'M5 2h9l5 5v15H5ZM14 2v6h5M9 13h6m-6 4h5',
  archive:'M3 3h18v5H3zM5 8v13h14V8m-9 5h4',
  grid:'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  box:'M3 7l9-5 9 5v10l-9 5-9-5zM3 7l9 5 9-5m-9 5v10M7.5 4.5l9 5',
  screen:'M2 4h20v13H2zM12 18v3m-5 0h10',
  code:'M7 7l-5 5 5 5m10-10 5 5-5 5m-4-13-3 16',
  refresh:'M21 9a9 9 0 0 0-16-3l-2 3m0-6v6h6m-6 6a9 9 0 0 0 16 3l2-3m0 6v-6h-6',
  lock:'M5 10h14v12H5zm3 0V7a4 4 0 0 1 8 0v3m-4 5v2',
  edit:'M4 16 17 3l4 4L8 20l-5 1zM14 6l4 4',
  check:'M4 13l5 5L20 6',
  music:'M9 18V5l11-2v13M9 18a3 3 0 1 1-6 0 3 3 0 0 1 6 0m11-2a3 3 0 1 1-6 0 3 3 0 0 1 6 0',
  palette:'M12 2a10 10 0 0 0 0 20c4 0-2-7 3-7h4c5 0 4-13-7-13zm-4 8h.2m4-3h.2m4 3h.2',
  globe:'M22 12a10 10 0 1 0-20 0 10 10 0 1 0 20 0M2 12h20M12 2c-6 5-6 15 0 20 6-5 6-15 0-20',
  copy:'M8 8h13v13H8zM16 5V3H3v13h2'
};
function icon(name) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns,'svg');
  svg.setAttribute('viewBox','0 0 24 24');
  svg.setAttribute('aria-hidden','true');
  svg.setAttribute('class','lineIcon');
  const path = document.createElementNS(ns,'path');
  path.setAttribute('d',strokes[name] || strokes.box);
  svg.append(path);
  return svg;
}
function action(label, cls, glyph, href) {
  const a = el(href ? 'a' : 'button', cls);
  if (href) a.href = href;
  else a.type = 'button';
  if (glyph) a.append(icon(glyph));
  a.append(document.createTextNode(label));
  return a;
}
function formattedSize(n) {
  if (n == null || n === '' || !Number.isFinite(Number(n)) || n < 0) return '大小未知';
  let i = 0;
  while (n >= 1024 && i < 5) { n /= 1024; i++; }
  return Number(Number(n).toFixed(i ? 2 : 0)) + ' ' + ['B','KB','MB','GB','TB','PB'][i];
}
function stamp(value) {
  if (!value) return 0;
  if (typeof value === 'number') return value < 1e11 ? value*1000 : value;
  return Date.parse(value) || 0;
}
const dateFormatter = new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'});
function dateLabel(value) {
  const time = stamp(value);
  if (!time) return '日期未知';
  return dateFormatter.format(time);
}
function label(r) { return r.title || r.filename || '未命名软件'; }
function version(r) { return r.version ? (/^v/i.test(r.version) ? r.version : (/^\d/.test(r.version) ? 'v' : '') + r.version) : ''; }
function ext(r) { return (r.ext || '').replace(/^\./,'').toUpperCase(); }
function fileFacts(r) {
  const lines=el('dl','fileLines');
  for (const [name,value] of [['文件名',r.filename],['版本',version(r)],['文件大小',formattedSize(r.size)],
    ['文件格式',ext(r)],['更新时间',dateLabel(r.modified)]]) {
    const dd=el('dd',null,value || '未标注');
    dd.dir='auto';
    lines.append(el('dt',null,name),dd);
  }
  return lines;
}
const categories=new Map([
  ['办公与文档',['file',0]], ['CAD与工程',['ruler',1]], ['多媒体',['music',3]], ['开发工具',['code',2]],
  ['图像与设计',['palette',1]], ['网络与通信',['globe',4]], ['系统与装机',['screen',0]], ['游戏与娱乐',['game',3]]
]);
function logo(r) {
  const [glyph,hue]=categories.get(r.category) || (/^(zip|rar|7z|iso|img)$/i.test(r.ext)?['archive',1]:['box',0]);
  const tile=el('div','tile hue'+hue);
  tile.append(icon(glyph));
  return tile;
}
async function request(path, method='GET', data, signal) {
  const options = {method,signal,credentials:'same-origin',cache:'no-store',redirect:'error',headers:{Accept:'application/json'}};
  if (method !== 'GET') {
    options.headers['Content-Type']='application/json';
    options.body = JSON.stringify(data || {});
  }
  const response = await fetch(path,options);
  const result = await response.json().catch(()=>null);
  if (!response.ok || !result) {
    const error = new Error('请求失败');
    error.status = response.status;
    error.reason = typeof result?.error === 'string' ? result.error : '';
    throw error;
  }
  return result;
}
function explain(err) {
  // Never echo upstream diagnostics, paths, or signed URLs as page text.
  if (err.status === 401) return '登录已失效，请重新登录。';
  if (err.status === 404) return '没有找到此资源，可能已下架。';
  if (err.status === 429) return '操作过于频繁，请稍后再试。';
  if (err.status === 403) return '当前操作未获授权。';
  if (err.status === 409) return '资源状态已变化，请刷新后重试。';
  if (err.status === 400 || err.status === 422) return '请检查填写内容与长度后重试。';
  if (!err.status) return '未能连接到服务，请检查网络并重试。';
  return '服务暂时不可用，请稍后重试。';
}
function panel(title, description, button) {
  const p = el('div','state');
  p.append(icon('box'),el('h3',null,title),el('p',null,description));
  if (button) p.append(button);
  p.setAttribute('role','status');
  return p;
}
let timeout;
function toast(message) {
  clearTimeout(timeout);
  $('#toast').textContent = message;
  $('#toast').hidden = false;
  timeout = setTimeout(()=>$('#toast').hidden = true, 3100);
}
function pages(target, current, total, go) {
  target.replaceChildren();
  if (total <= 1) return;
  const previous = action('上一页','secondary'), next = action('下一页','secondary');
  previous.disabled = current <= 1;
  next.disabled = current >= total;
  previous.onclick = ()=>go(current-1);
  next.onclick = ()=>go(current+1);
  const bar = el('div','pager');
  bar.append(previous,el('span',null,current+' / '+total),next);
  target.append(bar);
}
document.querySelectorAll('[data-icon]').forEach(n=>n.prepend(icon(n.dataset.icon)));
document.querySelectorAll('[data-close]').forEach(n=>n.onclick=()=>n.closest('dialog').close());

// Short /s/ codes open the share page, not a download or an upstream redirect.
function shareUrl(resource) {
  if (/^[A-Za-z0-9_-]{8}$/.test(resource.shareCode || ''))
    return new URL('/s/'+resource.shareCode,location.origin).href;
  if (!/^[a-f0-9]{32}$/.test(resource.id)) throw new Error('无效的资源编号');
  return new URL('/share/'+resource.id,location.origin).href;
}
async function writeShareLink(value) {
  try {
    await navigator.clipboard.writeText(value);
    return true;
  } catch {
    // LAN HTTP may not expose navigator.clipboard. Only copy on an explicit click.
    const focus=document.activeElement;
    const field=el('textarea','shareScratch');
    field.readOnly=true;
    field.value=value;
    field.setAttribute('aria-label','分享链接');
    document.body.append(field);
    try {
      field.focus({preventScroll:true});
      field.select();
      return document.execCommand('copy')===true;
    } catch {return false;}
    finally {
      field.remove();
      focus?.focus({preventScroll:true});
    }
  }
}
function downloadLink(r,compact=false) {
  const id=encodeURIComponent(r.id);
  const link=action('',compact?'quickDownload':'primary','download','/d/'+id);
  const text=compact?'下载':'立即下载';
  const caption=el('span',null,text);
  link.append(caption);
  if (compact) {
    link.setAttribute('aria-label','下载 '+label(r));
    link.title='下载 '+r.filename;
  } else {
    // Only warm an open, visible detail or share page.
    setTimeout(()=>{
      if (!link.isConnected || document.hidden || link.closest('[hidden],[aria-busy=true]')) return;
      fetch('/api/resources/'+id+'/prepare',{method:'POST',cache:'no-store',redirect:'error',
        credentials:'same-origin',referrerPolicy:'same-origin'}).catch(()=>{});
    },200);
  }
  link.onclick=e=>{
    if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
    if (link.hasAttribute('aria-busy')) return e.preventDefault();
    link.setAttribute('aria-busy','true');
    caption.textContent=compact?'连接中':'正在连接…';
    setTimeout(()=>{link.removeAttribute('aria-busy');caption.textContent=text;},3200);
  };
  return link;
}
function downloadActions(r) {
  const group=el('div','downloadActions');
  const ready=r.available===true;
  const download=ready ? downloadLink(r) : action('暂不可下载','primary','download');
  if (!ready) download.disabled=true;
  if (ready || !r.officialDownload) group.append(download);
  if (r.officialDownload) {
    const official=action('官网下载（最新版）','primary','download','/official/'+encodeURIComponent(r.id));
    official.target='_blank';
    official.rel='noopener noreferrer';
    group.append(official,el('p','muted','官网提供最新版，可能与网盘存档版本不同。'));
  }
  if (ready) group.append(el('p','muted','由网盘提供文件，可在浏览器下载列表中查看进度。'));
  else if (!r.officialDownload) group.append(el('p','muted','暂时不能下载，仍可复制链接分享文件信息。'));
  return group;
}
