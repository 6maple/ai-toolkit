import { createHash } from 'node:crypto';
import { lstat, open, readdir, realpath } from 'node:fs/promises';
import { join, relative, posix } from 'node:path';
import { readJsonlPage } from './jsonl.mjs';
import { readZstdPage } from './zstd.mjs';
import { physicalTail, matchesPhysicalTail } from './source-tail.mjs';

// Orca's reverted rollout naming keeps the thread ID before an optional rollout ID.
const codexFile = /^rollout-.+-([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})(?:_[0-9a-f-]{36})?\.jsonl(?:\.zst)?$/i;
export function sameCodexRollout(a,b){
  return typeof a==='string'&&typeof b==='string'&&
    ['sessions','archived_sessions'].includes(a.split('/')[0])&&
    ['sessions','archived_sessions'].includes(b.split('/')[0])&&
    !!codexFile.exec(posix.basename(a))&&posix.basename(a)===posix.basename(b);
}
const dshFile = /^session(?:\.v\d+)?\.jsonl(?:\.zstd)?$/;
const compressed = locator => /\.zst(?:d)?$/.test(locator);
const hash = raw => createHash('sha256').update(raw, 'utf8').digest('hex');

function filename(host, locator) {
  return host === 'codex' ? codexFile.exec(locator.split('/').at(-1))
    : dshFile.exec(locator.split('/').at(-1));
}

function headerOf(host, r) {
  const h = host === 'codex' && r.type === 'session_meta' ? r.payload
    : host === 'dsh' && r.type === 'session' ? r : null;
  if (!h || typeof h.id !== 'string' || !h.id) throw Error('Missing native session header');
  if(host==='dsh'&&h.version>=2&&(typeof h.isSeeded!=='boolean'||Object.hasOwn(h,'seedLength')))throw Error('Invalid current DSH seed header');
  return { id: h.id, cwd: h.cwd ?? null, version: h.version ?? null,
    parentSession: h.parentSession ?? h.forked_from_id ?? h.parent_thread_id ?? null,
    seedLength: h.seedLength ?? null, origin: h.origin ?? null, ...(host==='dsh'?{isSeeded:h.version>=2?h.isSeeded: h.seedLength!=null}: {}) };
}

function packedCount(r){
  if(!['text-chunks','reasoning-chunks','tool-call-chunks'].includes(r.type))return 0;
  const values=r.type==='tool-call-chunks'?r.data?.args:r.data?.texts;
  if(!Number.isSafeInteger(r.seq0)||r.seq0<0||!Number.isSafeInteger(r.time0)||!Array.isArray(values)||!values.length||values.some(v=>typeof v!=='string')||
     !Number.isSafeInteger(r.seq0+values.length-1)||!Array.isArray(r.data?.dt)||r.data.dt.length!==values.length-1||r.data.dt.some(n=>!Number.isSafeInteger(n)))
    throw Error('Invalid DSH packed event range');
  let time=r.time0;for(const gap of r.data.dt){time+=gap;if(!Number.isSafeInteger(time))throw Error('Invalid DSH packed event time')}
  return values.length;
}

// Preserve all records. Mark known representations and leave unknown records
// visible to subsequent analysis rather than treating them as low value.
function originOf(host, r, header) {
  if (host === 'codex') {
    const p = r.payload ?? {}, item = p.item ?? p;
    if (r.type === 'session_meta') return 'session-metadata';
    if (r.type==='turn_context')return 'turn-context';
    if (r.type === 'compacted' || p.type === 'context_compacted') return 'compaction';
    if (r.type === 'retained_context' || item.metadata?.retained_source) return 'retained-context';
    if (r.type === 'event_msg' && p.type === 'thread_rolled_back') return 'rollback';
    if (r.type === 'event_msg' && p.type === 'user_message') return 'user-event';
    if (r.type === 'response_item' && item.role === 'user') return 'user-role-candidate';
    if (r.type === 'response_item' && item.role === 'assistant') return 'assistant';
    return 'other-record';
  }
  if (r.type === 'session') return 'session-metadata';
  const seq=Number.isSafeInteger(r.seq)?r.seq:r.seq0;
  const count=packedCount(r);
  if (Number.isSafeInteger(seq) && Number.isSafeInteger(header.seedLength) && seq < header.seedLength)
    return count&&seq+count>header.seedLength?'mixed-inherited-chunks':'inherited-history';
  if(r.type==='session/end-seed')return 'seed-boundary';
  if(r.type==='plugin:carry/memory-run')return 'maintenance-marker';
  if (['plugin:carry/memory-batch','plugin:carry/memory-maintained'].includes(r.type)) return 'maintenance-receipt';
  if (r.type==='plugin:carry/task-origin')return 'work-marker';
  if (count)return 'assistant-stream';
  if (r.type==='assistant/chunk')return 'assistant-stream';
  if (r.type==='command/run'&&r.data?.source?.kind==='user')return header.origin==='subagent'?'delegated-user-envelope':'user-command-candidate';
  if (r.type?.startsWith('compaction/')) return 'compaction';
  if (r.type === 'user/message') return r.data?.source?.kind === 'user' ? (header.origin==='subagent'?'delegated-user-envelope':'user-candidate') : 'injected-or-agent-input';
  if (r.type === 'assistant/message') return 'assistant';
  return 'other-record';
}

async function page(file, session, position, maxBytes) {
  const start = position?.byte ?? 0;
  if (!compressed(session.locator)) {
    const p = await readJsonlPage(file,{start,end:session.bytes,maxBytes});
    return {...p, cursor:null};
  }
  const cursor = position?.cursor ?? {start:0,decodedOffset:0};
  const p = await readZstdPage(file,{...cursor,end:session.bytes,maxBytes});
  const length = p.data.lastIndexOf(10)+1;
  const records=[];
  const decoder = new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
  let offset=0;
  while(offset<length){
    const nl=p.data.indexOf(10,offset);
    records.push({start:start+offset,end:start+nl+1,
      raw:decoder.decode(p.data.subarray(offset,nl)).replace(/\r$/,'')});
    offset=nl+1;
  }
  // A page can end in the middle of a record. Retain only complete records
  // and derive the exact continuation using the existing decoder.
  let next=p.next, status=p.status;
  if(length!==p.data.length){
    next=length===0?cursor:(await readZstdPage(file,{...cursor,end:session.bytes,maxBytes:length})).next;
    status=p.status==='complete'?'incomplete-tail'
      :p.status==='incomplete-frame'?'incomplete-frame'
      :length===0?'record-exceeds-page':'more';
  }
  return {records,next:start+length,cursor:next,status,bytesRead:length,
    decodedBytes:p.decodedBytes};
}

// One small shared adapter for these file layouts. Native identity is taken
// from the first record, not assigned from a transient discovery index.
export async function createRolloutSource({host,root,instanceId}){
  if(!['codex','dsh'].includes(host)||typeof instanceId!=='string'||!instanceId)throw Error('Invalid source instance');
  const base=await realpath(root);
  async function discover(){
    const sessions=[],issues=[];
    async function walk(parts){
      let entries;
      try{entries=await readdir(join(base,...parts),{withFileTypes:true});}
      catch(e){if(e.code!=='ENOENT')issues.push({locator:parts.join('/'),reason:e.code??e.message});return;}
      for(const e of entries){
        const p=[...parts,e.name],locator=p.join('/');
        if(e.isSymbolicLink()){issues.push({locator,reason:'link-not-followed'});continue;}
        if(e.isDirectory()){await walk(p);continue;}
        if(!e.isFile()||!filename(host,locator))continue;
        try{
          const st=await lstat(join(base,...p));
          if(!st.isFile()||st.isSymbolicLink())throw Error('Not a regular source');
          sessions.push({host,instanceId,locator,bytes:st.size,mtimeMs:st.mtimeMs,
            idHint:host==='codex'?filename(host,locator)[1].toLowerCase():null});
        }catch(e){issues.push({locator,reason:e.code??e.message});}
      }
    }
    if(host==='codex'){await walk(['sessions']);await walk(['archived_sessions']);}else await walk([]);
    // Same selection as Orca src/shared/dsh-session-log.ts: highest generation,
    // then newer mtime, with compressed preferred on a tie. Unsupported newer
    // generations must not fall back to an older copy of the same session.
    if (host === 'dsh') {
      const canonical = new Map();
      for (const file of sessions) {
        const dir = posix.dirname(file.locator);
        const version = Number(/\.v(\d+)\.jsonl/.exec(posix.basename(file.locator))?.[1] ?? 0);
        const current = canonical.get(dir);
        if (!current || version > current.version || (version === current.version &&
            (file.mtimeMs > current.file.mtimeMs ||
             (file.mtimeMs === current.file.mtimeMs && compressed(file.locator))))) {
          canonical.set(dir,{file,version});
        }
      }
      sessions.length = 0;
      for (const {file,version} of canonical.values()) {
        if (version > 4 || !Number.isSafeInteger(version)) issues.push({locator:file.locator,reason:'unsupported-dsh-generation'});
        else sessions.push(file);
      }
    }
    sessions.sort((a,b)=>b.mtimeMs-a.mtimeMs||a.locator.localeCompare(b.locator));
    return {sessions,issues};
  }
  async function withFile(session,fn){
    const p=session?.locator?.split('/');
    if(session?.host!==host||session.instanceId!==instanceId||!p||
      p.some(v=>!v||v==='.'||v==='..'||v.includes(':')||v.includes('\\'))||
      !filename(host,session.locator)||
      (host==='codex'&&!['sessions','archived_sessions'].includes(p[0])))throw Error('Invalid source locator');
    const path=join(base,...p);
    if(relative(path,await realpath(path))!=='')throw Error('Source link or root escape');
    const file=await open(path,'r');
    try{
      const st=await file.stat();
      if(!st.isFile()||st.size<session.bytes||
        (st.size===session.bytes&&st.mtimeMs!==session.mtimeMs))throw Error('Source changed since discovery');
      const result=await fn(file);
      const after=await file.stat();
      if(st.size!==after.size||st.mtimeMs!==after.mtimeMs)throw Error('Source changed during read; retry');
      return result;
    }finally{await file.close();}
  }
  async function read(session,{position,maxBytes}){
    if(!Number.isSafeInteger(maxBytes)||maxBytes<1||!Number.isSafeInteger(session.bytes)||
       session.bytes<0||!Number.isFinite(session.mtimeMs))throw Error('Invalid source range');
    const moved = position && position.locator!==session.locator;
    if(position&&((moved&&!(host==='codex'&&sameCodexRollout(position.locator,session.locator)))||position.host!==host||position.instanceId!==instanceId||
      !Number.isSafeInteger(position.byte)||position.byte<0||!position.header||
      session.bytes<position.size||(session.bytes===position.size&&session.mtimeMs!==position.mtimeMs))){
      throw Error('Source changed; rescan before resuming');
    }
    return withFile(session,async file=>{
      if(!await matchesPhysicalTail(file,position))throw Error('Source prefix changed; rescan required');
      if(moved){
        const initial=await page(file,session,undefined,Math.min(maxBytes,128*1024));
        if(!initial.records.length||JSON.stringify(headerOf(host,JSON.parse(initial.records[0].raw)))!==JSON.stringify(position.header))
          throw Error('Moved source header no longer matches; rescan required');
      }
      const p=await page(file,session,position,maxBytes);
      let header=position?.header??null;
      const parsed=p.records.map(row=>JSON.parse(row.raw));
      if(p.records[0]?.start===0){
        const native=headerOf(host,parsed[0]);
        if(host==='dsh'&&native.version>=2&&native.isSeeded){
          if(header?.isSeeded&&Number.isSafeInteger(header.seedLength)){
            if(JSON.stringify({...header,seedLength:null})!==JSON.stringify(native))throw Error('DSH seed header changed');
            native.seedLength=header.seedLength;
          }else{
            if(p.status!=='complete')return {records:[],header:native,next:null,status:'seed-boundary-unresolved',bytesRead:p.bytesRead};
            const markers=parsed.filter(r=>r.type==='session/end-seed'&&r.data?.inherited===true);
            const last=markers.at(-1);
            if(!last||!Number.isSafeInteger(last.seq)||last.seq<0)throw Error('Missing DSH inherited seed boundary');
            native.seedLength=last.seq;
          }
        }
        header=native;
      }
      const records=p.records.map((row,index)=>{
        const record=parsed[index];
        if(!record||typeof record!=='object'||Array.isArray(record))throw Error('Invalid source record');
        if(row.start===0){
          if(session.idHint&&header.id.toLowerCase()!==session.idHint)throw Error('Native session identity mismatch');
        }
        if(!header)throw Error('Native session identity missing');
        if(host==='dsh'&&header.version>=2&&record.type==='session/end-seed'&&record.data?.inherited===true&&(!header.isSeeded||!Number.isSafeInteger(record.seq)||record.seq>header.seedLength))throw Error('Unexpected DSH inherited seed marker');
        const count=host==='dsh'?packedCount(record):0;
        const id=record.uuid??record.payload?.id??record.seq??(count?record.seq0:null);
        const range={start:row.start,end:row.end};
        return {sessionId:header.id,id,time:record.timestamp??record.time??record.time0??null,
          origin:originOf(host,record,header),range,record,
          ...(host==='codex'&&record.type==='turn_context'?{cwd:record.payload?.cwd??null}:{}),
          ...(host==='dsh'?{sourceRole:header.origin==='subagent'?'subagent':(header.parentSession||header.isSeeded)?'fork-or-linked':'root',
            ...(count?{seqRange:{from:record.seq0,before:record.seq0+count},
              ...(Number.isSafeInteger(header.seedLength)&&record.seq0<header.seedLength&&record.seq0+count>header.seedLength?{inheritedBefore:header.seedLength}:{})}: {})}:{}),
          ref:{host,instanceId,locator:session.locator,sessionId:header.id,id,range,contentHash:hash(row.raw)}};
      });
      return {records,header,status:p.status,bytesRead:p.bytesRead,decodedBytes:p.decodedBytes,
        next:header?{host,instanceId,locator:session.locator,header,byte:p.next,cursor:p.cursor,
          size:session.bytes,mtimeMs:session.mtimeMs,tail:await physicalTail(file,session.bytes)}:null};
    });
  }
  async function resolve(ref,{maxBytes,knownPosition}){
    if(ref?.host!==host||ref.instanceId!==instanceId||!Number.isSafeInteger(maxBytes)||maxBytes<1||
      !Number.isSafeInteger(ref.range?.start)||!Number.isSafeInteger(ref.range?.end)||
      ref.range.start<0||ref.range.end<=ref.range.start)throw Error('Invalid source reference');
    if(ref.range.end-ref.range.start>maxBytes)return {status:'limit'};
    const {sessions}=await discover();
    let session=sessions.find(s=>s.locator===ref.locator);
    if(!session&&host==='codex'){
      const matches=sessions.filter(s=>s.idHint===ref.sessionId?.toLowerCase());
      if(matches.length===1&&sameCodexRollout(ref.locator,matches[0].locator))session=matches[0];
    }
    if(!session)throw Error('Referenced source missing or ambiguous');
    let position=knownPosition?{...knownPosition,byte:0,cursor:null}:undefined;
    for(;;){
      const p=await read(session,{position,maxBytes});
      for(const r of p.records){
        if(r.range.start!==ref.range.start)continue;
        if(r.sessionId!==ref.sessionId||r.id!==ref.id||r.range.end!==ref.range.end||
          r.ref.contentHash!==ref.contentHash)throw Error('Reference no longer matches original record');
        return {status:'resolved',record:r};
      }
      if(p.status!=='more'||!p.next||p.next.byte<=(position?.byte??0)||p.next.byte>ref.range.start)break;
      position=p.next;
    }
    throw Error('Reference could not be resolved in complete records');
  }
  async function identify(session){return withFile(session,async file=>{
    const p=await page(file,session,undefined,128*1024);
    if(!p.records.length)throw Error('Native session header unavailable');
    const header=headerOf(host,JSON.parse(p.records[0].raw));
    if(session.idHint&&header.id.toLowerCase()!==session.idHint)throw Error('Native session identity mismatch');
    return header;
  })}
  async function continuity(session,position){
    if(session.bytes<position.size)return false;
    return withFile(session,file=>matchesPhysicalTail(file,position));
  }
  return {discover,read,resolve,identify,continuity,snapshotTail:session=>withFile(session,file=>physicalTail(file,session.bytes))};
}
