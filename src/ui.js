'use strict';
window.addEventListener('DOMContentLoaded',async()=>{
  const [JM,pane]=window.arguments;const $=id=>document.getElementById(id);let preview=null,result=null,uiBusy=false;
  const status=text=>{$('status').textContent=text;};
  const invalidate=()=>{preview=null;result=null;for(const id of ['confirm','details','report'])$(id).disabled=true;};
  const describe=c=>`成功 ${c.success||0} · 保持原样 ${c.unchanged||0} · 未匹配 ${c.unmatched||0} · 需人工核对 ${c.review||0} · 失败/状态不明 ${c.failed||0} · 未执行 ${c.notStarted||0}；部分匹配 ${c.partial||0}`;
  async function action(fn) {
    if(uiBusy)return;uiBusy=true;
    const controls=['preview','confirm','refresh','save-settings','restore','audit','unlock','collection-search','recursive','python','jcr_file','cas_file','pick-python','pick-jcr_file','pick-cas_file','environment','bundled'];
    for(const id of controls) $(id).disabled=true;
    try {await fn();} catch(e) {status('已停止：'+String(e)+'\n设置输入会保留；缺少 openpyxl 请点击检查环境。文件拒绝访问也可能是权限、文件占用或云端文件未下载，请核对具体路径。');}
    finally {for(const id of controls) $(id).disabled=false;uiBusy=false;renderCollections();$('confirm').disabled=!preview||!!result;}
  }
  let collections=[];
  function renderCollections() {
    const list=$('collection-list');list.replaceChildren();
    const query=$('collection-search').value.trim().toLocaleLowerCase();
    for(const c of collections.filter(row=>row.label.toLocaleLowerCase().includes(query)).slice(0,100)) {
      const button=document.createElement('button');button.type='button';button.textContent=c.label;
      button.setAttribute('role','option');button.setAttribute('aria-selected',String($('collection').value===String(c.id)));
      button.disabled=uiBusy;
      button.onclick=()=>{$('collection').value=String(c.id);$('collection-search').value=c.key;renderCollections();range();};
      list.append(button);
    }
  }
  function refresh(useSelection=false) {
    const prior=$('collection').value;
    collections=JM.collections();
    const selected=prior||(useSelection?JM.selection(pane):'');
    $('collection').value=collections.some(c=>String(c.id)===String(selected))?String(selected):'';
    if(selected&&!prior){const current=collections.find(c=>String(c.id)===String(selected));if(current)$('collection-search').value=current.key;}
    renderCollections();invalidate();range();
  }
  function range() {
    invalidate();const chosen=collections.find(c=>String(c.id)===$('collection').value);
    $('collection-chosen').textContent=chosen?`已选择：${chosen.label}`:'请选择一个个人文库集合';
    if(!chosen){$('range').textContent='未指定范围；多选集合不会自动取第一个。';return;}
    const s=JM.scope(Number($('collection').value),$('recursive').checked),n=new Set(s.collections.flatMap(c=>c.items)).size;
    $('range').textContent=`个人文库 ${s.libraryID} / ${s.collectionName} [${s.collectionKey}]；${s.collections.length} 个集合，去重后 ${n} 个常规条目。`;
  }
  function showPreview(value) {
    preview=value;result=null;$('runpath').textContent='备份与报告：'+value.run;
    const c=JM.engine.counts(value.plan.items.map(r=>({...r,state:r.status})));
    $('counts').textContent=describe(c);
    status(`备份已保存并读回。待修改 ${value.plan.items.filter(r=>r.status==='pending').length} 项。\n请先查看明细；部分匹配只更新匹配成功的体系，另一个体系旧值保留。\n${value.plan.kind==='restore'?'当前为恢复预览。':'当前为更新预览。'}`);
    $('details').disabled=false;$('report').disabled=false;$('confirm').textContent=value.plan.kind==='restore'?'确认恢复 Extra':'确认写入 Extra';
  }
  await JM.ready;$('version').textContent='运行中的 Zotero '+ZoteroVersion(JM)+' · 插件 '+JM.version;
  function ZoteroVersion(jm){return jm.runtimeVersion||'10.0.x（详情见报告）';}
  for(const key of ['python','jcr_file','cas_file']) {
    $(key).value=(JM.draft||JM.config)[key]||JM.config[key]||'';
    $('pick-'+key).onclick=async()=>{const path=await JM.pick(window,'选择 '+key);if(path)$(key).value=path;};
  }
  $('home').textContent='私有配置、备份、报告：'+JM.home;
  $('save-settings').onclick=()=>action(async()=>{
    invalidate();status('正在读取 Excel 并检查表头…');
    const config={...JM.config};for(const key of ['python','jcr_file','cas_file'])config[key]=$(key).value;
    await JM.saveDraft(config);JM.config.python=config.python;
    config.python=await JM.checkEnvironment(window,status);$('python').value=config.python;
    const r=await JM.configure(config);status(`设置已保存：JCR ${r.jcr_rows} 行，中科院 ${r.cas_rows} 行；采用 ${r.impact_column} 列。`);
  });
  $('environment').onclick=()=>action(async()=>{
    JM.config.python=$('python').value;
    $('python').value=await JM.checkEnvironment(window,status);
    status('Python 和 openpyxl 检查通过。请检查并保存表格设置。');
  });
  $('bundled').onclick=()=>{invalidate();for(const key of ['jcr_file','cas_file'])$(key).value=JM.bundled[key];status('已选择内置表格，请点击检查并保存设置。');};
  $('refresh').onclick=()=>action(async()=>refresh(true));$('collection-search').oninput=renderCollections;$('recursive').onchange=range;
  $('preview').onclick=()=>action(async()=>{invalidate();if(!$('collection').value)throw new Error('请明确选择一个集合');status('只读导出、匹配 Excel、保存备份中…');showPreview(await JM.preview(Number($('collection').value),$('recursive').checked));});
  $('confirm').onclick=()=>action(async()=>{
    const current=preview;if(!current)throw new Error('请先预览');
    if(!window.confirm(`确认${current.plan.kind==='restore'?'恢复':'更新'} ${current.plan.items.filter(r=>r.status==='pending').length} 项 Extra？\n范围：${current.plan.scope.collectionName} [${current.plan.scope.collectionKey}]\n自动同步可能上传这些修改。`))return;
    status('正在检查冲突并写入，请勿编辑条目或重复操作…');
    result=await JM.apply(current,(n,total)=>status(`本地处理进度 ${n}/${total}，正在保存逐条核验记录…`));
    $('counts').textContent=describe(result.counts);
    status(result.state==='local-complete'?'本地更新完成：逐条事务提交后的独立持久化读回通过。云端同步尚未验收。':`未完成（${result.state}）：${result.error||''}\n可能部分写入；先打开报告或核对中断任务，不要重复点击。`);
  });
  $('details').onclick=()=>JM.openReport(preview.run,false);
  $('report').onclick=()=>{if(result&&result.state!=='report-error')JM.openReport(preview.run,true);else JM.reveal(preview.run);};
  $('folder').onclick=()=>JM.reveal(JM.home);
  $('restore').onclick=()=>action(async()=>{const path=await JM.pick(window,'选择已完成批次的 plan.json');if(path)showPreview(await JM.restorePreview(path));});
  $('audit').onclick=()=>action(async()=>{const report=await JM.auditInterrupted();status('已生成只读中断核对报告。未自动重试、恢复或解除锁；请交维护者核对。\n'+report);JM.reveal(report);});
  $('unlock').onclick=()=>action(async()=>{if(window.confirm('只在条目仍为原值或与已保存核验回执完全一致时解除锁。此操作不重试写入，之后须重新预览。')){const rows=await JM.resolveLock();invalidate();status('已核对 '+rows.length+' 项并记录解锁依据；未写入 Extra。请重新预览。');}});
  window.addEventListener('close',e=>{if(JM.busy){e.preventDefault();status('任务进行中，请等待记录保存。');}});
  try{refresh(true);}catch(e){status(String(e));$('collection').value='';collections=[];renderCollections();}
  await action(async()=>{
    JM.config.python=$('python').value;
    $('python').value=await JM.checkEnvironment(window,status);
    const config={...JM.config};for(const key of ['python','jcr_file','cas_file'])config[key]=$(key).value;
    const r=await JM.configure(config);
    status(`环境和表格检查通过，设置已保存：JCR ${r.jcr_rows} 行，中科院 ${r.cas_rows} 行。`);
  });
});
