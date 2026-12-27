import {searchResources} from './search.js';

const params = new URLSearchParams(location.search);
const resourceId = () => location.pathname.match(/^\/resource\/([a-f0-9]{32})\/?$/)?.[1];
const libraryTitle = document.title;
const byTitle = new Intl.Collator('zh-CN',{numeric:true,sensitivity:'base'});
const plainClick = e => !e.defaultPrevented && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey && e.button===0;
history.scrollRestoration = 'manual';
let category = params.get('category') || '';
let query = (params.get('q') || '').trim().slice(0,150);
let page = Math.max(1, parseInt(params.get('page'),10) || 1);
let records, loadedAt = 0, loading = false, typing;
const stale = () => Date.now()-loadedAt > 60_000;
const pageSize = 24;
const search=$('#search'), order=$('#sort'), picker=$('#category');
let preference=['size','title','modified'].includes(params.get('sort')) ? params.get('sort') : '';
const categoryIcons=new Map([['办公与文档','file'],['CAD与工程','ruler'],['多媒体','music'],['开发工具','code'],
  ['图像与设计','palette'],['网络与通信','globe'],['系统与装机','screen'],['游戏与娱乐','game']]);
const filters=new Map();

$('#help').onclick = ()=>$('#guide').showModal();
search.value=query;
if (/Mac|iPhone|iPad/.test(navigator.platform)) $('#shortcut').textContent='⌘ K';
function searchControls() {
  $('#clear').hidden=!search.value;
  $('#shortcut').hidden=!!search.value;
}
searchControls();
function updateUrl() {
  const values = new URLSearchParams();
  if (query) values.set('q',query);
  if (category) values.set('category',category);
  if (preference) values.set('sort',preference);
  if (page > 1) values.set('page',page);
  history.replaceState(history.state,'',values.size ? '/?'+values : '/');
}
function selectCategory(key) {
  category=key;
  submitQuery();
}
function renderFilters(data) {
  const categories = [...new Set(data.map(r=>r.category).filter(Boolean))].sort(byTitle.compare);
  if (category && !categories.includes(category)) categories.push(category);
  $('#filters').replaceChildren();
  picker.replaceChildren();
  filters.clear();
  for (const key of ['',...categories]) {
    const name=key || '全部软件';
    const button=action('','chip',key ? categoryIcons.get(key) || 'folder' : 'grid');
    const count=el('span','quantity');
    button.append(el('span','filterName',name),count);
    button.onclick=()=>selectCategory(key);
    $('#filters').append(button);
    const option=new Option(name,key);
    picker.append(option);
    filters.set(key,{button,count,option,name});
  }
}
picker.onchange=()=>selectCategory(picker.value);
function submitQuery(e) {
  e?.preventDefault();
  clearTimeout(typing);
  query=search.value.trim();
  searchControls();
  page=1;
  if (records) renderList();
  if (stale()) load();
}
$('#searchForm').onsubmit=submitQuery;
search.oninput=e=>{
  clearTimeout(typing);
  searchControls();
  if (!e.isComposing) typing=setTimeout(submitQuery,100);
};
search.oncompositionend=()=>{clearTimeout(typing);typing=setTimeout(submitQuery,100);};
function clearQuery() {
  search.value='';
  submitQuery();
  search.focus();
}
$('#clear').onclick=clearQuery;
document.addEventListener('keydown',e=>{
  if (resourceId() || e.isComposing || $('dialog[open]')) return;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase()==='k') {
    e.preventDefault(); search.focus(); search.select();
  } else if (e.key==='Escape' && e.target===search && search.value) {
    e.preventDefault(); clearQuery();
  }
});
order.onchange=()=>{preference=order.value==='relevance'?'':order.value; submitQuery();};

function card(r) {
  const row=el('li','resultRow');
  const a = el('a','card');
  a.href = '/resource/'+encodeURIComponent(r.id);
  a.onclick=e=>{
    if (!plainClick(e)) return;
    e.preventDefault();
    clearTimeout(typing);
    search.value=query;
    searchControls();
    history.replaceState({scroll:window.scrollY,focus:r.id},'');
    history.pushState({fromCatalog:true},'',a.pathname);
    showPage();
  };
  const copy=el('div','cardCopy');
  const heading=el('h3',null,label(r));
  heading.title=label(r);
  const subtitle=[r.category, r.version && !label(r).includes(r.version) ? version(r) : '', r.description].filter(Boolean);
  copy.append(heading,el('p','subtitle',subtitle.join(' · ') || r.filename));
  const info=el('div','fileMeta');
  info.append(el('span',null,formattedSize(r.size)),el('span',null,dateLabel(r.modified)));
  a.append(logo(r),copy,el('span','ext',ext(r) || '文件'),info,el('span','viewDetail','查看'));
  const share=action('','iconBtn','copy');
  share.title='复制分享链接';
  share.setAttribute('aria-label','复制 '+label(r)+' 的分享链接');
  share.onclick=()=>{$('#shareName').textContent=label(r);copyLink(shareUrl(r));};
  row.append(a,share);
  return row;
}
function renderList() {
  order.options[0].hidden=!query;
  order.value=preference || (query?'relevance':'modified');
  const matches=searchResources(records,query);
  const counts=new Map();
  for (const r of matches) counts.set(r.category,(counts.get(r.category)||0)+1);
  for (const [key,{button,count,option,name}] of filters) {
    const amount=key ? counts.get(key)||0 : matches.length;
    button.setAttribute('aria-pressed',String(category===key));
    count.textContent=amount;
    option.textContent=name+' ('+amount+')';
  }
  picker.value=category;
  const rows=category ? matches.filter(r=>r.category===category) : matches;
  const sort=order.value;
  if (sort!=='relevance') rows.sort((a,b)=>(sort==='modified' ? stamp(b.modified)-stamp(a.modified) :
    sort==='size' ? b.size-a.size : 0) || byTitle.compare(label(a),label(b)));
  const total = Math.ceil(rows.length/pageSize);
  page = Math.min(page,total || 1);
  updateUrl();
  $('#listTitle').textContent=category || (query?'搜索结果':'全部软件');
  $('#count').textContent=rows.length+' 项';
  if (rows.length) {
    const list=el('ul','cards');
    for (const item of rows.slice((page-1)*pageSize,page*pageSize)) list.append(card(item));
    $('#results').replaceChildren(list);
  } else if (category && matches.length) {
    const reset=action('查看全部 '+matches.length+' 项','secondary');
    reset.onclick=()=>selectCategory('');
    $('#results').replaceChildren(panel('当前分类没有匹配项','其他分类中有符合条件的软件。',reset));
  } else if (query || category) {
    const reset=action('清空筛选','secondary');
    reset.onclick=()=>{category=''; clearQuery();};
    $('#results').replaceChildren(panel('没有匹配的软件','试试更短的名称，或用空格分开名称和版本。',reset));
  } else $('#results').replaceChildren(panel('软件库暂未上架资源','软件上架后会显示在这里。'));
  pages($('#pages'),page,total,n=>{page=n; renderList(); $('#resultBar').scrollIntoView({block:'start'});});
}
function setRecords(data) {
  loadedAt=Date.now();
  records=data.filter(r=>r.visible===true);
  renderFilters(records);
  renderList();
  order.disabled=false;
}
async function load() {
  if (loading) return;
  loading=true;
  const results = $('#results');
  if (!records) {
    results.setAttribute('aria-busy','true');
    $('#count').textContent = '加载中…';
    $('#sort').disabled=true;
  }
  try {
    const data = await request('/api/resources');
    if (!resourceId()) {
      const firstLoad = !records;
      if (!firstLoad && JSON.stringify(records)===JSON.stringify(data.resources)) {
        loadedAt=Date.now();
        return;
      }
      setRecords(data.resources);
      if (firstLoad && history.state?.scroll != null) restorePosition();
    }
  } catch (err) {
    if (records || resourceId()) return;
    $('#count').textContent='';
    const retry = action('重试','secondary','refresh');
    retry.onclick=load;
    results.replaceChildren(panel('软件库加载失败',explain(err),retry));
  } finally {
    loading=false;
    results.setAttribute('aria-busy','false');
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
function goBack(e) {
  if (history.state?.fromCatalog && history.length>1 && plainClick(e)) {
    e.preventDefault();
    history.back();
  }
}
async function detail(id, item) {
  const root=$('#detail');
  root.hidden=false;
  const back = action('返回软件库','back','back','/');
  back.onclick=goBack;
  if (!item) root.replaceChildren(back,el('p','muted','正在读取软件信息…'));
  try {
    const r=item || await request('/api/resources/'+encodeURIComponent(id));
    if (resourceId()!==id) return;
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
    if (resourceId()!==id) return;
    const retry=action('重新加载','secondary','refresh');
    retry.onclick=()=>detail(id);
    root.replaceChildren(back,panel('无法打开软件详情',explain(err),retry));
  }
}
function restorePosition() {
  const {scroll,focus}=history.state || {};
  if (/^[a-f0-9]{32}$/.test(focus)) {
    $('#results a[href="/resource/'+focus+'"]')?.focus({preventScroll:true});
  }
  window.scrollTo(0,scroll || 0);
}
function showPage(first=false) {
  const id=resourceId();
  $('#catalog').hidden=!!id;
  $('#detail').hidden=!id;
  if (id) {
    const item = first ? initialData.resource : !stale() && records?.find(r=>r.id===id);
    detail(id,item);
    if (!first) $('#main').focus({preventScroll:true});
    window.scrollTo(0,0);
    return;
  }
  document.title=libraryTitle;
  if (first && initialData.resources) setRecords(initialData.resources);
  // Keep the rendered grid alive: history traversal needs no fetch or rebuild.
  if (records) restorePosition();
  if (stale()) load();
}
document.querySelectorAll('.siteHeader a[href="/"]').forEach(a=>a.onclick=goBack);
window.addEventListener('popstate',()=>showPage());
showPage(true);
