import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,appendFile,utimes,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {openService} from '../src/service.mjs';
import {automaticSettings,createScheduledCycle} from '../src/scheduled-cycle.mjs';
const day=(n,h=23)=>new Date(2026,11,n,h);
const id='11111111-1111-4111-8111-111111111111';
async function fixture(t) {
 const root=await mkdtemp(join(tmpdir(),'carry-scheduled-'));
 t.after(()=>rm(root,{recursive:true,force:true,maxRetries:4,retryDelay:100}));
 const memory=join(root,'memory'),workspace=join(root,'project'),history=join(root,'history');
 const file=join(history,'project',id+'.jsonl');
 await mkdir(dirname(file),{recursive:true});await mkdir(workspace);
 const row=(uuid,text)=>JSON.stringify({type:'user',uuid,sessionId:id,cwd:workspace,message:{role:'user',content:text}})+'\n';
 await writeFile(file,row('u1','first requirement'));await utimes(file,day(9,12),day(9,12));
 const settings=automaticSettings({sources:[{host:'claude-code',root:history}]});
 return {memory,workspace,file,row,settings};
}
const choose=c=>({selected_conversations:c.map(x=>({conversation_id:x.id,reason:'fixture'})),skipped_conversations:[]});
test('scheduled cycle honors time, survives reopening, and reads appended source next day',async t=>{
 const f=await fixture(t);let calls=0,selections=0;
 const run=async ({materialsPath})=>{
  const input=JSON.parse(await readFile(materialsPath,'utf8'));
  assert.deepEqual(input.records.map(r=>r.id),calls++===0?['u1']:['u2']);
  return {session:'fixture',report:'verified'};
 };
 const select=async c=>{selections++;return choose(c)};
 let service=await openService(f.memory,{run});
 try {
  let scheduler=createScheduledCycle(f.memory,{service,settings:f.settings,select});
  assert.equal((await scheduler.tick({now:day(9,22)})).completed,0);
  assert.equal((await scheduler.tick({now:day(9)})).completed,1);
  assert.equal((await scheduler.tick({now:day(9)})).completed,1);
 } finally{service.close()}
 service=await openService(f.memory,{run});
 try{
  const scheduler=createScheduledCycle(f.memory,{service,settings:f.settings,select});
  assert.equal((await scheduler.tick({now:day(9)})).completed,1);
  await appendFile(f.file,f.row('u2','second requirement'));
  await utimes(f.file,day(10,12),day(10,12));
  assert.equal((await scheduler.tick({now:day(10)})).completed,2);
 }finally{service.close()}
 assert.equal(calls,2);assert.equal(selections,2);
});
test('scheduled failure remains frozen until next daily attempt, without new scan allocation',async t=>{
 const f=await fixture(t);let calls=0;
 let service=await openService(f.memory,{async run(){throw Error('unexpected maintenance')}});
 try{
  const scheduler=createScheduledCycle(f.memory,{service,settings:f.settings,select:async()=>{calls++;throw Error('fixture failure')}});
  assert.equal((await scheduler.tick({now:day(9)})).pending,1);
  assert.equal((await scheduler.tick({now:day(9)})).pending,1);
 }finally{service.close()}
 service=await openService(f.memory,{async run(){return {session:'fixture',report:'verified'}}});
 try{
  const scheduler=createScheduledCycle(f.memory,{service,settings:f.settings,select:async c=>{calls++;return choose(c)}});
  assert.equal((await scheduler.tick({now:day(10)})).completed,1);
  assert.equal(service.automaticScanned('2026-12-10'),0);
 }finally{service.close()}
 assert.equal(calls,2);
});
test('automatic settings are opt-in and refuse unregistered relative roots',()=>{
 assert.equal(automaticSettings(undefined),null);
 assert.throws(()=>automaticSettings({sources:[{host:'dsh',root:'relative'}]}),/Invalid/);
});
import {zstdCompressSync} from 'node:zlib';
test('scheduled scan feeds three real source adapters and prefers DSH canonical generation',async t=>{
 const f=await fixture(t);
 const root=dirname(f.memory), codex=join(root,'codex'), dsh=join(root,'dsh');
 const codexFile=join(codex,'archived_sessions','rollout-x-'+id+'.jsonl.zst');
 const dshFile=join(dsh,'project',id,'session.v4.jsonl.zstd');
 const rows={
  codex:[{type:'session_meta',payload:{id,cwd:f.workspace}},{type:'event_msg',payload:{type:'user_message',message:'codex original'}}],
  dsh:[{type:'session',id,version:4,isSeeded:false,cwd:f.workspace},{type:'user/message',seq:0,data:{source:{kind:'user'},content:[{type:'text',text:'dsh original'}]}}],
 };
 const raw=rs=>Buffer.from(rs.map(r=>JSON.stringify(r)+'\n').join(''));
 for(const [file,rs,n] of [[codexFile,rows.codex,8],[dshFile,rows.dsh,7]]){
  await mkdir(dirname(file),{recursive:true});await writeFile(file,zstdCompressSync(raw(rs)));await utimes(file,day(n,12),day(n,12));
 }
 const stale=join(dirname(dshFile),'session.v3.jsonl');
 await writeFile(stale,'{}\n');await utimes(stale,day(9,12),day(9,12));
 const settings=automaticSettings({sources:[...f.settings.sources,{host:'codex',root:codex},{host:'dsh',root:dsh}]});
 const seen=[];
 const service=await openService(f.memory,{async run({record,materialsPath}){
  const m=JSON.parse(await readFile(materialsPath,'utf8'));
  assert.equal(m.kind,'multi_transcript_reflection_payload');
  for(const transcript of m.transcripts){
    const payload=JSON.parse(await readFile(transcript.payload_path,'utf8'));
    if(rows[payload.host])assert.deepEqual(payload.records.map(r=>r.record),rows[payload.host]);
    seen.push(payload.host);
  }
  return {session:'fixture',report:'verified'};
 }});
 try{
  const scheduler=createScheduledCycle(f.memory,{service,settings,select:async c=>choose(c)});
  assert.equal((await scheduler.tick({now:day(9)})).completed,3);
  assert.equal((await scheduler.tick({now:day(10)})).completed,3);
 }finally{service.close()}
 assert.deepEqual(seen,['claude-code','codex','dsh']);
});
test('interruption after admission resumes same-day frozen material without allocating twice',async t=>{
 const f=await fixture(t);
 let service=await openService(f.memory,{async run(){throw Error('must not run')}});
 let bytes;
 try{
  const wrapped={...service,async cycle(args){if(args.select)throw Error('fixture interruption');return service.cycle(args)}};
  const scheduler=createScheduledCycle(f.memory,{service:wrapped,settings:f.settings,select:async c=>choose(c)});
  await assert.rejects(scheduler.tick({now:day(9)}),/fixture interruption/);
  bytes=service.automaticScanned('2026-12-09');assert.ok(bytes>0);
 }finally{service.close()}
 let calls=0;
 service=await openService(f.memory,{async run(){calls++;return {session:'fixture',report:'verified'}}});
 try{
  const scheduler=createScheduledCycle(f.memory,{service,settings:f.settings,select:async c=>choose(c)});
  assert.equal((await scheduler.tick({now:day(9)})).completed,1);
  assert.equal(service.automaticScanned('2026-12-09'),bytes);
 }finally{service.close()}
 assert.equal(calls,1);
});
import {randomUUID} from 'node:crypto';
test('manual and automatic scans share the cursor but have separate allocations and time gates',async t=>{
 const f=await fixture(t),manualScanId=randomUUID(),seen=[];
 const service=await openService(f.memory,{async run({materialsPath}){
  seen.push(...JSON.parse(await readFile(materialsPath,'utf8')).records.map(r=>r.id));
  return {session:'fixture',report:'verified'};
 }});
 try {
  const scheduler=createScheduledCycle(f.memory,{service,settings:f.settings,select:async c=>choose(c)});
  assert.equal((await scheduler.tick({now:day(9,22),manualScanId})).completed,1);
  const bytes=service.manualScanned(manualScanId);assert.ok(bytes>0);
  assert.equal(service.automaticScanned('2026-12-09'),0);
  await assert.rejects(readFile(join(f.memory,'automatic-day.json')),/ENOENT/);
  await appendFile(f.file,f.row('u2','new automatic material'));await utimes(f.file,day(9,22),day(9,22));
  assert.equal((await scheduler.tick({now:day(9)})).completed,2);
  const automatic=service.automaticScanned('2026-12-09');assert.ok(automatic>0);
  await appendFile(f.file,f.row('u3','new manual material'));await utimes(f.file,day(9),day(9));
  const other=randomUUID();
  assert.equal((await scheduler.tick({now:day(9),manualScanId:other})).completed,3);
  assert.ok(service.manualScanned(other)>0);
  assert.equal(service.manualScanned(manualScanId),bytes);
  assert.equal(service.automaticScanned('2026-12-09'),automatic);
  assert.deepEqual(seen,['u1','u2','u3']);
 }finally{service.close()}
});
test('manual scan can use authorized sources with timer disabled',async t=>{
 const f=await fixture(t),manualScanId=randomUUID();
 const settings=automaticSettings({enabled:false,sources:f.settings.sources});
 const service=await openService(f.memory,{async run(){return {session:'fixture',report:'verified'}}});
 try{
  const scheduler=createScheduledCycle(f.memory,{service,settings,select:async c=>choose(c)});
  assert.equal((await scheduler.tick({now:day(9)})).completed,0);
  assert.equal((await scheduler.tick({now:day(9),manualScanId})).completed,1);
  assert.equal(service.automaticScanned('2026-12-09'),0);
  assert.ok(service.manualScanned(manualScanId)>0);
 }finally{service.close()}
});
test('manual scan resumes admitted material after restart without charging automatic allocation',async t=>{
 const f=await fixture(t),manualScanId=randomUUID();let service=await openService(f.memory,{async run(){throw Error('must not run')}});
 let bytes;
 try{
  const wrapped={...service,async cycle(args){if(args.select)throw Error('fixture interruption');return service.cycle(args)}};
  const scheduler=createScheduledCycle(f.memory,{service:wrapped,settings:f.settings,select:async c=>choose(c)});
  await assert.rejects(scheduler.tick({now:day(9),manualScanId}),/fixture interruption/);
  bytes=service.manualScanned(manualScanId);assert.ok(bytes>0);
 }finally{service.close()}
 let calls=0;
 service=await openService(f.memory,{async run(){calls++;return {session:'fixture',report:'verified'}}});
 try{
  const scheduler=createScheduledCycle(f.memory,{service,settings:f.settings,select:async c=>choose(c)});
  assert.equal((await scheduler.tick({now:day(9),manualScanId})).completed,1);
  assert.equal(service.manualScanned(manualScanId),bytes);
  assert.equal(service.automaticScanned('2026-12-09'),0);
 }finally{service.close()}
 assert.equal(calls,1);
});

import {submitScan} from '../../carry-memory-cli/src/inbox.mjs';
test('manual scan submitted through existing inbox is handled before the automatic time',async t=>{
 const f=await fixture(t);const id=await submitScan(f.memory);let calls=0;
 const service=await openService(f.memory,{async run(){calls++;return {session:'fixture',report:'verified'}}});
 try{
  const scheduler=createScheduledCycle(f.memory,{service,settings:f.settings,select:async c=>choose(c)});
  await scheduler.tick({now:day(9,22)});
  const receipt=JSON.parse(await readFile(join(f.memory,'receipts',id+'.json'),'utf8'));
  assert.equal(receipt.state,'completed');assert.equal(receipt.completed,1);assert.ok(receipt.bytes>0);
  assert.equal(service.automaticScanned('2026-12-09'),0);
  await assert.rejects(readFile(join(f.memory,'submissions',id+'.json')),/ENOENT/);
  await scheduler.tick({now:day(9,22)});assert.equal(calls,1);
 }finally{service.close()}
});
test('arranged manual scan survives crash and excludes later arrivals from that request',async t=>{
 const f=await fixture(t),id=await submitScan(f.memory);
 let service=await openService(f.memory,{async run(){assert.fail('must not run')}});
 try{
  const wrapped={...service,async cycle(args){if(args.select)throw Error('fixture crash');return service.cycle(args)}};
  await assert.rejects(createScheduledCycle(f.memory,{service:wrapped,settings:f.settings,select:async c=>choose(c)}).tick({now:day(9,22)}),/fixture crash/);
  const receipt=JSON.parse(await readFile(join(f.memory,'receipts',id+'.json'),'utf8'));
  assert.equal(receipt.state,'running');assert.equal(receipt.arranged,true);
 }finally{service.close()}
 const originalBytes=Buffer.byteLength(f.row('u1','first requirement'));
 await appendFile(f.file,f.row('u2','later append'));await utimes(f.file,day(9,22),day(9,22));
 const seen=[];
 service=await openService(f.memory,{async run({materialsPath}){seen.push(...JSON.parse(await readFile(materialsPath,'utf8')).records.map(r=>r.id));return {session:'fixture',report:'verified'}}});
 try{
  await createScheduledCycle(f.memory,{service,settings:f.settings,select:async c=>choose(c)}).tick({now:day(9,22)});
  const receipt=JSON.parse(await readFile(join(f.memory,'receipts',id+'.json'),'utf8'));
  assert.equal(receipt.state,'completed');assert.equal(receipt.bytes,originalBytes);assert.deepEqual(seen,['u1']);
 }finally{service.close()}
});
test('manual scan missing configured roots is rejected with a durable receipt',async t=>{
 const f=await fixture(t),id=await submitScan(f.memory);
 const service=await openService(f.memory,{async run(){assert.fail('must not run')}});
 try{
  await createScheduledCycle(f.memory,{service,settings:null,select:async c=>choose(c)}).tick({now:day(9,22)});
  assert.equal(JSON.parse(await readFile(join(f.memory,'receipts',id+'.json'),'utf8')).state,'rejected');
 }finally{service.close()}
});

test('manual screening failure reports unresolved ranges instead of successful maintenance',async t=>{
 const f=await fixture(t),id=await submitScan(f.memory);
 const service=await openService(f.memory,{async run(){assert.fail('must not run')}});
 try{
  await createScheduledCycle(f.memory,{service,settings:f.settings,select:async()=>{throw Error('fixture selector failure')}}).tick({now:day(9,22)});
  const receipt=JSON.parse(await readFile(join(f.memory,'receipts',id+'.json'),'utf8'));
  assert.equal(receipt.state,'failed');assert.equal(receipt.pending,1);assert.equal(receipt.completed,0);
  assert.equal(service.automaticScanned('2026-12-09'),0);
 }finally{service.close()}
});

import {publishSubmission} from '../../carry-memory-cli/src/inbox.mjs';
import {resolveMemoryScope} from '../../carry-memory-cli/src/scope.mjs';
test('explicit and note submissions are maintained first, independent of the scan cursor and capacity',async t=>{
 const f=await fixture(t),scope=await resolveMemoryScope(f.workspace,{brainRoot:f.memory}),seen=[];
 for(const kind of ['explicit','note'])await publishSubmission(f.memory,{
   id:randomUUID(),kind,timestamp:kind==='explicit'?'2026-12-09T01:00:00Z':'2026-12-09T02:00:00Z',
   cwd:scope.project.workspace,workspace:scope.project.workspace,workspaceId:scope.project.id,host:'fixture',text:'fixture '+kind
 });
 const id=await submitScan(f.memory);
 const service=await openService(f.memory,{async run({record}){
  if(record.kind==='explicit'||record.kind==='note')assert.equal(service.automaticStates().size,0);
  seen.push(record.kind);return {session:'fixture',report:'verified'};
 }});
 try{
  await createScheduledCycle(f.memory,{service,settings:f.settings,select:async c=>choose(c)}).tick({now:day(9,22)});
  assert.deepEqual(seen,['explicit','note','automatic']);
  assert.equal(service.manualScanned(id),Buffer.byteLength(f.row('u1','first requirement')));
  assert.equal(service.automaticScanned('2026-12-09'),0);
 }finally{service.close()}
});
