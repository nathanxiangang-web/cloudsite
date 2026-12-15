'use strict';
const adminApi = '/api/admin/';
const editor = $('#editor'), edit = $('#edit');
let rows=[], selected, filter='all', current=1, busy=false, revision=0;
const limit=30;
function loginScreen(message='') {
  revision++;
  editor.close();
  edit.reset();
  $('#login').reset();
  $('#dashboard').hidden=$('#logout').hidden=$('#sessionStatus').hidden=true;
  $('#login').hidden=false;
  $('#loginError').textContent=message;
  selected=null;
  rows=[];
  $('#rows').replaceChildren();
  $('#categories').replaceChildren();
  $('#find').value='';
  $('#fileName').textContent=$('#fileMeta').textContent='';
  $('#syncReport').hidden=true;
  filter='all'; current=1;
}
function handleError(error,node) {
  if (error.status===401) return loginScreen(explain(error));
  if (node) node.textContent=explain(error);
  else toast(explain(error));
}
async function session() {
  try {
    const me=await request(adminApi+'session');
    if (me.authenticated) await dashboard();
    else loginScreen();
  } catch(error) { loginScreen(explain(error)); }
}
$('#login').onsubmit=async e=>{
  e.preventDefault();
  const submit=$('#login button');
  submit.disabled=true;
  $('#loginError').textContent='';
  try {
    const me=await request(adminApi+'login','POST',{password:$('#password').value});
    $('#password').value='';
    if (me.authenticated) await dashboard();
  } catch(error) {
    $('#loginError').textContent=error.status===401?'管理密码错误，请重试。':explain(error);
  } finally {submit.disabled=false;}
};
$('#logout').onclick=async()=>{
  $('#logout').disabled=true;
  try {await request(adminApi+'logout','POST');loginScreen();}
  catch(error) {handleError(error);}
  finally {$('#logout').disabled=false;}
};
async function dashboard() {
  const myRevision=++revision;
  $('#dashboard').hidden=$('#logout').hidden=false;
  $('#login').hidden=$('#sessionStatus').hidden=true;
  $('#sync').disabled=$('#syncFull').disabled=true;
  rows=[];
  $('#rows').replaceChildren(el('p','muted','正在读取资源…'));
  $('#adminPages').replaceChildren();
  try {
    const data=await request(adminApi+'resources');
    if (myRevision!==revision) return;
    rows=data.resources;
    render();
  } catch(error) {
    if (myRevision!==revision) return;
    if (error.status===401) return handleError(error);
    const retry=action('重新加载','secondary','refresh');
    retry.onclick=dashboard;
    $('#rows').replaceChildren(panel('无法读取资源',explain(error),retry));
  } finally {if (myRevision===revision) $('#sync').disabled=$('#syncFull').disabled=false;}
}
function render() {
  const term=$('#find').value.toLowerCase().trim();
  const shown=rows.filter(r=>(filter==='all'||r.visible===(filter==='visible')) &&
    (!term || [r.filename,r.title,r.category,r.version].some(v=>v?.toLowerCase().includes(term))));
  const total=Math.ceil(shown.length/limit);
  current=Math.min(current,total || 1);
  const live=rows.filter(r=>r.visible).length;
  const counts={all:'全部 '+rows.length,visible:'已上架 '+live,hidden:'未上架 '+(rows.length-live)};
  for (const button of document.querySelectorAll('[data-status]')) {
    button.textContent=counts[button.dataset.status];
    button.setAttribute('aria-pressed',String(filter===button.dataset.status));
  }
  $('#disabledNotice').hidden=!rows.some(r=>r.visible && r.available===false && !r.officialDownload);
  const target=$('#rows');
  target.replaceChildren();
  if (!shown.length) {
    target.append(rows.length ? panel('没有匹配的资源','请修改搜索词或上架状态。') :
      panel('尚未同步资源','点击「同步网盘」读取已配置目录中的软件。'));
  } else {
    const header=el('div','row headRow');
    for (const key of ['软件 / 文件名','分类','大小','状态','操作']) header.append(el('span',null,key));
    target.append(header);
  }
  for (const r of shown.slice((current-1)*limit,current*limit)) {
    const row=el('div','row');
    const main=el('div','rowMain'), data=el('div','rowName');
    const name=el('strong',null,label(r));
    name.title=label(r);
    data.append(name,el('span','muted',r.filename));
    main.append(logo(r),data);
    const editButton=action('编辑','textBtn','edit');
    editButton.setAttribute('aria-label','编辑 '+label(r));
    editButton.disabled=busy;
    editButton.onclick=()=>openEdit(r);
    row.append(main,el('span','rowCategory',r.category),el('span','rowSize',formattedSize(r.size)),
      el('span',r.visible?'status live':'status',r.visible?'已上架':'未上架'),editButton);
    target.append(row);
  }
  pages($('#adminPages'),current,total,n=>{current=n;render();$('.adminPanel').scrollIntoView();});
}
for (const b of document.querySelectorAll('[data-status]')) b.onclick=()=>{if (!busy) {filter=b.dataset.status; current=1;render();}};
$('#find').oninput=()=>{if (!busy) {current=1;render();}};
async function syncDirectory(full){
  const report=$('#syncReport');
  const myRevision=revision;
  busy=true;
  $('#sync').disabled=$('#syncFull').disabled=true;
  report.hidden=false;
  report.className='notice';
  report.textContent='正在读取网盘目录，请勿重复同步…';
  render();
  try {
    const result=await request(adminApi+'sync'+(full?'?mode=full':''),'POST');
    if (myRevision!==revision) return;
    report.textContent=result.autoPublish ? '同步完成，共读取 '+result.count+' 个文件，已上架 '+result.visible+' 个。' : '同步完成，共读取 '+result.count+' 个文件。请核对未上架的软件。';
    if (result.stats) report.textContent+=' 复用 '+result.stats.emptyCacheHits+' 个近期空目录缓存。';
    busy=false;
    await dashboard();
  } catch(error) {
    if (myRevision!==revision) return;
    if (error.status===401) return handleError(error);
    report.className='notice error';
    report.textContent=error.status===502 ? '读取网盘失败，已保留上次同步结果。请检查目录与连接。' :
      error.status===409 ? '已有同步在进行，请稍后刷新。' : '暂时无法确认同步结果，请刷新后查看。';
  } finally {
    busy=false;
    if (myRevision===revision) {$('#sync').disabled=$('#syncFull').disabled=false;render();}
  }
}
$('#sync').onclick=()=>syncDirectory(false);
$('#syncFull').onclick=()=>syncDirectory(true);
function openEdit(r) {
  if (busy) return;
  selected=r;
  $('#fileName').textContent=r.filename;
  $('#fileMeta').textContent=formattedSize(r.size)+' · '+dateLabel(r.modified);
  $('#editError').textContent='';
  $('#categories').replaceChildren(...[...new Set(rows.map(r=>r.category).filter(Boolean))].map(c=>new Option(c,c)));
  for (const key of ['title','category','version','description']) edit.elements[key].value=r[key] || '';
  edit.elements.visible.checked=r.visible;
  editor.showModal();
}
editor.oncancel=e=>{if (busy) e.preventDefault();};
edit.onsubmit=async event=>{
  event.preventDefault();
  if (!selected || busy) return;
  const data={visible:edit.elements.visible.checked};
  for (const name of ['title','category','version','description']) data[name]=edit.elements[name].value.trim();
  if (!data.title || !data.category) {$('#editError').textContent='请填写软件名称和分类。';return;}
  busy=true;
  [...edit.elements].forEach(n=>n.disabled=true);
  try {
    const changed=await request(adminApi+'resources/'+encodeURIComponent(selected.id),'PATCH',data);
    Object.assign(selected,changed);
    editor.close();
    busy=false;
    render();
    toast(data.visible?'已保存，软件已上架。':'已保存，软件未上架。');
  } catch(error) {handleError(error,$('#editError'));}
  finally {busy=false;[...edit.elements].forEach(n=>n.disabled=false);}
};
window.addEventListener('pageshow',event=>{if (event.persisted) location.reload();});
session();
