'use strict';
async function loadShare() {
  const state=$('#shareState');
  const id=location.pathname.match(/^\/share\/([a-f0-9]{32})\/?$/)?.[1];
  const code=location.pathname.match(/^\/s\/([A-Za-z0-9_-]{8})\/?$/)?.[1];
  state.replaceChildren(el('p',null,'正在读取资源信息…'));
  try {
    if (!id && !code) throw {status:404};
    const r=initialData.resource || await request(code ? '/api/shares/'+code : '/api/resources/'+id);
    if (!r || r.visible!==true || (code ? r.shareCode!==code : r.id!==id)) throw {status:404};
    const title=label(r);
    document.title=title+' · 资源分享 · CloudSite';
    $('#sharedTitle').textContent=title;
    $('#sharedCategory').textContent=[r.category,version(r),formattedSize(r.size)].filter(Boolean).join('  ·  ');
    const meta=$('#sharedMeta');
    meta.replaceChildren();
    for (const [name,value] of [['文件名',r.filename],['文件格式',ext(r)],['版本',version(r)],
      ['文件大小',formattedSize(r.size)],['更新时间',dateLabel(r.modified)]]) {
      const dd=el('dd',null,value||'未标注');
      dd.dir='auto';
      meta.append(el('dt',null,name),dd);
    }
    $('#shareDescription').hidden=!r.description;
    $('#shareDescription p').textContent=r.description||'';
    $('#shareDownloads').replaceChildren(downloadActions(r));
    const input=$('#shareLink');
    input.value=shareUrl(r);
    input.onclick=()=>input.select();
    $('#copyShare').onclick=async()=>{
      const copied=await writeShareLink(input.value);
      if (!copied) {
        input.focus();
        input.select();
      }
      $('#copyHint').textContent=copied?'已复制分享链接。':'链接已选中，请按 Ctrl / ⌘ + C 或长按复制。';
    };
    state.hidden=true;
    $('#shareSheet').hidden=false;
  } catch (err) {
    const missing=err.status===404;
    document.title=(missing?'资源不存在或已下架':'读取失败')+' · CloudSite';
    const retry=action('重新加载','secondary','refresh');
    retry.onclick=loadShare;
    state.replaceChildren(el('h1',null,missing?'资源不存在或已下架':'暂时无法打开分享页'),
      el('p',null,missing?'请联系分享者确认资源是否仍在软件库中。':explain(err)),
      missing?action('返回软件库','secondary','back','/'):retry);
  }
}
loadShare();
