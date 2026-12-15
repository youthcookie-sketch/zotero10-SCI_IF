/* Shared execution logic; adapters own Zotero I/O. No direct database writes. */
var MetricsEngine = (() => {
  const fields = ['id','key','libraryID','itemType','title','publicationTitle','ISSN','extra','version','dateModified'];
  const record = r => Object.fromEntries(fields.map(k => [k,r[k]]));
  const equal = (a,b) => JSON.stringify(record(a)) === JSON.stringify(record(b));
  const scopeEqual = (a,b) => JSON.stringify(a) === JSON.stringify(b);
  function assertSnapshot(plan, now) {
    if (!scopeEqual(plan.scope, now.scope)) throw new Error('集合范围已变化；请重新预览');
    const current = new Map(now.items.map(r=>[r.key,r]));
    if (current.size !== plan.snapshot.items.length) throw new Error('集合成员已变化');
    for (const row of plan.snapshot.items) {
      if (!current.has(row.key) || !equal(row,current.get(row.key))) throw new Error('条目变化：'+row.key);
    }
  }
  function counts(items) {
    const out={success:0,unchanged:0,unmatched:0,review:0,failed:0,notStarted:0,partial:0};
    for(const r of items) {
      if(r.partial) out.partial++;
      if(r.state in out) out[r.state]++;
      else if(r.state==='not-started'||r.state==='pending') out.notStarted++;
      else out.failed++;
    }
    return out;
  }
  async function execute(plan, adapter) {
    const result={state:'running',verification:'independent SELECT via Zotero.DB after transaction commit',
      cloudSync:'not-verified',items:plan.items.map(r=>({key:r.key,state:r.status==='pending'?'not-started':r.status,partial:r.partial}))};
    let acquired=false, started=false;
    try {
      await adapter.acquire(); acquired=true;
      await adapter.validate();
      assertSnapshot(plan,await adapter.snapshot());
      for(let i=0;i<plan.items.length;i++) {
        const row=plan.items[i], outcome=result.items[i];
        if(row.status!=='pending') continue;
        try {
          // Write intent is durable before entering the per-item transaction.
          await adapter.event(i,'intent',{key:row.key,before:row.before,after:row.after});
          started=true; outcome.state='unknown';
          // The adapter repeats scope and item checks inside the transaction,
          // immediately before item.setField + item.save().
          await adapter.save(row,plan.scope);
          const persisted=await adapter.read(row);
          if(persisted.extra!==row.after) throw new Error('持久化读回不一致：'+row.key);
          for(const k of ['id','key','libraryID','itemType','title','publicationTitle','ISSN']) {
            if(persisted[k]!==row[k]) throw new Error('写后期刊/身份字段变化：'+row.key);
          }
          await adapter.event(i,'verified',{key:row.key,persisted,memoryChecked:true,persistenceChecked:true});
          outcome.state='success';outcome.persisted=persisted;
          adapter.progress?.(i+1,plan.items.length);
        } catch(e) {
          outcome.error=String(e);
          if(outcome.state!=='unknown') outcome.state='failed';
          await adapter.event(i,'error',{key:row.key,state:outcome.state,error:String(e)});
          throw e;
        }
      }
      result.state='local-complete';
    } catch(e) {
      result.state=started?'interrupted':'rejected'; result.error=String(e);
    }
    result.counts=counts(result.items);
    result.finished=new Date().toISOString();
    if(acquired) {
      try {
        await adapter.finish(result);
        // A failed/unknown run keeps its lock. Only explicit read-only review
        // can resolve it; restarting the application never clears it silently.
        if(result.state==='local-complete'||!started) await adapter.release();
      } catch(e) {result.state='report-error'; result.error=String(e);}
    }
    return result;
  }
  return {record,equal,assertSnapshot,counts,execute};
})();
if(typeof module!=='undefined') module.exports=MetricsEngine;
