import { isAbsolute, join, posix, relative } from 'node:path';
import { realpath, rm } from 'node:fs/promises';
import { inboxDirectory,listSubmissionFiles,readSubmission } from '../../carry-memory-cli/src/inbox.mjs';
import { atomicJson, optionalJson } from './fs.mjs';
import { scanDaily, localDay } from './daily-scan.mjs';
import { createClaudeSource } from './sources/claude-source.mjs';
import { createRolloutSource, sameCodexRollout } from './sources/rollout-source.mjs';

const sourceKey = (host, instance, id, branch = null) => JSON.stringify([host,instance,id,branch]);

// Automatic work is opt-in; a root is an explicit authorization to scan
// that installation's local transcripts. No source is inferred from cwd.
export function automaticSettings(value) {
  if (value === undefined || value === false) return null;
  if (!value || typeof value !== 'object' || !Array.isArray(value.sources) || !value.sources.length)
    throw Error('Configure automatic session source roots');
  const time = value.time ?? '23:00', since = value.since ?? '2026-11-01';
  if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time) || !/^\d{4}-\d{2}-\d{2}$/.test(since))
    throw Error('Invalid automatic scan time or history start');
  const seen = new Set();
  const sources = value.sources.map(s => {
    if (!s || !['codex','claude-code','dsh'].includes(s.host) || typeof s.root !== 'string' ||
        !isAbsolute(s.root)) throw Error('Invalid automatic session source root');
    const instanceId = s.instanceId ?? s.host;
    const key = JSON.stringify([s.host,instanceId]);
    if (typeof instanceId !== 'string' || !instanceId.trim() || seen.has(key))
      throw Error('Duplicate or invalid automatic source instance');
    seen.add(key);
    return {host:s.host,root:s.root,instanceId};
  });
  return {time,since,sources,...(value.enabled===false?{enabled:false}:{})};
}

// Resolve the workspace before a range is frozen. Claude can change cwd
// within one transcript; a clear change is a real boundary for maintenance.
async function scopedPage(page, {spec,position,priorPosition,rescan}) {
  if (!page.records.length) return page;
  const paths = new Map();
  async function canonical(cwd) {
    if (cwd===null||cwd===undefined||cwd==='') return null;
    if (typeof cwd!=='string'||!isAbsolute(cwd)) throw Error('Original workspace is unresolved');
    if (!paths.has(cwd)) paths.set(cwd,await realpath(cwd));
    return paths.get(cwd);
  }
  const same=(a,b)=>!!a&&!!b&&relative(a,b)==='';
  const observed=[];
  for(const row of page.records) observed.push(await canonical(row.cwd));
  const header=await canonical(page.header?.cwd);
  const first=observed.findIndex(Boolean);
  const workspace=header??observed[first]??position?.workspace;
  if (!workspace || !isAbsolute(workspace)) throw Error('Original workspace is unresolved');
  if (rescan && priorPosition?.workspace && !same(priorPosition.workspace,workspace))
    throw Error('Rewritten source changed workspace; requires scope reconciliation');
  const changedWorkspace=position?.workspace&&!same(position.workspace,workspace);
  if(changedWorkspace&&first!==0)throw Error('Workspace transition has an unresolved leading record');
  const boundary=observed.findIndex(cwd=>cwd&&!same(workspace,cwd));
  if(boundary>=0){
    // Split only an unambiguous prefix. Unscoped records around a change
    // need more native evidence before they can be given to either project.
    if(spec.host!=='claude-code'||boundary===0||observed.slice(0,boundary).some(cwd=>!cwd))
      throw Error('Original range crosses workspaces with unresolved attribution');
    const byte=page.records[boundary].range.start;
    page={...page,records:page.records.slice(0,boundary),next:{...page.next,byte},status:'more'};
  }
  const workspaceStart=changedWorkspace?position.byte:position?.workspaceStart??0;
  return {...page,workspace,workspaceStart};
}

// The real Codex rollout may persist a user event before its turn_context.
// Avoid settling an open turn before its workspace evidence is available.
async function readScoped(reader,session,options,context){
  let page=await reader.read(session,options);
  if(context.spec.host==='codex'){
    let unresolved=null;
    for(const row of page.records){
      const r=row.record,p=r.payload??{};
      if(r.type==='event_msg'&&['turn_started','task_started'].includes(p.type))unresolved={byte:row.range.start,id:p.turn_id??null};
      if(unresolved&&r.type==='turn_context'&&(!unresolved.id||!p.turn_id||p.turn_id===unresolved.id))unresolved=null;
      if(unresolved&&r.type==='event_msg'&&['turn_complete','task_complete','turn_aborted'].includes(p.type))unresolved=null;
    }
    if(unresolved){
      const start=options.position?.byte??0,length=unresolved.byte-start;
      if(length===0)return {...page,records:[],next:options.position??null,status:'awaiting-turn-context'};
      // Reuse the same reader to derive the precise compressed cursor too.
      page=await reader.read(session,{...options,maxBytes:length});
      page={...page,status:'more'};
    }
  }
  return scopedPage(page,context);
}

export function createScheduledCycle(root, { service, settings, select, signal, log = () => {} }) {
  const marker = join(root,'automatic-day.json');
  async function scanTick({ now, counts, manualScanId,resumeOnly=false,onArranged }) {
    const manual = manualScanId !== undefined;
    if (manual && (typeof manualScanId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(manualScanId))) throw Error('Invalid manual scan ID');
    if (!settings) {
      if(manual) throw Error('Configure authorized scan sources before requesting a manual scan');
      return counts;
    }
    const day = localDay(now);
    const clock = String(now.getHours()).padStart(2,'0') + ':' + String(now.getMinutes()).padStart(2,'0');
    if (!manual && (settings.enabled === false || clock < settings.time || (await optionalJson(marker))?.day >= day)) return counts;
    let discoveryIssues=0;
    const states = service.automaticStates(), candidates = [], byLocator = new Map();
    const authorizedRoots = new Map(),validated=new Set();
    const authorizeAutomatic = (source,position) => {
      const [host,instanceId] = JSON.parse(source);
      const root = authorizedRoots.get(JSON.stringify([host,instanceId]));
      return !!root && typeof position?.sourceRoot==='string' && relative(root,position.sourceRoot)==='';
    };
    const locatorKey = (host, instance, locator) => JSON.stringify([host,instance,locator]);
    for (const state of states.values()) {
      const p = state.position;
      if (p?.locator) byLocator.set(locatorKey(p.host,p.instanceId,p.locator),state);
    }
    for (const spec of settings.sources) {
      signal?.throwIfAborted();
      try {
        const sourceRoot = await realpath(spec.root);
        const reader = await (spec.host === 'claude-code' ? createClaudeSource({...spec,root:sourceRoot}) : createRolloutSource({...spec,root:sourceRoot}));
        authorizedRoots.set(JSON.stringify([spec.host,spec.instanceId]),sourceRoot);
        const found = await reader.discover();
        discoveryIssues+=found.issues.length;
        for (const issue of found.issues) log('automatic source issue: ' + issue.reason);
        // DSH discovery already selects its canonical generation. Conflicting
        // native IDs in other layouts still need reconciliation.
        const keys = new Map();
        for (const session of found.sessions) {
          const k = spec.host==='codex'?session.idHint:
            spec.host==='dsh'?posix.dirname(session.locator):
              sourceKey(spec.host,spec.instanceId,session.sessionId,session.branchId);
          keys.set(k,(keys.get(k)??0)+1);
        }
        for (const session of found.sessions) {
          const k = spec.host==='codex'?session.idHint:
            spec.host==='dsh'?posix.dirname(session.locator):
              sourceKey(spec.host,spec.instanceId,session.sessionId,session.branchId);
          if (keys.get(k)>1) { discoveryIssues++;log('automatic source issue: conflicting source files'); continue; }
          const nativeKey = spec.host==='claude-code'?k:
            spec.host==='codex'?sourceKey(spec.host,spec.instanceId,session.idHint):
            sourceKey(spec.host,spec.instanceId,posix.basename(posix.dirname(session.locator)));
          let state = states.get(nativeKey) ??
            byLocator.get(locatorKey(spec.host,spec.instanceId,session.locator));
          if(state?.unfinished){
            const frozen=state.frozenPosition,source=sourceKey(spec.host,spec.instanceId,frozen?.header?.id??session.sessionId??session.idHint,session.branchId);
            if(!frozen||!authorizeAutomatic(source,frozen))continue;
            try{
              if(spec.host!=='claude-code'&&(await reader.identify(session)).id!==frozen.header?.id)throw Error('Frozen source identity changed');
              const sameLocator=spec.host==='claude-code'||frozen.locator===session.locator||spec.host==='codex'&&sameCodexRollout(frozen.locator,session.locator);
              const unchanged=sameLocator&&session.bytes>=frozen.size&&
                (session.bytes!==frozen.size||session.mtimeMs===frozen.mtimeMs)&&await reader.continuity(session,frozen);
              if(unchanged){validated.add(source);continue;}
              service.supersedeScanned(source,state.requestId,'Frozen original range was replaced before maintenance; rescan from last settled position');
              log('automatic source: superseded changed frozen range '+source);
              state=service.automaticStates().get(source);
              if(state)states.set(source,state);else states.delete(source);
            }catch(error){discoveryIssues++;log('automatic frozen source validation: '+String(error));continue;}
          }
          const position = state?.position;
          if(position?.excludedMaintenance)continue;
          if (position && !authorizeAutomatic(nativeKey ?? sourceKey(spec.host,spec.instanceId,position.header?.id),position)) {
            discoveryIssues++;log('automatic source issue: stored position belongs to a different source root'); continue;
          }
          let rescan = !!position && (session.bytes<position.size ||
            (session.bytes===position.size && session.mtimeMs!==position.mtimeMs) ||
            (spec.host==='codex' && position.locator!==session.locator && !sameCodexRollout(position.locator,session.locator)) ||
            (spec.host==='dsh'&&position.locator!==session.locator));
          let prefixChanged=false;
          if(position&&!rescan&&session.bytes>position.size&&position.tail){
            try{prefixChanged=!await reader.continuity(session,position);rescan=prefixChanged;}
            catch(error){discoveryIssues++;log('automatic source continuity: '+String(error));continue;}
          }
          const context={spec,priorPosition:position,rescan,prefixChanged,position:rescan?undefined:position};
          candidates.push({reader:{read:async (session,options)=>readScoped(reader,session,options,context)},
            session,sourceRoot,...context,settledComplete:!rescan&&position?.complete===true});
        }
      } catch(error) { discoveryIssues++;log('automatic discovery: ' + String(error?.message??error)); }
    }
    const scan = resumeOnly?{scannedBytes:service.manualScanned(manualScanId),issues:[]}:await scanDaily({ candidates, now, since:settings.since,
      alreadyScanned:manual ? service.manualScanned(manualScanId) : service.automaticScanned(day),
      async onPage({candidate,page},scanDay) {
        signal?.throwIfAborted();
        const {spec,session,position,sourceRoot,rescan,prefixChanged} = candidate;
        const id = page.header?.id ?? session.sessionId;
        const source = sourceKey(spec.host,spec.instanceId,id,session.branchId);
        const other = states.get(source);
        if (other?.unfinished) throw Error('Native source already has unfinished material');
        const {workspace,workspaceStart}=page;
        if (!id) throw Error('Original session identity is unresolved');
        const reconcile=!!(rescan||position?.reconciling);
        // A positively identified maintenance source is settled without
        // reflection by the service, and excluded from later scans/replay.
        await service.admitScanned({source,host:spec.host,workspace,from:position?.byte??0,
          next:{...page.next,seq:0,offset:page.next.byte,host:spec.host,
            instanceId:spec.instanceId,sourceRoot,locator:session.locator,workspace,workspaceStart,
            reconciling:reconcile&&page.status!=='complete',complete:page.status==='complete'},
          records:page.records,...(manual?{manualScanId}:{scanDay}),complete:page.status==='complete',rescan,reconcile,prefixChanged});
        states.set(source,{unfinished:true});validated.add(source);
      }});
    signal?.throwIfAborted();
    for (const issue of scan.issues) log('automatic scan issue: ' + issue.reason);
    log((manual ? 'manual scan '+manualScanId : 'automatic scan '+day) + ': ' + scan.scannedBytes + ' bytes arranged/attempted');
    if(onArranged&&!resumeOnly)await onArranged(discoveryIssues+scan.issues.length);
    counts = await service.cycle({select:c=>select(c,{signal}),retryAutomatic:true,
      authorizeAutomatic:(source,position)=>validated.has(source)&&authorizeAutomatic(source,position),authorizeHistory:authorizeAutomatic});
    signal?.throwIfAborted();
    // A completed attempt (including no eligible material) must not run every
    // polling cycle. A crash before this point resumes frozen requests.
    if(!manual) await atomicJson(marker,{day});
    return counts;
  }
  // Scan requests use the same durable inbox and public receipts as explicit/note.
  // Only the service reads and settles this control request.
  async function tick({now=new Date(),retry,manualScanId}={}) {
    // Recover publications and handle explicit/note before arranging scan work.
    let counts=await service.cycle({retry,authorizeAutomatic:()=>false});
    if(manualScanId!==undefined)return scanTick({now,counts,manualScanId});
    const requests=[];
    for(const name of await listSubmissionFiles(root)){
      try{const record=await readSubmission(root,name);if(record.kind==='scan')requests.push({name,record});}
      catch(error){log('invalid scan inbox record '+name+': '+error.message);}
    }
    requests.sort((a,b)=>a.record.timestamp.localeCompare(b.record.timestamp)||a.record.id.localeCompare(b.record.id));
    for(const {name,record} of requests){
      signal?.throwIfAborted();
      const path=join(root,'receipts',record.id+'.json');
      let receipt=await optionalJson(path);
      if(receipt&&(receipt.id!==record.id||receipt.kind!=='scan'||receipt.requestTimestamp!==record.timestamp))throw Error('Conflicting manual scan receipt');
      const save=async state=>{receipt={id:record.id,kind:'scan',requestTimestamp:record.timestamp,...state,updatedAt:new Date().toISOString()};await atomicJson(path,receipt);};
      if(!receipt||!['completed','failed','rejected'].includes(receipt.state)){
        if(!settings)await save({state:'rejected',report:'No authorized session scan sources configured'});
        else{
          counts=await scanTick({now,counts,manualScanId:record.id,resumeOnly:receipt?.arranged===true,
            onArranged:async issues=>save({state:'running',arranged:true,issues,report:'Scan ranges arranged; maintenance pending'})});
          const result=service.manualScanResult(record.id);
          const unresolved=result.pending+result.running+result.failed+result.superseded;
          const issues=receipt?.issues??0;
          await save({state:unresolved||issues?'failed':'completed',arranged:true,issues,...result,
            report:'Manual scan: '+result.bytes+' bytes arranged; '+result.completed+' ranges settled; '+unresolved+' unresolved ranges; '+issues+' source issues. Earlier outstanding ranges use their original allocation.'});
        }
      }
      // Terminal receipt is durable before removing the input request.
      await rm(join(inboxDirectory(root),name));
    }
    return scanTick({now,counts});
  }
  return {tick};
}