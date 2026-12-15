/* Zotero 10 adapter. All mutation uses Item.save() inside Zotero transactions.
 * SQL is exclusively SELECT, through Zotero.DB, for independent persistence reads.
 */
(() => {
  const {Subprocess}=ChromeUtils.importESModule('resource://gre/modules/Subprocess.sys.mjs');
  const {FilePicker}=ChromeUtils.importESModule('chrome://zotero/content/modules/filePicker.mjs');
  const {NetUtil}=ChromeUtils.importESModule('resource://gre/modules/NetUtil.sys.mjs');
  const Cc=Components.classes,Ci=Components.interfaces;
  const join=(...parts)=>PathUtils.join(...parts);
  const uuid=()=>Services.uuid.generateUUID().toString().replace(/[{}]/g,'');
  const fieldNames=['title','publicationTitle','ISSN','extra'];
  const exists=path=>IOUtils.exists(path);
  const bundleText=name=>new Promise((resolve,reject)=>NetUtil.asyncFetch({uri:JM.rootURI+name,loadUsingSystemPrincipal:true},(stream,status)=>{
    try {if(!Components.isSuccessCode(status))throw new Error('组件读取失败：'+name);resolve(NetUtil.readInputStreamToString(stream,stream.available(),{charset:'UTF-8'}));}
    catch(e){reject(e);}finally{stream?.close();}
  }));
  const file=path=>{const f=Cc['@mozilla.org/file/local;1'].createInstance(Ci.nsIFile);f.initWithPath(path);return f;};
  async function hash(path) {
    const digest=await crypto.subtle.digest('SHA-256',await IOUtils.read(path));
    return Array.from(new Uint8Array(digest),v=>v.toString(16).padStart(2,'0')).join('');
  }
  async function exclusive(path,data) {
    file(path).create(Ci.nsIFile.NORMAL_FILE_TYPE,0o600);
    await IOUtils.writeJSON(path,data,{flush:true});
    if(JSON.stringify(await IOUtils.readJSON(path))!==JSON.stringify(data)) throw new Error('记录读回失败：'+path);
  }
  JM.init=async function() {
    JM.runtimeVersion=Zotero.version;
    if(!/^10\.0\./.test(Zotero.version)||Services.vc.compare(Zotero.version,'10.0.8')<0) throw new Error('需要运行中的 Zotero 10.0.8 或更高 10.0.x');
    JM.defaults=JSON.parse(await bundleText('defaults.json'));
    JM.home=Zotero.Prefs.get('journalMetrics.home')||JM.defaults.home||join(Services.dirsvc.get('ProfD',Ci.nsIFile).path,'journal-metrics-local');
    await IOUtils.makeDirectory(JM.home,{ignoreExisting:true,createAncestors:true});
    await IOUtils.makeDirectory(join(JM.home,'requests'),{ignoreExisting:true});
    JM.config=await exists(join(JM.home,'config.json'))?await IOUtils.readJSON(join(JM.home,'config.json')):JM.defaults.config;
    JM.bundled={};
    const dataManifest=JSON.parse(await bundleText('data-manifest.json'));
    const dataDir=join(JM.home,'data',dataManifest.build);
    await IOUtils.makeDirectory(dataDir,{ignoreExisting:true,createAncestors:true});
    for(const [key,entry] of Object.entries(dataManifest.files)) {
      const dest=join(dataDir,entry.name);
      if(!await exists(dest)) {
        const bytes=await new Promise((resolve,reject)=>NetUtil.asyncFetch({uri:JM.rootURI+'data/'+entry.name,loadUsingSystemPrincipal:true},(stream,status)=>{
          try{if(!Components.isSuccessCode(status))throw new Error('内置表格读取失败');
            const input=Cc['@mozilla.org/binaryinputstream;1'].createInstance(Ci.nsIBinaryInputStream);input.setInputStream(stream);
            resolve(new Uint8Array(input.readByteArray(input.available())));
          }catch(e){reject(e);}finally{stream?.close();}
        }));
        await IOUtils.write(dest,bytes,{flush:true});
      }
      if(await hash(dest)!==entry.sha256)throw new Error('内置表格校验失败：'+entry.name);
      JM.bundled[key]=dest;
      if(!JM.config[key]||JM.config[key].startsWith(dataDir))JM.config[key]=dest;
    }
    const draft=join(JM.home,'settings-draft.json');
    JM.draft=await exists(draft)?await IOUtils.readJSON(draft):null;
    const assets=JSON.parse(await bundleText('runtime-manifest.json'));
    const runtime=join(JM.home,'runtime',assets.build);
    await IOUtils.makeDirectory(runtime,{ignoreExisting:true,createAncestors:true});
    for(const [name,digest] of Object.entries(assets.files)) {
      const dest=join(runtime,name);
      if(!await exists(dest)) {
        const content=await bundleText('python/'+name);
        await IOUtils.writeUTF8(dest,content,{flush:true});
      }
      if(await hash(dest)!==digest) throw new Error('Python 组件指纹变化，请重新安装：'+name);
    }
    JM.worker=join(runtime,'oneclick.py');
    JM.exclusive=exclusive; JM.hash=hash;
  };
  JM.rpc=async function(request) {
    const req=join(JM.home,'requests',uuid()+'.json');
    await exclusive(req,request);
    if(!/python(?:w)?\.exe$/i.test(JM.config.python)) throw new Error('请选择 python.exe，不接受命令行或脚本');
    const proc=await Subprocess.call({command:JM.config.python,arguments:['-X','utf8','-B',JM.worker,'--home',JM.home,'--request',req],stderr:'pipe'});
    const drain=async pipe=>{let text='',chunk;while((chunk=await pipe.readString())) {text=(text+chunk).slice(-16000);}return text;};
    const [out,err,status]=await Promise.all([drain(proc.stdout),drain(proc.stderr),proc.wait()]);
    await exclusive(req+'.process.json',{exitCode:status.exitCode,stdout:out,stderr:err});
    const response=req.replace(/\.json$/,'.response.json');
    if(!await exists(response)) throw new Error('Python 未生成结果。请检查 Python/openpyxl；进程记录：'+req+'.process.json');
    const value=await IOUtils.readJSON(response);
    if(!value.ok||status.exitCode!==0) throw new Error(value.error||err||'Python 异常退出');
    return value.value;
  };
  JM.saveDraft=async function(config) {
    await IOUtils.writeJSON(join(JM.home,'settings-draft.json'),config,{flush:true});
    JM.draft={...config};
  };
  JM.configure=async function(config) {
    if(JM.busy) throw new Error('任务进行中，不能改变设置');
    await JM.saveDraft(config);
    const previous=JM.config;JM.config=config;
    try {
      const result=await JM.rpc({op:'check',config});
      if(await exists(join(JM.home,'config.json'))) {
        await exclusive(join(JM.home,'config-'+uuid()+'.json'),await IOUtils.readJSON(join(JM.home,'config.json')));
      }
      await IOUtils.writeJSON(join(JM.home,'config.json'),config,{flush:true});
      if(JSON.stringify(await IOUtils.readJSON(join(JM.home,'config.json')))!==JSON.stringify(config))throw new Error('设置保存读回失败');
      return result;
    } catch(e) {JM.config=previous;throw e;}
  };
  JM.pick=async function(win,title,folder=false) {
    const fp=new FilePicker();fp.init(win,title,folder?fp.modeGetFolder:fp.modeOpen);
    return await fp.show()===fp.returnOK?fp.file:null;
  };
  JM.collections=function() {
    const lib=Zotero.Libraries.userLibraryID;
    return Zotero.Collections.getByLibrary(lib,true).filter(c=>!c.deleted).map(c=>{
      const names=[c.name];let parent=c.parentID;const seen=new Set([c.id]);
      while(parent) {if(seen.has(parent)) throw new Error('集合层级循环');seen.add(parent);const p=Zotero.Collections.get(parent);names.unshift(p.name);parent=p.parentID;}
      return {id:c.id,key:c.key,libraryID:lib,label:names.join(' / ')+' ['+c.key+']'};
    });
  };
  JM.selection=function(pane) {
    const rows=pane.getCollectionTreeRows();
    if(rows.some(r=>r.ref?.libraryID && r.ref.libraryID!==Zotero.Libraries.userLibraryID || r.isGroup?.() || r.isFeed?.())) throw new Error('当前选中非个人文库，拒绝处理');
    const selected=pane.getSelectedCollections();
    if(rows.length===1&&selected.length===1) {
      const c=selected[0];
      if(c.libraryID!==Zotero.Libraries.userLibraryID) throw new Error('仅支持个人文库');
      return c.id;
    }
    return null; // Multi-selection requires an explicit single choice, never the first row.
  };
  function getRoot(id) {
    const c=Zotero.Collections.get(Number(id));
    if(!c||c.deleted||c.libraryID!==Zotero.Libraries.userLibraryID) throw new Error('集合不存在或不是个人文库');
    return c;
  }
  JM.scope=function(id,recursive=true) {
    const root=getRoot(id),all=Zotero.Collections.getByLibrary(root.libraryID,true).filter(c=>!c.deleted);
    const ids=new Set([root.id]);let again=true;
    while(recursive&&again) {again=false;for(const c of all) if(ids.has(c.parentID)&&!ids.has(c.id)){ids.add(c.id);again=true;}}
    const cols=all.filter(c=>ids.has(c.id)).sort((a,b)=>a.id-b.id);
    const membership=cols.map(c=>({id:c.id,key:c.key,name:c.name,parentID:c.parentID||null,
      items:c.getChildItems().filter(i=>i.isRegularItem()&&!i.deleted).map(i=>i.key).sort()}));
    return {profile:Services.dirsvc.get('ProfD',Ci.nsIFile).path,libraryID:root.libraryID,collectionID:root.id,collectionKey:root.key,collectionName:root.name,recursive,collections:membership};
  };
  JM.cached=function(item) {
    return {id:item.id,key:item.key,libraryID:item.libraryID,itemType:Zotero.ItemTypes.getName(item.itemTypeID),
      title:item.getField('title'),publicationTitle:item.getField('publicationTitle'),ISSN:item.getField('ISSN'),extra:item.getField('extra'),
      version:item.version,dateModified:item.dateModified};
  };
  JM.persisted=async function(ref) {
    // SELECT-only independent read. Does not unload or overwrite unsaved UI cache.
    const row=await Zotero.DB.rowQueryAsync('SELECT itemID, libraryID, key, itemTypeID, version, dateModified FROM items WHERE itemID=? AND libraryID=? AND key=? AND itemID NOT IN (SELECT itemID FROM deletedItems)',[ref.id,ref.libraryID,ref.key]);
    if(!row) throw new Error('持久化条目不存在：'+ref.key);
    const values=await Zotero.DB.queryAsync('SELECT fieldID, value FROM itemData JOIN itemDataValues USING(valueID) WHERE itemID=?',[ref.id]);
    const byID=new Map(values.map(r=>[r.fieldID,r.value]));
    const result={id:row.itemID,key:row.key,libraryID:row.libraryID,itemType:Zotero.ItemTypes.getName(row.itemTypeID)};
    for(const name of fieldNames) result[name]=byID.get(Zotero.ItemFields.getID(name))||'';
    result.version=row.version;result.dateModified=row.dateModified;return result;
  };
  JM.snapshot=async function(id,recursive=true) {
    const scope=JM.scope(id,recursive),keys=[...new Set(scope.collections.flatMap(c=>c.items))].sort();
    const items=[];
    for(const key of keys) {
      const item=Zotero.Items.getByLibraryAndKey(scope.libraryID,key);
      if(item.hasChanged()) throw new Error('条目还有未保存编辑：'+key);
      const cached=JM.cached(item),persisted=await JM.persisted(cached);
      if(!JM.engine.equal(cached,persisted)) throw new Error('内存与保存状态不同；请先完成编辑：'+key);
      items.push(persisted);
    }
    if(JSON.stringify(scope)!==JSON.stringify(JM.scope(id,recursive))) throw new Error('读取过程中集合变化');
    return {schema:2,libraryType:'user',scope,items};
  };
  JM.preview=async function(id,recursive=true) {
    if(JM.busy) throw new Error('另一个任务进行中，请勿重复点击');
    JM.busy=true;
    try {return await JM.rpc({op:'plan',config:JM.config,snapshot:await JM.snapshot(id,recursive)});}
    finally {JM.busy=false;}
  };
  JM.apply=async function(preview,progress) {
    if(JM.busy) throw new Error('另一个任务进行中，请勿重复点击');
    JM.busy=true;
    const {plan,run,seal}=preview;const lock=join(JM.home,'active-write.json');
    const adapter={
      acquire:()=>exclusive(lock,{run,seal:seal.sha256,profile:Services.dirsvc.get('ProfD',Ci.nsIFile).path,started:new Date().toISOString()}),
      release:()=>IOUtils.remove(lock),
      validate:async()=>{
        if(JSON.stringify(plan)!==JSON.stringify(await IOUtils.readJSON(join(run,'plan.json')))) throw new Error('预览内存与备份内容不同');
        return JM.rpc({op:'validate',run,seal:seal.sha256});
      },
      snapshot:()=>JM.snapshot(plan.scope.collectionID,plan.scope.recursive),
      event:(index,state,value)=>exclusive(join(run,String(index).padStart(5,'0')+'-'+state+'.json'),value),
      read:row=>JM.persisted(row),progress,
      finish:result=>JM.rpc({op:'finish',run,result}),
      save:async (row,scope)=>{
        await Zotero.DB.executeTransaction(async()=>{
          if(JSON.stringify(scope)!==JSON.stringify(JM.scope(scope.collectionID,scope.recursive))) throw new Error('保存前集合范围冲突');
          const item=Zotero.Items.getByLibraryAndKey(scope.libraryID,row.key);
          if(!item||item.deleted||item.hasChanged()||!JM.engine.equal(row,JM.cached(item))) throw new Error('保存前内存冲突：'+row.key);
          if(!JM.engine.equal(row,await JM.persisted(row))) throw new Error('保存前持久化冲突：'+row.key);
          // The previous await can allow UI edits; compare again with no await
          // between this check and setField/save entry.
          if(item.hasChanged()||!JM.engine.equal(row,JM.cached(item))||JSON.stringify(scope)!==JSON.stringify(JM.scope(scope.collectionID,scope.recursive))) throw new Error('保存即时冲突：'+row.key);
          item.setField('extra',row.after);
          await item.save();
          if(item.getField('extra')!==row.after) throw new Error('内存对象核验失败');
        });
      }
    };
    JM.task=JM.engine.execute(plan,adapter);
    try {return await JM.task;} finally {JM.busy=false;JM.task=null;}
  };
  JM.restorePreview=async function(path) {
    if(JM.busy) throw new Error('任务进行中');JM.busy=true;
    try {
      const run=PathUtils.parent(path),plan=await IOUtils.readJSON(join(run,'plan.json'));
      return await JM.rpc({op:'restore-plan',run,snapshot:await JM.snapshot(plan.scope.collectionID,plan.scope.recursive)});
    } finally {JM.busy=false;}
  };
  JM.auditInterrupted=async function() {
    if(JM.busy) throw new Error('任务仍在进行中');
    const lock=await IOUtils.readJSON(join(JM.home,'active-write.json'));
    const plan=await IOUtils.readJSON(join(lock.run,'plan.json'));
    if(await hash(join(lock.run,'plan.json'))!==lock.seal) throw new Error('备份指纹变化');
    const rows=[];
    for(const row of plan.items.filter(r=>r.status==='pending')) {
      try {const now=await JM.persisted(row);rows.push({key:row.key,state:now.extra===row.before?'original':now.extra===row.after?'target-observed':'conflict',current:now});}
      catch(e) {rows.push({key:row.key,state:'unreadable',error:String(e)});}
    }
    const report=join(lock.run,'interruption-audit-'+uuid()+'.json');
    await exclusive(report,{state:'read-only-audit',rows,note:'目标相等不证明写入归属。未自动重试、恢复或解锁。'});
    return report;
  };
  JM.resolveLock=async function() {
    if(JM.busy) throw new Error('任务仍在进行中');JM.busy=true;
    try {
      const path=join(JM.home,'active-write.json'),lock=await IOUtils.readJSON(path);
      const plan=await IOUtils.readJSON(join(lock.run,'plan.json'));
      if(await hash(join(lock.run,'plan.json'))!==lock.seal) throw new Error('备份指纹变化');
      if(JSON.stringify(plan.scope)!==JSON.stringify(JM.scope(plan.scope.collectionID,plan.scope.recursive))) throw new Error('范围变化，需维护者人工核对');
      const rows=[];
      for(let i=0;i<plan.items.length;i++) {
        const row=plan.items[i];if(row.status!=='pending')continue;
        const current=await JM.persisted(row),cached=JM.cached(Zotero.Items.getByLibraryAndKey(row.libraryID,row.key));
        if(!JM.engine.equal(current,cached)) throw new Error('内存/持久化状态不同');
        if(JM.engine.equal(current,row)){rows.push({key:row.key,state:'original-confirmed'});continue;}
        const verified=join(lock.run,String(i).padStart(5,'0')+'-verified.json');
        if(!await exists(verified)) throw new Error('存在没有核验回执的写入，不能自动解锁：'+row.key);
        const receipt=await IOUtils.readJSON(verified);
        if(!JM.engine.equal(current,receipt.persisted)) throw new Error('条目已有后续变化：'+row.key);
        rows.push({key:row.key,state:'verified-target-confirmed'});
      }
      await exclusive(join(lock.run,'lock-resolved-'+uuid()+'.json'),{rows,action:'explicit-read-only-reconciliation',noWrites:true});
      await IOUtils.remove(path);return rows;
    } finally {JM.busy=false;}
  };
  JM.reveal=function(path) {file(path).reveal();};
  JM.openReport=function(run,result=false) {Zotero.launchFile(file(join(run,result?'result.html':'preview.html')));};
  JM.open=function(parent) {
    for(const old of JM.windows) if(old.closed) JM.windows.delete(old);
    const win=parent.openDialog('chrome://journalmetrics/content/window.xhtml','journal-metrics','chrome,centerscreen,resizable,width=940,height=750',JM,parent.ZoteroPane);
    JM.windows.add(win);
    // Prune closed windows at the next open. Gecko's initial document unload
    // must not drop a live window from shutdown tracking.
  };
})();
