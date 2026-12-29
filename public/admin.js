import {searchResources} from './search.js';
const adminApi = '/api/admin/';
const editor = $('#editor'), edit = $('#edit');
const connection=$('#connectionForm'), fields=connection.elements;
let setup, refreshTimer, preview;
if (initialData.firstRun) history.replaceState(null,'','/admin');
let rows=[], selected, filter='all', current=1, busy=false, revision=0;
const limit=30;
function loginScreen(message='') {
  revision++;
  clearTimeout(refreshTimer);
  busy=false;
  const first=setup ? !setup.configured : initialData.firstRun;
  setup=null;
  connection.hidden=true;
  clearConnection();
  $('#steps').hidden=$('.adminPanel').hidden=true;
  editor.close();
  edit.reset();
  $('#login').reset();
  $('#loginTitle').textContent=first?'初始化 CloudSite':'管理员登录';
  document.title=first?'初始化 CloudSite':'管理员登录 · CloudSite';
  $('#loginHint').textContent=first?'使用部署时设置的管理密码登录。可在 deploy/.env 中查看 ADMIN_PASSWORD。':
    '登录后可同步目录、管理资源和修改网盘设置。';
  $('#login button').textContent=first?'开始设置':'登录后台';
  $('.toLibrary').hidden=!!first;
  $('#dashboard').hidden=$('#logout').hidden=$('#sessionStatus').hidden=true;
  $('#login').hidden=false;
  $('#loginError').textContent=message;
  selected=null;
  rows=[];
  $('#rows').replaceChildren();
  $('#categories').replaceChildren();
  resetFilters();
  $('#fileName').textContent=$('#fileMeta').textContent='';
  $('#syncReport').hidden=true;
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
    $('.toLibrary').hidden=!setup.configured;
    showSettings(!setup.configured && !syncing);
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
    connection.hidden=$('#steps').hidden=$('.adminTop .adminActions').hidden=true;
    $('.adminPanel').hidden=false;
    $('.controls').hidden=true;
    const retry=action('重新加载','secondary','refresh');
    retry.onclick=dashboard;
    $('#rows').replaceChildren(panel('无法读取资源',explain(error),retry));
  } finally {if (myRevision===revision) setBusy(syncing);}
}
function setBusy(value) {
  busy=value;
  for (const button of document.querySelectorAll('#dashboard button:not(.pager button),#dashboard input,#dashboard select')) button.disabled=value;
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
      if (!syncing && resume) return dashboard();
      if (progress) {
        const message='已读取 '+progress.directories+' / '+progress.discovered+' 个目录，找到 '+progress.files+' 个文件。';
        if (connection.hidden) showReport(message);
        else $('#connectionReport').textContent=message;
      }
    } catch(error) {
      if (revision!==myRevision || !busy) return;
      if (error.status===401) return loginScreen(explain(error));
      if (resume) return dashboard();
    }
    monitorSync(myRevision,resume);
  },2000);
}
function clearConnection() {
  preview=null;
  connection.reset();
  fields.folder.replaceChildren();
  $('#verified').replaceChildren();
  $('#connectionReport').textContent='';
  $('#baseDetails').open=false;
}
function showSettings(open) {
  clearConnection();
  const first=!setup.configured;
  const heading=open ? (first?'设置软件库':'网盘设置') : '资源管理';
  $('#adminTitle').textContent=heading;
  document.title=heading+' · CloudSite';
  $('#adminSummary').textContent=open || first ? '' :
    (setup.connection.root==='/'?'账号根目录':setup.connection.root)+' · '+(setup.autoPublish?'同步后自动上架':'新文件需手动上架');
  $('.adminTop .adminActions').hidden=open || first;
  $('#configure').setAttribute('aria-expanded',String(open));
  $('#steps').hidden=!first || !open;
  connection.hidden=!open;
  $('.adminPanel').hidden=open || first;
  $('.controls').hidden=false;
  if (open) {
    $('#syncReport').hidden=true;
    $('#cancelConfiguration').hidden=first;
    if (setup.connection) {
      for (const key of ['url','username','root','accountBase']) fields[key].value=setup.connection[key];
      fields.fileMode.value=setup.connection.softwareOnly?'software':setup.connection.skipMarkdown?'no-md':'all';
    }
    fields.autoPublish.checked=setup.autoPublish;
    showStep(false);
  } else {
    $('#syncHint').textContent=!setup.synced?'网盘已连接。点击「全量复核」导入文件。':
      !rows.length?'当前目录没有可导入的文件。添加文件后请全量复核。':
      rows.some(r=>r.visible)?'空目录新增文件后，请使用「全量复核」。':
      '目前没有公开资源。点击「编辑」，勾选「上架到软件库」并保存。';
  }
}
function showStep(review) {
  $('#credentials').hidden=review;
  $('#review').hidden=$('#previous').hidden=!review;
  $('#connectionReport').textContent='';
  [...$('#steps').children].forEach((node,i)=>{
    if (i===Number(review)) node.setAttribute('aria-current','step');
    else node.removeAttribute('aria-current');
    node.classList.toggle('done',i<Number(review));
  });
  if (review) {
    $('#verified').replaceChildren(icon('check'),document.createTextNode(fields.username.value.trim()+' · '+new URL(fields.url.value).host));
    fields.folder.replaceChildren(...[preview.root,...preview.folders].map(path=>
      new Option(path==='/'?'全部目录（/）':path,path)));
    $('#folderHint').textContent='当前层级有 '+preview.total+' 项。将同步所选目录及其子目录。'+
      (preview.more?'仅列出首页子目录，其他路径可在高级设置中填写。':'');
    reviewOptions();
  } else {
    requirePassword();
    $('#saveConnection').textContent='检查连接';
  }
}
function requirePassword() {
  const last=setup.connection;
  const same=last?.username && fields.url.value.trim().replace(/\/$/,'')===last.url &&
    fields.username.value.trim()===last.username;
  fields.password.required=!same;
  fields.password.placeholder=same?'留空保留原密码':'OpenList 登录密码';
}
function reviewOptions() {
  const last=setup.connection;
  const changed=last && (new URL(fields.url.value).origin!==last.url ||
    fields.username.value.trim()!==last.username || fields.folder.value!==last.root ||
    (preview.accountBase ?? fields.accountBase.value)!==last.accountBase);
  $('#mappingWarning').hidden=!changed;
  $('#saveConnection').textContent=changed || !setup.synced?'保存并同步':'保存设置';
  $('#publishMode').textContent=fields.autoPublish.checked ?
    '同步后访客可直接下载。请确认目录中的文件可以公开，手动下架的资源会保持下架。' :
    '新文件需在后台审核上架。';
}
connection.oninput=e=>{
  $('#connectionReport').textContent='';
  if (e.target===fields.url || e.target===fields.username) {
    fields.accountBase.value='';
    fields.password.value='';
    requirePassword();
  }
};
fields.folder.onchange=fields.autoPublish.onchange=reviewOptions;
$('#configure').onclick=()=>{showSettings(true);fields.url.focus();};
$('#cancelConfiguration').onclick=()=>{showSettings(false);$('#configure').focus();};
$('#previous').onclick=()=>{showStep(false);fields.url.focus();};
connection.onsubmit=e=>{
  e.preventDefault();
  const testOnly=$('#review').hidden;
  const url=fields.url.value.trim();
  fields.url.value=url && !url.includes('://')?'https://'+url:url;
  const {url:address,username,password,accountBase,root,folder}=Object.fromEntries(new FormData(connection));
  runAction('openlist',{
    url:address,username,password,accountBase,detectBase:!accountBase,root:testOnly?root:folder,
    testOnly,preview:testOnly,sync:!testOnly,mappingId:setup.mappingId,
    softwareOnly:fields.fileMode.value==='software',skipMarkdown:fields.fileMode.value==='no-md',
    autoPublish:fields.autoPublish.checked
  });
};
function resetFilters() {
  filter='all'; current=1; $('#find').value='';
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
      reset.onclick=()=>{resetFilters();render();};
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
function syncSummary(result) {
  if (!result) return '已保存网盘设置。点击「快速同步」应用新的收录和上架规则。';
  return '同步完成，收录 '+result.count+' 个文件。'+
    (result.autoPublish ? '已上架 '+result.visible+' 个。' : '')+
    (result.skipped?'已过滤 '+result.skipped+' 个文件。':'');
}
async function runAction(path,data) {
  if (busy) return;
  const myRevision=revision;
  const report=$('#connectionReport');
  setBusy(true);
  if (data) {
    report.className='muted';
    report.textContent=data.testOnly?'正在检查账号和读取权限…':'正在验证目录并应用设置…';
  } else showReport('正在读取网盘目录，大型目录可能需要几分钟…');
  if (!data?.testOnly) monitorSync(myRevision);
  try {
    const result=await request(adminApi+path,'POST',data);
    if (myRevision!==revision) return;
    if (data?.testOnly) {
      preview=result;
      showStep(true);
      return;
    }
    if (data) { clearConnection(); resetFilters(); }
    showReport(syncSummary(data?result.result:result));
    await dashboard();
  } catch(error) {
    if (myRevision!==revision) return;
    if (error.status===401) return loginScreen(explain(error));
    const reason=[400,409,502].includes(error.status) && error.reason ? error.reason : explain(error);
    if (data && error.status!==409) {
      report.className='error';
      report.textContent=reason;
    } else showReport(reason,true);
    if (error.status===409 || (!data?.testOnly && !error.reason)) await dashboard();
  } finally {
    if (myRevision===revision) {
      clearTimeout(refreshTimer);
      setBusy(false);
      if (data?.testOnly && !$('#review').hidden) fields.folder.focus();
    }
  }
}
$('#sync').onclick=()=>runAction('sync?mapping='+setup.mappingId);
$('#syncFull').onclick=()=>runAction('sync?mode=full&mapping='+setup.mappingId);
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
    const changed=await request(adminApi+'resources/'+encodeURIComponent(selected.id)+'?mapping='+setup.mappingId,'PATCH',data);
    Object.assign(selected,changed);
    editor.close();
    $('#syncReport').hidden=true;
    busy=false;
    render();
    toast(data.visible?'已保存，软件已上架。':'已保存，软件未上架。');
  } catch(error) {handleError(error,$('#editError'));}
  finally {busy=false;[...edit.elements].forEach(n=>n.disabled=false);}
};
window.addEventListener('pageshow',event=>{if (event.persisted) location.reload();});
session();
