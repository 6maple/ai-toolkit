import { realpath } from 'node:fs/promises';
import { relative } from 'node:path';
import { createClaudeSource } from './sources/claude-source.mjs';
import { createRolloutSource, sameCodexRollout } from './sources/rollout-source.mjs';
import { dailyMaximum } from './daily-scan.mjs';
import { dshOwnRows } from './source-evidence.mjs';

// Historical material is replay, bounded by the last settled original range.
// Use the existing source readers and keep only the currently read page.
export function createHistoryReader(entries, specs, workspace) {
  const allowed = new Map(entries.map(e=>[e.sessionId,e.position]));
  const cache = new Map(), discovered = new Map();
  const sameWorkspace = async cwd => !cwd || relative(await realpath(workspace),await realpath(cwd))==='';
  async function source(sessionId) {
    const bound=allowed.get(sessionId);
    if(bound?.excludedMaintenance||bound?.rolePending)throw Error('Historical source is not original work material');
    if(!bound?.workspace||!await sameWorkspace(bound.workspace))throw Error('Historical source is outside the authorized project');
    const [host,instanceId,id,branch]=JSON.parse(sessionId);
    const spec=specs.find(s=>s.host===host&&s.instanceId===instanceId);
    if(!spec||bound.host!==host||bound.instanceId!==instanceId)throw Error('Historical source is not registered');
    if(bound.sourceRoot && relative(await realpath(spec.root),bound.sourceRoot)!=='')throw Error('Historical source root is no longer authorized');
    const instance=JSON.stringify([host,instanceId]);
    if(!discovered.has(instance)){
      const reader=await (host==='claude-code'?createClaudeSource(spec):createRolloutSource(spec));
      discovered.set(instance,{reader,...await reader.discover()});
    }
    const {reader,sessions}=discovered.get(instance);
    const matches=host==='codex'?sessions.filter(s=>s.idHint===id?.toLowerCase()):host==='claude-code'?
      sessions.filter(s=>s.sessionId===id&&s.branchId===branch):sessions.filter(s=>s.locator===bound.locator);
    if(matches.length!==1)throw Error('Historical source is unavailable');
    const session=matches[0];
    if(host==='codex'&&!sameCodexRollout(bound.locator,session.locator))throw Error('Historical rollout identity changed');
    if(host==='claude-code'&&(session.sessionId!==id||session.branchId!==branch))throw Error('Historical source identity changed');
    if(session.bytes<bound.size||(session.bytes===bound.size&&session.mtimeMs!==bound.mtimeMs))throw Error('Historical source changed; original evidence is unavailable');
    if(bound.tail&&!await reader.continuity(session,bound))throw Error('Historical source prefix changed; original evidence is unavailable');
    return {reader,session,bound,host,id,branch};
  }
  async function check(data, page) {
    if(data.host!=='claude-code'&&(page.header?.id!==data.id||!page.header?.cwd||!await sameWorkspace(page.header.cwd)))
      throw Error('Historical source identity or workspace changed');
    for(const row of page.records) {
      if(!await sameWorkspace(row.cwd))throw Error('Historical record belongs to a different workspace');
      if(row.origin==='maintenance-marker')throw Error('Historical maintenance session cannot be replayed');
    }
  }
  async function pageAt(data, position) {
    const first=data.bound.workspaceStart??0;
    if(first>0&&!position){
      if(data.host!=='claude-code')throw Error('Historical workspace transition is not supported for this source');
      position={...data.bound,byte:first};
    }
    if(!position&&data.host==='dsh'&&data.bound.header?.isSeeded&&data.bound.header.version>=2)position={...data.bound,byte:0,cursor:null};
    const start=position?.byte??0, room=data.bound.byte-start;
    if(room<=0)return null;
    let page=await data.reader.read(data.session,{position,maxBytes:Math.min(room,128*1024)});
    if(!page.records.length&&page.status==='record-exceeds-page'&&room>128*1024)
      page=await data.reader.read(data.session,{position,maxBytes:Math.min(room,dailyMaximum)});
    await check(data,page);
    if(start===first&&data.host==='claude-code'&&!page.records.some(row=>row.cwd))
      throw Error('Original historical workspace cannot be confirmed');
    if(!page.records.length||!page.next||page.next.byte<=start||page.next.byte>data.bound.byte)
      throw Error('Historical source has no complete readable range at this position');
    return page;
  }
  return async function read({sessionId,byte=0,offset=0,reference}){
    if(!allowed.has(sessionId)||![byte,offset].every(Number.isSafeInteger)||byte<0||offset<0)
      throw Error('Invalid historical source or position');
    const key=reference?JSON.stringify(reference):null;
    let prior=cache.get(sessionId);
    // New page or reference: verify current source before providing evidence.
    if(!prior||prior.byte!==byte||prior.key!==key){
      const data=await source(sessionId);
      let page, nextByte=null;
      if(reference){
        if(byte!==0||(reference.locator!==data.bound.locator&&!(data.host==='codex'&&sameCodexRollout(reference.locator,data.bound.locator)))||reference.instanceId!==data.bound.instanceId||
          reference.sessionId!==data.id||(data.host==='claude-code'?reference.branchId!==data.branch:reference.host!==data.host)||
          !Number.isSafeInteger(reference.range?.start)||!Number.isSafeInteger(reference.range?.end)||
          reference.range.start<(data.bound.workspaceStart??0)||reference.range.end<=reference.range.start||reference.range.end>data.bound.byte)
          throw Error('Reference is outside the settled original range');
        // Confirm the original header/scope before resolving an exact record.
        await pageAt(data);
        const resolved=await data.reader.resolve(reference,{maxBytes:dailyMaximum,...(data.host==='dsh'&&data.bound.header?.isSeeded&&data.bound.header.version>=2?{knownPosition:data.bound}:{})});
        if(resolved.status!=='resolved')throw Error('Historical reference could not be resolved');
        if(!await sameWorkspace(resolved.record.cwd)||['maintenance-marker','maintenance-receipt','inherited-history'].includes(resolved.record.origin))
          throw Error('Historical record is outside the authorized scope');
        page={records:[resolved.record]};
      }else{
        if(byte!==0&&(!prior||prior.key!==null||prior.nextByte!==byte))
          throw Error('Use the returned nextByte, or restart at zero');
        page=await pageAt(data,byte===0?undefined:prior.position);
        if(!page)throw Error('Historical range is already complete');
        nextByte=page.next.byte<data.bound.byte?page.next.byte:null;
      }
      const records=data.host==='dsh'?dshOwnRows(page.records):page.records;
      prior={byte,key,nextByte,position:page.next,text:JSON.stringify(records,null,2)};
      cache.set(sessionId,prior);
    }
    if(offset>=prior.text.length||offset>0&&/[\uDC00-\uDFFF]/u.test(prior.text[offset]))
      throw Error('Use the returned nextOffset');
    let end=Math.min(prior.text.length,offset+12000);
    if(end<prior.text.length&&/[\uD800-\uDBFF]/u.test(prior.text[end-1]))end--;
    return {mode:'replay',sessionId,byte,text:prior.text.slice(offset,end),
      nextOffset:end<prior.text.length?end:null,nextByte:end===prior.text.length?prior.nextByte:null};
  };
}