import {searchResources} from './search.js';
const adminApi = '/api/admin/';
const editor = $('#editor'), edit = $('#edit');
const connection=$('#connectionForm'), fields=connection.elements;
let setup, refreshTimer;
let rows=[], selected, filter='all', current=1, busy=false, revision=0;
const limit=30;
function loginScreen(message='') {
  revision++;
  clearTimeout(refreshTimer);
  busy=false;
  setup=null;
  connection.reset();
  connection.hidden=true;
  $('#firstSync').hidden=$('#steps').hidden=$('.adminPanel').hidden=true;
  $('#mappedRoot').textContent=$('#connectionReport').textContent='';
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
  clearTimeout(refreshTimer);
  const myRevision=++revision;
  let syncing=false;
  $('#dashboard').hidden=$('#logout').hidden=false;
  $('#login').hidden=$('#sessionStatus').hidden=true;
  setBusy(true);
  rows=[];
  $('#rows').replaceChildren(el('p','muted','正在读取资源…'));
  $('#adminPages').replaceChildren();
  try {
    const data=await request(adminApi+'resources');
    if (myRevision!==revision) return;
    rows=data.resources;
    setup=data.setup;
    syncing=setup.syncing;
    showSettings(!setup.configured);
    if (setup.syncing) {
      showReport('正在同步目录，完成后会自动刷新。');
      monitorSync(myRevision,true);
    } else if ($('#syncReport').dataset.polling) {
      showReport('同步已结束，请核对资源列表。');
    }
    $('#syncReport').dataset.polling=setup.syncing?'yes':'';
    render();
  } catch(error) {
    if (myRevision!==revision) return;
    if (error.status===401) return handleError(error);
    connection.hidden=$('#firstSync').hidden=$('#steps').hidden=$('.adminTop .adminActions').hidden=true;
    $('.adminPanel').hidden=false;
    $('.controls').hidden=true;
    const retry=action('重新加载','secondary','refresh');
    retry.onclick=dashboard;
    $('#rows').replaceChildren(panel('无法读取资源',explain(error),retry));
  } finally {if (myRevision===revision) setBusy(syncing);}
}
function setBusy(value) {
  busy=value;
  for (const button of document.querySelectorAll('#dashboard button:not(.pager button),#dashboard input')) button.disabled=value;
  $('#dashboard').setAttribute('aria-busy',String(value));
}
function showReport(message,failed=false) {
  const report=$('#syncReport');
  report.hidden=false;
  report.className=failed?'notice error':'notice';
  report.textContent=message;
}
function monitorSync(myRevision,resume=false) {
  clearTimeout(refreshTimer);
  refreshTimer=setTimeout(async()=>{
    if (revision!==myRevision || !busy) return;
    try {
      const {syncing,progress}=await request(adminApi+'sync');
      if (revision!==myRevision || !busy) return;
      if (!syncing) {
        if (resume) await dashboard();
        return;
      }
      if (progress) showReport('已读取 '+progress.directories+' / '+progress.discovered+' 个目录，找到 '+progress.files+' 个文件。');
    } catch(error) {
      if (revision!==myRevision || !busy) return;
      if (error.status===401) return loginScreen(explain(error));
      if (resume) return dashboard();
    }
    monitorSync(myRevision,resume);
  },2000);
}
function showSettings(open) {
  $('.adminTop .adminActions').hidden=false;
  const first=!setup.synced;
  $('#adminTitle').textContent=first?'设置软件库':'资源管理';
  $('#configure').hidden=!setup.configured || open;
  $('#configure').setAttribute('aria-expanded',String(open));
  $('#steps').hidden=!first;
  const step=open?0:1;
  [...$('#steps').children].forEach((node,n)=>{
    if (n===step) node.setAttribute('aria-current','step');
    else node.removeAttribute('aria-current');
    node.classList.toggle('done',n<step);
  });
  connection.hidden=!open;
  $('#firstSync').hidden=open || !first;
  $('.adminPanel').hidden=open || first;
  $('.controls').hidden=false;
  $('#sync').hidden=$('#syncFull').hidden=open || first;
  $('#cancelConfiguration').hidden=!setup.configured;
  $('#connectionReport').textContent='';
  connection.reset();
  if (open) {
    $('#syncReport').hidden=true;
    for (const key of ['url','username','root','accountBase']) fields[key].value=setup.connection?.[key] || '';
    fields.skipMarkdown.checked=setup.connection ? !!setup.connection.skipMarkdown : true;
    $('#baseDetails').open=false;
    checkIdentity();
  } else {
    $('#mappedRoot').textContent=setup.connection.root;
    $('#publishMode').textContent=(setup.recursive?'将读取此目录及其子目录。':'只读取服务器指定的目录。')+
      (setup.autoPublish?'同步会自动上架文件，请先确认这些内容可以公开。':'同步后文件默认未上架。请在列表中编辑并勾选「上架到软件库」。');
    $('#syncHint').textContent=(!rows.length?'目录中没有可导入的文件。请检查网盘设置，添加文件后再全量复核。':
      rows.some(r=>r.visible)?'快速同步会复用近期空目录记录。刚向空目录添加文件时，请用全量复核。':
      '当前没有公开资源。点击「编辑」核对文件，勾选「上架到软件库」并保存。');
  }
}
function checkIdentity() {
  const previous=setup.connection;
  const changed=key=>fields[key].value.trim().replace(/\/$/,'')!==(previous?.[key] || '').replace(/\/$/,'');
  const same=previous?.username && !changed('url') && fields.username.value.trim()===previous.username;
  fields.password.required=!same;
  fields.password.placeholder=same?'留空保留原密码':'OpenList 登录密码';
  $('#mappingWarning').hidden=!previous || !!(same && !changed('root') && !changed('accountBase'));
  $('#connectionReport').textContent='';
}
connection.oninput=e=>{
  if (e.target===fields.url || e.target===fields.username) {
    fields.accountBase.value='';
    fields.password.value='';
  }
  checkIdentity();
};
$('#configure').onclick=()=>{showSettings(true);fields.url.focus();};
$('#cancelConfiguration').onclick=()=>{showSettings(false);$('#configure').focus();};
$('#testConnection').onclick=()=>{if (connection.reportValidity()) configure(true);};
connection.onsubmit=e=>{e.preventDefault(); configure(false);};
async function configure(testOnly) {
  if (busy) return;
  const myRevision=revision;
  const data=Object.fromEntries(new FormData(connection));
  const report=$('#connectionReport');
  report.className='muted';
  report.textContent='正在验证账号和目录读取权限…';
  setBusy(true);
  try {
    const result=await request(adminApi+'openlist','POST',{
      ...data,testOnly,mappingId:setup.mappingId,detectBase:!data.accountBase,skipMarkdown:fields.skipMarkdown.checked
    });
    if (myRevision!==revision) return;
    if (testOnly) {
      report.className='success';
      report.textContent='连接成功，当前目录有 '+result.total+' 项。'+
        (result.accountBase?'已识别账号根目录 '+result.accountBase+'。':'')+'尚未保存。';
      return;
    }
    fields.password.value='';
    filter='all'; current=1; $('#find').value='';
    toast('已保存网盘设置');
    await dashboard();
  } catch(error) {
    if (myRevision!==revision) return;
    if (error.status===401) return loginScreen(explain(error));
    report.className='error';
    report.textContent=error.status===409?'网盘设置或同步状态已变更，请刷新后重试。':
      [400,502].includes(error.status) && error.reason ? error.reason : explain(error);
  } finally { if (myRevision===revision) setBusy(false); }
}
function render() {
  const shown=searchResources(rows.filter(r=>filter==='all'||r.visible===(filter==='visible')), $('#find').value);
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
    if (rows.length) {
      const reset=action('清空筛选','secondary');
      reset.onclick=()=>{filter='all'; current=1; $('#find').value=''; render();};
      target.append(panel('没有匹配的资源','试试更短的关键词，或查看全部上架状态。',reset));
    }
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
    editButton.onclick=()=>openEdit(r);
    row.append(main,el('span','rowCategory',r.category),el('span','rowSize',formattedSize(r.size)),
      el('span',r.visible?'status live':'status',r.visible?'已上架':'未上架'),editButton);
    target.append(row);
  }
  pages($('#adminPages'),current,total,n=>{current=n;render();$('.adminPanel').scrollIntoView();});
}
for (const b of document.querySelectorAll('[data-status]')) b.onclick=()=>{if (!busy) {filter=b.dataset.status; current=1;render();}};
$('#find').oninput=e=>{if (!busy && !e.isComposing) {current=1;render();}};
$('#find').oncompositionend=()=>{current=1;render();};
async function syncDirectory(full){
  if (busy) return;
  const report=$('#syncReport');
  const myRevision=revision;
  setBusy(true);
  showReport('正在读取网盘目录，大型目录可能需要几分钟…');
  monitorSync(myRevision);
  try {
    const result=await request(adminApi+'sync?mapping='+encodeURIComponent(setup.mappingId)+(full?'&mode=full':''),'POST');
    if (myRevision!==revision) return;
    report.textContent='同步完成，收录 '+result.count+' 个文件。'+(result.autoPublish ? '已上架 '+result.visible+' 个。' : '请核对未上架的软件。');
    if (result.skipped) report.textContent+=' 跳过 '+result.skipped+' 个说明文件。';
    if (result.stats) report.textContent+=' 复用 '+result.stats.emptyCacheHits+' 个近期空目录缓存。';
    await dashboard();
  } catch(error) {
    if (myRevision!==revision) return;
    if (error.status===401) return handleError(error);
    report.className='notice error';
    report.textContent=error.status===502 ? '读取网盘失败。请在「网盘设置」中测试连接，核对映射目录后重试。已有索引保持不变。' :
      error.status===409 ? '网盘设置或同步状态已变更，请核对后再试。' : '暂时无法确认同步结果，请刷新后查看。';
    if (error.status===409) await dashboard();
  } finally {
    if (myRevision===revision) {clearTimeout(refreshTimer);setBusy(false);}
  }
}
$('#sync').onclick=()=>syncDirectory(false);
$('#syncFull').onclick=()=>syncDirectory(true);
$('#syncFirst').onclick=()=>syncDirectory(true);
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
