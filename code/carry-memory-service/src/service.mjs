import { randomUUID } from 'node:crypto';
import { mkdir, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { resolveMemoryScope as cliScope } from '../../carry-memory-cli/src/scope.mjs';
import { listSubmissionFiles, readSubmission, validateSubmission, inboxDirectory, idPattern } from '../../carry-memory-cli/src/inbox.mjs';
import { sameNativeSource,nativeSubmissionId,nativeSourceDigest,matchesNativeReceipt } from '../../carry-memory-cli/src/native-submission.mjs';
import { openMemoryQueue } from '../../dsh-plugin-carry/src/memory-queue.mts';
import { resolveMemoryScope, prepareMemoryDirectories } from '../../dsh-plugin-carry/src/memory-store.mts';
import { snapshotMemory } from '../../dsh-plugin-carry/src/memory-rounds.mts';
import { atomicJson, atomicText, optionalJson, checkedPath } from './fs.mjs';
import { writeReadableMaterial } from './material-text.mjs';
import { classifyDshRange, reflectionRecords, isContextRisk } from './source-evidence.mjs';
import { buildPlan, publishPlan, validatePlan, memoryTarget } from './publication.mjs';
import { dailyMaximum } from './daily-scan.mjs';
import { screeningDecisions } from './screening.mjs';

const owner = id => 'carry-cli:' + id;
const key = id => JSON.stringify(['carry-cli', id]);
const external = request => request.owner.startsWith('carry-cli:');
const automatic = request => request.kind === 'incremental' && request.owner.startsWith('carry-auto:');
const autoOwner = source => 'carry-auto:' + source;
const uuid = idPattern;

export async function openService(root, { run, log = () => {}, afterFile, signal } = {}) {
  const queue = openMemoryQueue(root,{independent:true});
  root = queue.root;
  const acceptedDir = join(root, 'accepted'), receiptDir = join(root, 'receipts'), planDir = join(root, 'publications'), runsDir = join(root, 'maintenance-runs');
  const path = (directory, id) => join(directory, id + '.json');
  const state = request => request.state === 'pending' ? 'queued' : request.state;
  async function receipt(record, request, extra = {}) {
    const prior = await optionalJson(path(receiptDir, record.id));
    if (!Object.keys(extra).length && prior?.requestId === request.id && prior.state === state(request) && prior.report === (request.report ?? null) && prior.maintenanceSession === (request.maintenanceSession ?? null)) return;
    await atomicJson(path(receiptDir, record.id), { id: record.id, kind: record.kind, requestId: request.id, state: state(request),
      report: request.report ?? null, maintenanceSession: request.maintenanceSession ?? null, updatedAt: new Date().toISOString(), ...(record.native?{nativeSourceKey:record.native.sourceKey,nativeSourceDigest:nativeSourceDigest(record)}:{}), ...extra });
  }
  async function discardCompletedNative(record,request) {
    if(record.native&&request.state==='completed'){
      const durable=await optionalJson(path(receiptDir,record.id));
      if(durable?.state!=='completed'||!matchesNativeReceipt(durable,record))throw Error('Native completion receipt missing');
      await rm(path(acceptedDir,record.id),{force:true});
    }
  }
  async function scopeFor(record) {
    const a = await cliScope(record.workspace, { brainRoot: root });
    const b = await resolveMemoryScope(record.workspace, root);
    if (a.workspaceError || b.workspaceError || (a.project?.id ?? null) !== record.workspaceId || (b.project?.id ?? null) !== record.workspaceId) throw new Error('Submission workspace no longer resolves to its recorded project');
    return b;
  }
  async function accepted(id) {
    if (!uuid.test(id)) throw new Error('Invalid submission ID');
    const record = await optionalJson(path(acceptedDir, id));
    return validateSubmission(record, id);
  }
  function autoRecord(request) {
    const batch = JSON.parse(request.batch);
    const record = JSON.parse(batch.text);
    if (record.kind !== 'automatic' || autoOwner(record.source) !== request.owner) {
      throw new Error('Invalid frozen automatic source');
    }
    return { ...record, id: request.id };
  }
  // The scanner supplies a selected, contiguous range for one source in this
  // initial integration. Positions are program-owned, never model outputs.
  async function admitAutomatic({ source, host, workspace, from, next, records, scanDay, manualScanId, complete, rescan = false, reconcile = rescan, prefixChanged = false }, needsScreening = false) {
    if (needsScreening && (typeof complete !== 'boolean' ||
        (manualScanId === undefined ? (typeof scanDay !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(scanDay)) :
          (scanDay !== undefined || typeof manualScanId !== 'string' || !uuid.test(manualScanId))))) throw new Error('Missing or conflicting scan range metadata');
    if (typeof source !== 'string' || !source || !['codex','claude-code','dsh'].includes(host) ||
        typeof workspace !== 'string' || !workspace || !Array.isArray(records) || !records.length ||
        ![from, next?.seq, next?.offset].every(Number.isSafeInteger) ||
        from < 0 || next.seq !== 0 || next.offset <= from ||
        !Number.isSafeInteger(next.size) || next.size < 0 ||
        !Number.isFinite(next.mtimeMs)) throw new Error('Invalid automatic range');
    const scope = await cliScope(workspace, { brainRoot: root });
    if (scope.workspaceError || !scope.project) throw new Error('Automatic workspace not resolved');
    const prior = queue.prior(autoOwner(source)).positions[source];
    if (!rescan && prior && prior.offset === next.offset && prior.size === next.size &&
        prior.mtimeMs === next.mtimeMs) return;
    if (!rescan && prior && (next.offset <= prior.offset || next.size < prior.size ||
        (next.size === prior.size && next.mtimeMs !== prior.mtimeMs))) {
      throw new Error('Automatic source changed; rescan required before settling');
    }
    if (rescan) {
      if (!needsScreening || !prior || from!==0 || prior.sourceRoot!==next.sourceRoot ||
          (prior.size<=next.size && !(prior.size===next.size && prior.mtimeMs!==next.mtimeMs) && prior.locator===next.locator &&
            !(prefixChanged===true&&prior.tail&&next.tail&&next.size>prior.size)))
        throw Error('Invalid automatic source rescan');
    } else if ((prior?.offset ?? 0) !== from) throw new Error('Automatic source range is not contiguous');
    const dsh=needsScreening&&host==='dsh'&&next.header?classifyDshRange(records,prior,next,{rescan}):null;
    if(dsh){const {disposition,priorWork,...role}=dsh;next={...next,...role};}
    const record = {
      kind: 'automatic', source, host, workspace: scope.project.workspace, workspaceId: scope.project.id,
      ...(dsh?.disposition?{disposition:dsh.disposition,priorWork:!!dsh.priorWork}:
        needsScreening&&host==='codex'&&records.every(r=>r.origin==='session-metadata')?{disposition:'context-only'}:{}),
      records, ...(needsScreening ? { needsScreening, complete } : {}), ...(rescan?{rescan:true}:{}), ...(reconcile?{reconcile:true}:{}),
    };
    await scopeFor(record);
    const batch = {
      text: JSON.stringify(record), positions: { [source]: next.workspace ? {...next,workspace:record.workspace} : next },
      ranges: [{ sessionId: source, fromSeq: from, beforeSeq: next.offset,
        ...(needsScreening ? { ...(manualScanId===undefined?{scanDay}:{manualScanId}), scannedBytes: next.offset - from } : {}), ...(rescan?{rescan:true}:{}), ...(reconcile?{reconcile:true}:{}) }],
      remaining: false,
    };
    // Insert the frozen batch with its request in one SQLite statement.
    // A failed request retains its own original range for retry.
    if (needsScreening) {
      // An already admitted range owns its original scan-day allocation.
      // Recovery uses its frozen request, not a second admission.
      const existing = queue.unfinished(autoOwner(source));
      const arranged = manualScanId===undefined ? queue.automaticScanned(scanDay) : queue.manualScanned(manualScanId);
      if (!existing && arranged + next.offset - from > dailyMaximum) {
        throw new Error(manualScanId===undefined ? 'Daily scan capacity exceeded' : 'Manual scan capacity exceeded');
      }
    }
    const request = queue.enqueue(autoOwner(source), undefined, batch);
    if (request.batch !== JSON.stringify(batch)) throw new Error('Automatic source has an earlier unfinished range');
    if (request.state === 'failed') queue.retryOwner(request.owner);
  }
  async function admit() {
    const records = [];
    for (const name of await listSubmissionFiles(root)) {
      try { const record=await readSubmission(root,name);if(record.kind!=='scan')records.push({name,record}); }
      catch (error) { log('invalid submission ' + name + ': ' + error.message); }
    }
    records.sort((a,b) => a.record.timestamp.localeCompare(b.record.timestamp) || a.record.id.localeCompare(b.record.id));
    for (const { name, record } of records) {
      signal?.throwIfAborted();
      try {
        if(record.native){
          if(nativeSubmissionId(record.native.sourceKey)!==record.id)throw Error('Invalid native submission identity');
          const settled=await optionalJson(path(receiptDir,record.id));
          if(settled?.state==='completed'){
            const req=queue.explicitRequest(key(record.id));
            if(!matchesNativeReceipt(settled,record)||req?.id!==settled.requestId||req?.state!=='completed')throw Error('Conflicting native completion receipt');
            await rm(join(inboxDirectory(root),name));continue;
          }
        }
        const old = await optionalJson(path(acceptedDir, record.id));
        if (old && JSON.stringify(old) !== JSON.stringify(record) && !sameNativeSource(old,record)) throw new Error('Conflicting submission ID');
        if (!old) {
          await scopeFor(record);
          await atomicJson(path(acceptedDir, record.id), record);
        }
        const request = queue.enqueue(owner(record.id), { key: key(record.id), text: JSON.stringify(old??record) });
        await receipt(old??record, request);
        await rm(join(inboxDirectory(root), name));
      } catch (error) { log('submission ' + record.id + ': ' + error.message); }
    }
  }
  async function reconcile() {
    let names;
    try { names = await readdir(acceptedDir); }
    catch (error) { if (error.code === 'ENOENT') return; throw error; }
    for (const name of names) {
      const id = name.endsWith('.json') ? name.slice(0, -5) : '';
      if (!uuid.test(id)) continue;
      const record = await accepted(id);
      const req = queue.explicitRequest(key(id));
      if (req) {await receipt(record, req);await discardCompletedNative(record,req);}
    }
  }
  function publicationMembers(plan, request) {
    if (plan.members === undefined) return [request];
    if (!automatic(request) || !Array.isArray(plan.members) || plan.members.length < 2 ||
        plan.members[0] !== request.id || new Set(plan.members).size !== plan.members.length)
      throw Error('Invalid automatic publication members');
    return plan.members.map(id => {
      const member = queue.get(id);
      if (!member || !automatic(member)) throw Error('Missing automatic publication member');
      return member;
    });
  }
  async function commit(plan, record, request) {
    const scope = await scopeFor(record);
    if (plan.requestId !== request.id || plan.submissionId !== record.id || plan.workspace !== record.workspace || plan.workspaceId !== record.workspaceId) throw new Error('Prepared publication identity mismatch');
    const members = publicationMembers(plan, request);
    if (request.state === 'completed') {
      if (members.some(m => m.state !== 'completed')) throw Error('Incomplete publication settlement');
      if (external(request)) await receipt(record, request);
      await rm(path(planDir, request.id));
      if(external(request))await discardCompletedNative(record,request);
      return;
    }
    for (const member of members) {
      if (automatic(member)) {
        const original = autoRecord(member);
        await scopeFor(original);
        if (original.workspaceId !== record.workspaceId || original.workspace !== record.workspace)
          throw Error('Automatic publication crosses project scope');
      }
      if (member.state === 'failed') queue.retryOwner(member.owner);
      const active = queue.get(member.id);
      if (active.state === 'pending') queue.start(active.id);
      else if (active.state !== 'running') throw Error('Prepared publication has no active queue request');
    }
    await publishPlan(scope, plan, afterFile);
    queue.completeMany(members.map(member => ({request:member,result:{
      session: plan.session, report: plan.report, remaining: false,
      ...(automatic(member) ? { positions: JSON.parse(member.batch).positions } : {})
    }})));
    if (external(request)) await receipt(record, queue.get(request.id), { changed: plan.files.map(f => f.name) });
    await rm(path(planDir, request.id));
    if(external(request))await discardCompletedNative(record,queue.get(request.id));
  }
  async function recoverPlans() {
    let names;
    try { names = await readdir(planDir); }
    catch (error) { if (error.code === 'ENOENT') return; throw error; }
    for (const name of names.filter(n => n.endsWith('.json')).sort()) {
      const plan = await optionalJson(join(planDir, name));
      if (name !== plan?.requestId + '.json') throw new Error('Invalid prepared publication name');
      const request = queue.get(plan.requestId);
      if (!request || !(external(request) || automatic(request))) throw new Error('Prepared publication has no owned queue request');
      if (automatic(request) && request.state === 'completed') {
        if (plan.submissionId !== request.id || publicationMembers(plan,request).some(m=>m.state!=='completed')) throw new Error('Prepared automatic publication identity mismatch');
        await rm(path(planDir, request.id)); continue;
      }
      await commit(plan, automatic(request) ? autoRecord(request) : await accepted(plan.submissionId), request);
    }
  }
  async function process(request, related = [], authorizeHistory = () => true) {
    const record = automatic(request) ? autoRecord(request) : await accepted(request.owner.slice('carry-cli:'.length));
    const members = [request,...related], started = [];
    let directory, prepared = false;
    try {
      for (const member of members) {
        queue.start(member.id); started.push(member);
      }
      const scope = await scopeFor(record);
      for (const member of members) {
        if (related.length) {
          const original = autoRecord(member);
          await scopeFor(original);
          if (original.workspaceId !== record.workspaceId || original.workspace !== record.workspace)
            throw Error('Automatic maintenance crosses project scope');
        }
      }
      await checkedPath(root, scope.globalDir);
      if (scope.project) await checkedPath(root, scope.project.directory);
      await prepareMemoryDirectories(scope);
      const before = await snapshotMemory(scope);
      if (!automatic(request)) {
        if (!request.batch) queue.freeze(request.id, { text: JSON.stringify(record), positions: {}, ranges: [], remaining: false });
        else if (JSON.parse(request.batch).text !== JSON.stringify(record)) throw new Error('Frozen material differs from admitted source');
        await receipt(record, queue.get(request.id));
      }
      directory = join(runsDir, randomUUID());
      const stage = join(directory, 'stage'), folder = join(directory, 'work');
      await mkdir(folder, { recursive: true, mode: 0o700 });
      const stagedScope = await resolveMemoryScope(record.workspace, stage);
      await prepareMemoryDirectories(stagedScope);
      for (const [name, text] of before) await atomicText(memoryTarget(stagedScope, name), text);
      const materialsPath = join(folder, 'materials.txt');
      if (related.length) {
        const transcripts = [];
        for (const [index, member] of members.entries()) {
          const original = autoRecord(member);
          const payloadPath = join(folder,'conversation-' + (index+1) + '.txt');
          let firstTime = null, lastTime = null;
          for (const r of original.records) {
            const value = r.time ?? r.record?.timestamp;
            const time = typeof value === 'number' ? value : Date.parse(value ?? '');
            if (!Number.isFinite(time)) continue;
            firstTime = firstTime === null ? time : Math.min(firstTime,time);
            lastTime = lastTime === null ? time : Math.max(lastTime,time);
          }
          const range = JSON.parse(member.batch).ranges[0];
          await writeReadableMaterial(payloadPath, JSON.stringify({
            host:original.host, source:original.source, range, records:reflectionRecords(original),
            ...(original.reconcile?{sourceType:'rewritten original session; reconcile earlier memory using original sequence'}:{})
          },null,2));
          transcripts.push({host:original.host,source:original.source,range,
            firstTime,
            lastTime,
            payload_path:payloadPath,mode:original.reconcile?'reconcile':'new'});
        }
        transcripts.sort((a,b)=>(a.firstTime??Infinity)-(b.firstTime??Infinity));
        await atomicText(materialsPath,JSON.stringify({
          kind:'multi_transcript_reflection_payload',workspace:record.workspace,transcripts
        },null,2));
      } else if(record.native){
        const evidence=[];
        for(const event of record.native.evidence){
          const target=join(folder,'original-event-'+event.seq+'.txt');
          await writeReadableMaterial(target,event.text);evidence.push('Event '+event.seq+': '+target);
        }
        const text=(record.kind==='explicit'?'Host-validated explicit user request':'Assistant-submitted note; verify its claim against original evidence')+
          '\nSource: '+record.native.sourceKey+'\nWorkspace: '+record.workspace+'\nOriginal user message:\n'+record.native.originalText+
          (record.kind==='note'?'\nAssistant observation:\n'+record.text:'')+'\n\nOriginal exchange:\n'+record.native.material+
          '\n\nOriginal images supplied with M1: '+record.native.images.length+'\n'+
          (evidence.length?'\nOriginal events available on demand (same session):\n'+evidence.join('\n')+'\n':'');
        await writeReadableMaterial(materialsPath,text);
      } else await writeReadableMaterial(materialsPath, JSON.stringify(automatic(request) ? {
        kind: 'automatic', host: record.host, workspace: record.workspace, source: record.source,
        sourceType: record.reconcile ? 'rewritten original session; reconcile earlier memory using original sequence, do not assume earlier messages are new decisions' : 'original session records; verify user attribution and context',
        records: reflectionRecords(record),
      } : {
        submissionId: record.id, kind: record.kind, host: record.host, workspace: record.workspace,
        sourceType: record.kind === 'explicit' ? 'host-relayed user request; original session events not independently supplied' : 'host-submitted assistant observation; verify source and scope',
        text: record.text,
      }, null, 2));
      signal?.throwIfAborted();
      const rewritten = new Set(automatic(request)?members.map(autoRecord).filter(r=>r.rescan).map(r=>r.source):[]);
      const history = automatic(request) ? [...queue.automaticStates()]
        .filter(([source,state])=>!rewritten.has(source) && state.settled && !state.position?.excludedMaintenance && !state.position?.rolePending && authorizeHistory(source,state.position) && state.position?.workspace===record.workspace &&
          Number.isSafeInteger(state.position.byte) && state.position.byte>0)
        .map(([sessionId,state])=>({sessionId,position:state.position})) : [];
      if (!uuid.test(request.id)) throw Error('Invalid maintenance request ID');
      const sessionBase = await checkedPath(root, join(root, 'maintenance-sessions', request.id));
      const outcome = await run({ scope: stagedScope, directory, folder, materialsPath, record, signal, history,
        sessionBase, queueRequestId: request.id });
      if (!outcome || typeof outcome.session !== 'string' || !outcome.session || typeof outcome.report !== 'string' || !outcome.report.trim()) throw new Error('Missing verified maintenance result');
      const after = await snapshotMemory(stagedScope);
      const current = await snapshotMemory(scope);
      if (current.size !== before.size || [...before].some(([n,t]) => current.get(n) !== t)) throw new Error('Memory changed during maintenance; rerun from current memory');
      const plan = buildPlan(request, record, outcome, before, after, stage);
      if (related.length) plan.members = members.map(m=>m.id);
      await validatePlan(scope, plan);
      await atomicJson(path(planDir, request.id), plan);
      prepared = true;
      await commit(plan, record, queue.get(request.id));
    } catch (error) {
      // Once a plan is durable, recover it before starting any new work.
      if (prepared) throw error;
      for (const member of started) queue.fail(member.id, error);
      if (external(request)) await receipt(record, queue.get(request.id));
      log('maintenance ' + record.id + ': ' + error.message);
    } finally {
      if (directory) await rm(directory, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
    }
  }
  async function screenAndProcess(requests, select, authorizeHistory) {
    const valid=[];
    for(const request of requests){
      try{await scopeFor(autoRecord(request));valid.push(request)}
      catch(error){log('automatic workspace: '+String(error?.message??error));}
    }
    requests=valid;
    const candidates = requests.map(request => {
      const record = autoRecord(request);
      const range = JSON.parse(request.batch).ranges[0];
      return { id: request.id, source: record.source, host: record.host,
        workspace: record.workspace, complete: !record.reconcile && record.complete && range.fromSeq === 0 && !isContextRisk(record),
        records: reflectionRecords(record) };
    });
    if (!candidates.length || !select) return;
    let decisions;
    try {
      decisions = screeningDecisions(candidates, await select(candidates));
    } catch (error) {
      log('automatic screening: ' + String(error?.message ?? error));
      return; // No settlement on an unverified selection result.
    }
    const selectedByProject = new Map();
    for (const request of requests) {
      signal?.throwIfAborted();
      const decision = decisions.get(request.id);
      if (!decision) continue;
      if (decision.action === 'skip') {
        await scopeFor(autoRecord(request));
        queue.start(request.id);
        queue.complete(request, { session: '', report: 'Screened: ' + decision.reason,
          positions: JSON.parse(request.batch).positions, remaining: false });
      } else {
        const record = autoRecord(request);
        const group = selectedByProject.get(record.workspaceId) ?? [];
        group.push(request); selectedByProject.set(record.workspaceId,group);
      }
    }
    for (const [first,...related] of selectedByProject.values()) {
      signal?.throwIfAborted();
      await process(first,related,authorizeHistory);
    }
  }
  async function cycle({ retry, selected = [], scanned = [], select, retryAutomatic = false, authorizeAutomatic = (_source,position) => !position?.sourceRoot, authorizeHistory = authorizeAutomatic } = {}) {
    signal?.throwIfAborted();
    await recoverPlans();
    await reconcile();
    await admit();
    if (retry) {
      const record = await accepted(retry);
      const request = queue.explicitRequest(key(record.id));
      if (!request) throw new Error('Submission has not been admitted');
      queue.retryOwner(request.owner);
      await receipt(record, queue.get(request.id));
    }
    for (const request of queue.pending()) {
      signal?.throwIfAborted();
      if (external(request)) await process(request);
    }
    for (const batch of selected) {
      signal?.throwIfAborted();
      await admitAutomatic(batch);
    }
    for (const batch of scanned) {
      signal?.throwIfAborted();
      await admitAutomatic(batch, true);
    }
    if (retryAutomatic) queue.retryAutomatic();
    const pendingScreen = [];
    for (const request of queue.pending()) {
      signal?.throwIfAborted();
      if (!automatic(request)) continue;
      const record = autoRecord(request);
      if (!authorizeAutomatic(record.source,JSON.parse(request.batch).positions[record.source])) continue;
      if(record.disposition){
        await scopeFor(record);
        const report=record.disposition==='maintenance-session'?
          'Excluded native maintenance session'+(record.priorWork?'; earlier settled material requires review':''):
          'No new own work material in this range; original records retained at source';
        queue.start(request.id);
        queue.complete(request,{session:'',report,positions:JSON.parse(request.batch).positions,remaining:false});
        continue;
      }
      if (record.needsScreening) pendingScreen.push(request);
      else await process(request,[],authorizeHistory);
    }
    if (select) {
      // Existing maintenance uses a soft 150k-character material budget.
      // Keep an oversized source by itself rather than dropping its records.
      let group = [], chars = 0;
      for (const request of pendingScreen) {
        const size = request.batch.length;
        if (group.length && chars + size > 150_000) {
          await screenAndProcess(group, select, authorizeHistory);
          group = []; chars = 0;
        }
        group.push(request); chars += size;
      }
      await screenAndProcess(group, select, authorizeHistory);
    }
    return queue.counts();
  }
  return { cycle,supersedeScanned:(source,id,reason)=>queue.supersedeAutomatic(source,id,reason),
    automaticScanned: day => queue.automaticScanned(day),
    manualScanned: id => queue.manualScanned(id),
    manualScanResult: id => queue.manualScanResult(id),
    automaticStates: () => queue.automaticStates(),
    admitScanned: batch => admitAutomatic(batch, true), close: () => queue.close() };
}
