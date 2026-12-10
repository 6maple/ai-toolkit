// DSH's own source/role boundaries are supplied by the native header and
// records. Keep the original bytes/records in the frozen range, but do not
// present copied inherited events or maintenance receipts as new work.
const contextOnlyOrigins=new Set(['session-metadata','inherited-history','maintenance-receipt','seed-boundary']);
const workStart=new Set(['user/message','command/run','turn/start','assistant/message','tool/call']);
export function classifyDshRange(records,previous,next,{rescan=false}={}){
  const marker=records.some(r=>r.origin==='maintenance-marker');
  if(marker)return {excludedMaintenance:true,rolePending:false,roleConfirmed:false,disposition:'maintenance-session',
    priorWork:!!previous?.roleConfirmed};
  const own=records.filter(r=>!contextOnlyOrigins.has(r.origin));
  const confirmed=(!rescan&&(previous?.roleConfirmed===true||previous?.roleConfirmed===undefined&&previous?.offset>0))||own.some(r=>workStart.has(r.record?.type));
  // A maintenance role marker is written by the native setup before the
  // first work turn. A page ending in initial setup/inherited records must
  // not start reflection before this boundary is available.
  const pending=!confirmed&&next.complete!==true;
  return {rolePending:pending,roleConfirmed:confirmed,
    ...(!own.length||pending?{disposition:'context-only'}:{})};
}
export function dshOwnRows(rows){
  return rows.flatMap(r=>{
    if(['inherited-history','maintenance-receipt','seed-boundary'].includes(r.origin))return [];
    if(r.origin!=='mixed-inherited-chunks')return [r];
    // Present only the own segment of a packed physical record. Its ref
    // still identifies the actual original row, and this projection is explicit.
    const raw=r.record,start=r.inheritedBefore-raw.seq0;
    if(!Number.isSafeInteger(start)||start<=0||start>=r.seqRange.before-raw.seq0)throw Error('Invalid inherited chunk boundary');
    const data={...raw.data},key=raw.type==='tool-call-chunks'?'args':'texts';
    let time=raw.time0;for(const dt of data.dt.slice(0,start))time+=dt;
    data[key]=data[key].slice(start);data.dt=data.dt.slice(start);
    return [{...r,origin:'assistant-stream',view:'own segment of original packed row',id:r.inheritedBefore,time,
      seqRange:{from:r.inheritedBefore,before:r.seqRange.before},record:{...raw,seq0:r.inheritedBefore,time0:time,data}}];
  });
}
export function reflectionRecords(record){
  return record.host==='dsh'&&record.needsScreening?dshOwnRows(record.records):record.records;
}
export function isContextRisk(record){
  return record.records.some(r=>['compaction','rollback','retained-context','mixed-inherited-chunks','inherited-history'].includes(r.origin)||r.sessionMatch===false)
    ||record.host==='dsh'&&record.records.some(r=>r.sourceRole==='fork-or-linked');
}
