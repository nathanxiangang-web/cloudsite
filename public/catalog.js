'use strict';
const params = new URLSearchParams(location.search);
const rootId = location.pathname.match(/^\/resource\/([^/]+)\/?$/)?.[1];
let category = params.get('category') || '';
let query = (params.get('q') || '').trim().slice(0,150);
let page = Math.max(1, parseInt(params.get('page'),10) || 1);
let records = [], controller, typing;
const pageSize = 24;

$('#help').onclick = ()=>$('#guide').showModal();
$('#search').value = query;
if (['size','title'].includes(params.get('sort'))) $('#sort').value = params.get('sort');
function updateUrl() {
  const values = new URLSearchParams();
  if (query) values.set('q',query);
  if (category) values.set('category',category);
  if ($('#sort').value !== 'modified') values.set('sort',$('#sort').value);
  if (page > 1) values.set('page',page);
  history.replaceState(null,'',values.size ? '/?'+values : '/');
}
function renderFilters(data) {
  const categories = [...new Set(data.map(r=>r.category).filter(Boolean))].sort((a,b)=>a.localeCompare(b,'zh'));
  if (category && !categories.includes(category)) categories.push(category);
  $('#filters').replaceChildren();
  for (const key of ['',...categories]) {
    const button = action(key || '全部','chip',key ? null : 'grid');
    button.setAttribute('aria-pressed',String(category === key));
    button.onclick = ()=>{
      category=key;
      [...$('#filters').children].forEach(n=>n.setAttribute('aria-pressed', String(button===n)));
      runSearch();
    };
    $('#filters').append(button);
  }
}
function submitQuery(e) {
  e?.preventDefault();
  clearTimeout(typing);
  query=$('#search').value.trim();
  page=1;
  load();
}
function runSearch() { submitQuery(); }
$('#searchForm').onsubmit = submitQuery;
$('#search').oninput = (evt)=>{
  clearTimeout(typing);
  if (!evt.isComposing) typing=setTimeout(runSearch,350);
};
$('#sort').onchange = ()=>{page=1; renderList();};
function card(r) {
  const a = el('a','card');
  a.href = '/resource/'+encodeURIComponent(r.id);
  a.onclick=e=>{
    if (!e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey) {
      try { sessionStorage.setItem('catalogBack',a.pathname); } catch {}
    }
  };
  const title = el('div','cardTitle'), copy = el('div','cardCopy');
  const heading = el('h3',null,label(r));
  heading.title=label(r);
  const tags = el('div','tags');
  for (const t of [r.category,version(r)].filter(Boolean)) tags.append(el('span',null,t));
  copy.append(heading,tags);
  title.append(logo(r),copy);
  const blurb = el('p','summary', r.description || r.filename || '打开详情查看文件信息');
  const meta = el('div','cardFoot');
  if (ext(r)) meta.append(el('span','ext',ext(r)));
  meta.append(el('span',null,formattedSize(r.size)),el('span','cardDate',dateLabel(r.modified)),icon('arrow'));
  a.append(title,blurb,meta);
  return a;
}
function renderList() {
  const rows = records.slice();
  const sort = $('#sort').value;
  const byTitle = new Intl.Collator('zh-CN',{numeric:true,sensitivity:'base'});
  rows.sort((a,b)=>(sort==='modified' ? stamp(b.modified)-stamp(a.modified) : sort==='size' ? b.size-a.size : 0) || byTitle.compare(label(a),label(b)));
  const total = Math.ceil(rows.length/pageSize);
  page = Math.min(page,total || 1);
  updateUrl();
  $('#listTitle').textContent = query ? '搜索结果' : category || '全部软件';
  $('#count').textContent = rows.length+' 款';
  if (rows.length) {
    const grid = el('div','cards');
    for (const item of rows.slice((page-1)*pageSize,page*pageSize)) grid.append(card(item));
    $('#results').replaceChildren(grid);
  } else if (query || category) {
    const reset = action('清空筛选','secondary');
    reset.onclick=()=>{category='';$('#search').value='';runSearch();};
    $('#results').replaceChildren(panel('没有匹配的软件','试试其他关键词，或移除分类限制。',reset));
  } else $('#results').replaceChildren(panel('软件库暂未上架资源','管理员同步并上架后，软件将出现在这里。'));
  pages($('#pages'),page,total,n=>{page=n; renderList(); $('#listTitle').scrollIntoView({block:'start'});});
}
async function load() {
  controller?.abort();
  const {signal} = controller = new AbortController();
  const results = $('#results');
  results.setAttribute('aria-busy','true');
  $('#count').textContent = '加载中…';
  $('#pages').replaceChildren();
  $('#sort').disabled=true;
  updateUrl();
  try {
    const full = !query && !category;
    const needCategories = !$('#filters').childElementCount && !full;
    const [data, base] = await Promise.all([
      request('/api/resources?'+new URLSearchParams({q:query,category}),'GET',null,signal),
      needCategories ? request('/api/resources','GET',null,signal) : null
    ]);
    if (signal.aborted) return;
    records = data.resources.filter(r=>r.visible!==false);
    if (base || full) renderFilters(base ? base.resources.filter(r=>r.visible!==false) : records);
    renderList();
    $('#sort').disabled=false;
  } catch (err) {
    if (signal.aborted) return;
    $('#count').textContent='';
    const retry = action('重试','secondary','refresh');
    retry.onclick=load;
    results.replaceChildren(panel('软件库加载失败',explain(err),retry));
  } finally {
    if (!signal.aborted) results.setAttribute('aria-busy','false');
  }
}
async function copyLink(value) {
  const dialog=$('#shareDialog');
  if (await writeShareLink(value)) {
    if (dialog.open) dialog.close();
    toast('已复制本站分享链接');
  } else {
    $('#shareValue').value=value;
    if (!dialog.open) dialog.showModal();
    $('#shareValue').focus();
    $('#shareValue').select();
    $('#clipboardNote').textContent='链接已选中，请按 Ctrl / ⌘ + C 或长按复制。';
  }
}
$('#copyAgain').onclick=()=>copyLink($('#shareValue').value);
$('#shareValue').onclick=()=>$('#shareValue').select();
async function detail(id) {
  const root=$('#detail');
  root.hidden=false;
  const back = action('返回软件库','back','back','/');
  try {
    if (sessionStorage.getItem('catalogBack')===location.pathname) {
      history.replaceState({fromCatalog:true},'');
      sessionStorage.removeItem('catalogBack');
    }
  } catch {}
  back.onclick=e=>{
    if (history.state?.fromCatalog && history.length>1 && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey) {
      e.preventDefault(); history.back();
    }
  };
  root.replaceChildren(back,el('p','muted','正在读取软件信息…'));
  try {
    const r=await request('/api/resources/'+encodeURIComponent(id));
    if (r?.id!==id || r.visible!==true) throw {status:404};
    document.title=label(r)+' · CloudSite';
    const top = el('div','detailHero');
    const info = el('div','detailTitle');
    info.append(el('div','overline',r.category || '软件'),el('h1',null,label(r)));
    const tags = el('div','tags');
    for (const t of [version(r),ext(r),formattedSize(r.size)].filter(Boolean)) tags.append(el('span',null,t));
    info.append(tags);
    top.append(logo(r),info);
    const split=el('div','split'), overview=el('div','paper'), sidebar=el('aside','paper');
    const lines=el('dl','fileLines');
    for (const [k,v] of [['文件名',r.filename],['版本',version(r)],['文件大小',formattedSize(r.size)],['文件格式',ext(r)],['更新日期',dateLabel(r.modified)]]) {
      lines.append(el('dt',null,k),el('dd',null,v || '未标注'));
    }
    if (r.description) overview.append(el('h2',null,'软件介绍'),el('p','prose',r.description));
    overview.append(el('h2',null,'文件信息'),lines);
    const button=action('分享','secondary','copy');
    button.onclick=()=>{
      $('#shareName').textContent=label(r);
      copyLink(shareUrl(r));
    };
    const preview=action('打开分享页','textBtn','share',shareUrl(r));
    sidebar.append(el('h2',null,'获取软件'),downloadActions(r),button,preview);
    const tips = action('查看下载说明','textBtn');
    tips.onclick=()=>$('#guide').showModal();
    sidebar.append(tips);
    split.append(overview,sidebar);
    root.replaceChildren(back,top,split);
  } catch(err) {
    const retry=action('重新加载','secondary','refresh');
    retry.onclick=()=>detail(id);
    root.replaceChildren(back,panel('无法打开软件详情',explain(err),retry));
  }
}
if (rootId) detail(rootId);
else {$('#catalog').hidden=false;load();}
