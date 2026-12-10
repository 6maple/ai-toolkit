import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,appendFile,utimes,rename,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {openService} from '../src/service.mjs';
import {automaticSettings,createScheduledCycle} from '../src/scheduled-cycle.mjs';
import {createHistoryReader} from '../src/historical-evidence.mjs';
import {createRolloutSource} from '../src/sources/rollout-source.mjs';

const now=n=>new Date(2026,11,n,23);
const id='11111111-1111-4111-8111-111111111111';
const json=o=>JSON.stringify(o)+'\n';
const select=async c=>({selected_conversations:c.map(x=>({conversation_id:x.id,reason:'fixture'})),skipped_conversations:[]});
const historyOf=s=>[...s.automaticStates()].filter(([,v])=>v.settled).map(([sessionId,v])=>({sessionId,position:v.position}));
async function fixture(t,host='claude-code'){
 const root=await mkdtemp(join(tmpdir(),'carry-audit-repair-'));
 t.after(()=>rm(root,{recursive:true,force:true,maxRetries:4,retryDelay:100}));
 const memory=join(root,'memory'),workspace=join(root,'project'),other=join(root,'other'),history=join(root,'history');
 await mkdir(workspace);await mkdir(other);
 const file=host==='codex'?join(history,'sessions','rollout-x-'+id+'.jsonl'):join(history,'project',id+'.jsonl');
 await mkdir(dirname(file),{recursive:true});
 const row=(uuid,text,cwd=workspace)=>json({type:'user',uuid,sessionId:id,cwd,message:{role:'user',content:text}});
 const header=json({type:'session_meta',payload:{id,cwd:workspace}});
 const initial=host==='codex'?header+json({type:'event_msg',payload:{type:'user_message',message:'initial'}}):row('u1','initial');
 await writeFile(file,initial);await utimes(file,now(8),now(8));
 return {root,memory,workspace,other,history,file,row,header,initial,settings:automaticSettings({sources:[{host,root:history}]})};
}
test('same-size rewrite is re-read, treated as reconciliation and settled only after maintenance',async t=>{
 const f=await fixture(t),logs=[];let runs=0;
 const service=await openService(f.memory,{async run({record,history,materialsPath}){
  const m=JSON.parse(await readFile(materialsPath,'utf8'));
  if(runs++===1){assert.equal(record.rescan,true);assert.equal(m.records[0].record.message.content,'altered');
    assert.match(m.sourceType,/rewritten/);assert.equal(history.length,0);}
  return {session:'fixture',report:'verified'};
 },log:s=>logs.push(s)});
 try{
  const s=createScheduledCycle(f.memory,{service,settings:f.settings,select,log:x=>logs.push(x)});
  assert.equal((await s.tick({now:now(8)})).completed,1);
  await writeFile(f.file,f.row('u1','altered'));await utimes(f.file,now(9),now(9));
  const skip=async c=>({selected_conversations:[],skipped_conversations:c.map(x=>({conversation_id:x.id,reason:'fixture skip'}))});
  const next=createScheduledCycle(f.memory,{service,settings:f.settings,select:skip});
  assert.equal((await next.tick({now:now(9)})).completed,2);
  await next.tick({now:now(10)});
  assert.equal(runs,2);assert.ok(!logs.some(x=>x.includes('rescan before resuming')));
 }finally{service.close()}
});
test('truncation keeps old position on failure and replaces it after successful retry',async t=>{
 const f=await fixture(t);let runs=0;
 const service=await openService(f.memory,{async run({record}){
  if(runs++===1){assert.equal(record.rescan,true);throw Error('fixture failure')}
  return {session:'fixture',report:'verified'};
 }});
 try{
  const s=createScheduledCycle(f.memory,{service,settings:f.settings,select});
  await s.tick({now:now(8)});const prior=historyOf(service)[0].position;
  const shorter=f.row('u1','a');await writeFile(f.file,shorter);await utimes(f.file,now(9),now(9));
  assert.equal((await s.tick({now:now(9)})).failed,1);
  assert.equal(historyOf(service)[0].position.byte,prior.byte);
  assert.equal((await s.tick({now:now(10)})).completed,2);
  assert.equal(historyOf(service)[0].position.byte,Buffer.byteLength(shorter));assert.equal(runs,3);
 }finally{service.close()}
});
test('Codex move retains old evidence and next append resumes, without reprocessing the old range',async t=>{
 const f=await fixture(t,'codex');let runs=0,reference;
 const service=await openService(f.memory,{async run({record,history,materialsPath}){
  const m=JSON.parse(await readFile(materialsPath,'utf8'));
  if(runs++===0)reference=m.records.at(-1).ref;
  else{
   assert.equal(m.records.length,1);assert.equal(m.records[0].record.payload.message,'new');
   const evidence=await createHistoryReader(history,f.settings.sources,f.workspace)({sessionId:record.source,reference});
   assert.ok(evidence.text.includes('initial'));
  }
  return {session:'fixture',report:'verified'};
 }});
 try{
  const s=createScheduledCycle(f.memory,{service,settings:f.settings,select});
  await s.tick({now:now(8)});
  const dest=join(f.history,'archived_sessions','rollout-x-'+id+'.jsonl');
  await mkdir(dirname(dest));await rename(f.file,dest);
  assert.equal((await s.tick({now:now(9)})).completed,1);
  const entries=historyOf(service),read=createHistoryReader(entries,f.settings.sources,f.workspace);
  assert.ok((await read({sessionId:entries[0].sessionId,reference})).text.includes('initial'));
  await appendFile(dest,json({type:'event_msg',payload:{type:'user_message',message:'new'}}));await utimes(dest,now(10),now(10));
  assert.equal((await s.tick({now:now(10)})).completed,2);
  assert.match(historyOf(service)[0].position.locator,/archived_sessions/);assert.equal(runs,2);
 }finally{service.close()}
});
test('Codex reverted rollout suffix preserves native thread identity and changed generation is reconciled',async t=>{
 const f=await fixture(t,'codex');let runs=0;
 const service=await openService(f.memory,{async run({record}){
  if(runs++===1){assert.equal(record.rescan,true);assert.equal(record.records.at(-1).record.payload.message,'reverted');}
  return {session:'fixture',report:'verified'};
 }});
 try{
  const s=createScheduledCycle(f.memory,{service,settings:f.settings,select});await s.tick({now:now(8)});
  const dest=join(dirname(f.file),'rollout-x-'+id+'_22222222-2222-4222-8222-222222222222.jsonl');
  await rename(f.file,dest);await writeFile(dest,f.header+json({type:'event_msg',payload:{type:'user_message',message:'reverted'}}));
  await utimes(dest,now(9),now(9));
  const reader=await createRolloutSource(f.settings.sources[0]);
  assert.equal((await reader.discover()).sessions[0].idHint,id);
  assert.equal((await s.tick({now:now(9)})).completed,2);assert.equal(runs,2);
 }finally{service.close()}
});
test('changed Claude workspace is attributed to new project and replay cannot cross its previous boundary',async t=>{
 const f=await fixture(t);let runs=0,oldRef;
 const service=await openService(f.memory,{async run({record,history,materialsPath}){
  const m=JSON.parse(await readFile(materialsPath,'utf8'));
  if(runs===0){assert.equal(record.workspace,f.workspace);oldRef=m.records[0].ref;}
  if(runs===1){assert.equal(record.workspace,f.other);assert.equal(m.records[0].cwd,f.other);assert.equal(history.length,0);}
  if(runs===2){
   assert.equal(record.workspace,f.other);assert.equal(history.length,1);
   const read=createHistoryReader(history,f.settings.sources,f.other);
   const replay=await read({sessionId:record.source});
   assert.ok(replay.text.includes('other project'));assert.ok(!replay.text.includes('initial'));
   await assert.rejects(read({sessionId:record.source,reference:oldRef}),/outside the settled/);
  }
  runs++;return {session:'fixture',report:'verified'};
 }});
 try{
  const s=createScheduledCycle(f.memory,{service,settings:f.settings,select});
  await s.tick({now:now(8)});
  await appendFile(f.file,f.row('u2','other project',f.other));await utimes(f.file,now(9),now(9));
  assert.equal((await s.tick({now:now(9)})).completed,2);
  await appendFile(f.file,f.row('u3','follow-up',f.other));await utimes(f.file,now(10),now(10));
  assert.equal((await s.tick({now:now(10)})).completed,3);assert.equal(runs,3);
 }finally{service.close()}
});
test('explicit mixed workspace range splits at the original record boundary and resumes',async t=>{
 const f=await fixture(t);let runs=0;
 await appendFile(f.file,f.row('u2','other project',f.other));await utimes(f.file,now(8),now(8));
 const service=await openService(f.memory,{async run({record}){
   assert.equal(record.workspace,runs===0?f.workspace:f.other);
   assert.equal(record.records.length,1);assert.equal(record.records[0].id,runs===0?'u1':'u2');
   runs++;return {session:'fixture',report:'verified'};
 }});
 try{
  const s=createScheduledCycle(f.memory,{service,settings:f.settings,select});
  assert.equal((await s.tick({now:now(8)})).completed,1);
  assert.equal(historyOf(service)[0].position.byte,Buffer.byteLength(f.initial));
  assert.equal(historyOf(service)[0].position.complete,false);
  assert.equal((await s.tick({now:now(9)})).completed,2);
  assert.equal(historyOf(service)[0].position.complete,true);assert.equal(runs,2);
 }finally{service.close()}
});
test('ambiguous mixed workspace range is reported and not falsely settled or sent to selector',async t=>{
 const f=await fixture(t);const logs=[];let selections=0;
 const unscoped=json({type:'user',uuid:'ambiguous',sessionId:id,message:{role:'user',content:'context'}});
 await appendFile(f.file,unscoped+f.row('u2','other project',f.other));await utimes(f.file,now(8),now(8));
 const service=await openService(f.memory,{async run(){throw Error('must not run')}});
 try{
  const s=createScheduledCycle(f.memory,{service,settings:f.settings,select:async c=>{selections++;return select(c)},log:x=>logs.push(x)});
  assert.equal((await s.tick({now:now(8)})).completed,0);
  assert.equal(selections,0);assert.equal(service.automaticStates().size,0);
  assert.ok(logs.some(x=>x.includes('crosses workspaces')));
 }finally{service.close()}
});
test('revoked or rebound source root keeps frozen input out of selection and maintenance, then resumes when reauthorized',async t=>{
 const f=await fixture(t);let runs=0,selections=0;
 const service=await openService(f.memory,{async run(){runs++;return {session:'fixture',report:'verified'}}});
 try{
  const a=createScheduledCycle(f.memory,{service,settings:f.settings,select:async()=>{throw Error('fixture failure')}});
  assert.equal((await a.tick({now:now(8)})).pending,1);
  const empty=join(f.root,'empty');await mkdir(empty);
  const choose=async c=>{selections++;return select(c)};
  const settings=automaticSettings({sources:[{host:'claude-code',instanceId:'different',root:empty}]});
  const b=createScheduledCycle(f.memory,{service,settings,select:choose});
  assert.equal((await b.tick({now:now(9)})).pending,1);
  const rebound=automaticSettings({sources:[{host:'claude-code',root:empty}]});
  const c=createScheduledCycle(f.memory,{service,settings:rebound,select:choose});
  assert.equal((await c.tick({now:now(10)})).pending,1);
  const disabled=createScheduledCycle(f.memory,{service,settings:null,select:choose});
  assert.equal((await disabled.tick({now:now(11)})).pending,1);
  assert.equal(selections,0);assert.equal(runs,0);
  const restored=createScheduledCycle(f.memory,{service,settings:f.settings,select:choose});
  assert.equal((await restored.tick({now:now(12)})).completed,1);
  assert.equal(selections,1);assert.equal(runs,1);
 }finally{service.close()}
});
test('revocation after durable partial publication finishes that prepared plan without a new model call',async t=>{
 const f=await fixture(t);let runs=0;
 let service=await openService(f.memory,{async run({scope}){
  runs++;await writeFile(join(scope.project.directory,'MEMORY.md'),'core');
  await writeFile(join(scope.project.directory,'topics','topic.md'),'topic');
  return {session:'fixture',report:'verified'};
 },async afterFile(){throw Error('fixture interruption')}});
 try{
  const s=createScheduledCycle(f.memory,{service,settings:f.settings,select});
  await assert.rejects(s.tick({now:now(8)}),/fixture interruption/);
 }finally{service.close()}
 service=await openService(f.memory,{async run(){throw Error('must not run again')}});
 try{
  const s=createScheduledCycle(f.memory,{service,settings:null,select:async()=>{throw Error('must not select')}});
  assert.equal((await s.tick({now:now(9)})).completed,1);
  assert.equal(runs,1);
 }finally{service.close()}
});
