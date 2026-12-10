import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,appendFile,readFile,utimes,rm,rename} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {openService} from '../src/service.mjs';
import {createScheduledCycle,automaticSettings} from '../src/scheduled-cycle.mjs';
import {createRolloutSource} from '../src/sources/rollout-source.mjs';
import {createHistoryReader} from '../src/historical-evidence.mjs';
import {readableMaterial,materialHeading} from '../src/material-text.mjs';

const id='11111111-1111-4111-8111-111111111111',day=n=>new Date(2026,11,n,23);
const raw=rows=>rows.map(r=>JSON.stringify(r)+'\n').join('');
const choose=async c=>({selected_conversations:c.map(x=>({conversation_id:x.id,reason:'fixture'})),skipped_conversations:[]});
const skip=async c=>({selected_conversations:[],skipped_conversations:c.map(x=>({conversation_id:x.id,reason:'fixture skip'}))});
async function fixture(t,host='claude-code',version=4){
 const root=await mkdtemp(join(tmpdir(),'carry-material-'));
 t.after(()=>rm(root,{recursive:true,force:true,maxRetries:4,retryDelay:100}));
 const workspace=join(root,'workspace'),other=join(root,'other'),history=join(root,'history'),memory=join(root,'memory');
 await mkdir(workspace);await mkdir(other);
 const file=join(history,host==='claude-code'?'project/'+id+'.jsonl':host==='codex'?'sessions/rollout-x-'+id+'.jsonl':'project/'+id+'/session.v'+version+'.jsonl');
 await mkdir(dirname(file),{recursive:true});
 const spec={host,instanceId:host,root:history},settings=automaticSettings({sources:[spec]});
 const source=JSON.stringify([host,host,id,null]);
 const claude=(uuid,text,extra={})=>({type:'user',uuid,sessionId:id,cwd:workspace,message:{role:'user',content:text},...extra});
 const write=async(rows,n)=>{await writeFile(file,raw(rows));await utimes(file,day(n),day(n));};
 const append=async(rows,n)=>{await appendFile(file,raw(rows));await utimes(file,day(n),day(n));};
 const scheduler=(service,select=choose,log=()=>{})=>createScheduledCycle(memory,{service,settings,select,log});
 return {root,workspace,other,history,memory,file,spec,settings,source,claude,write,append,scheduler};
}
function decode(text){
 if(!text.startsWith(materialHeading+'\n'))return text;
 const lines=[];
 for(const row of text.split('\n').slice(1)){
  if(row[0]==='=')lines.push(row.slice(1));
  else{assert.equal(row[0],'+');lines[lines.length-1]+=row.slice(1);}
 }
 return lines.join('\n');
}
test('long material lines are reversible and within the native read line bound',()=>{
 const original='\n='+('a'.repeat(998))+'🙂'+'b'.repeat(5000)+'\n+literal marker\n\n';
 const wrapped=readableMaterial(original);
 assert.ok(wrapped.startsWith(materialHeading));
 assert.ok(wrapped.split('\n').every(x=>x.length<=1001));
 assert.ok(wrapped.split('\n').every(x=>!/[\uD800-\uDBFF]$/u.test(x)));
 assert.equal(decode(wrapped),original);
 assert.equal(readableMaterial('short\nfile'),'short\nfile');
 assert.equal(decode(readableMaterial(materialHeading)),materialHeading);
});
test('growing rewrite invalidates replay and forces reconciliation from the original start',async t=>{
 const f=await fixture(t);await f.write([f.claude('a','old requirement')],8);
 let runs=0;
 const service=await openService(f.memory,{async run({record,history}){
  if(runs++===1){assert.equal(record.rescan,true);assert.equal(record.reconcile,true);assert.equal(history.length,0);
   assert.deepEqual(record.records.map(r=>r.record.message.content),['corrected requirement with longer text']);}
  return {session:'fixture',report:'verified'};
 }});
 try{
  await f.scheduler(service).tick({now:day(8)});
  const position=service.automaticStates().get(f.source).position;
  await f.write([f.claude('a','corrected requirement with longer text')],9);
  const oldRead=createHistoryReader([{sessionId:f.source,position}],[f.spec],f.workspace);
  await assert.rejects(oldRead({sessionId:f.source}),/prefix changed/);
  const r=await f.scheduler(service,skip).tick({now:day(9)});
  assert.equal(r.completed,2);assert.equal(runs,2);
 }finally{service.close()}
});
test('rewritten frozen input is superseded without publishing or advancing its old range',async t=>{
 const f=await fixture(t);await f.write([f.claude('a','old failed source')],8);
 let service=await openService(f.memory,{async run(){throw Error('fixture model failure')}});
 let oldScanned;
 try{
  assert.equal((await f.scheduler(service).tick({now:day(8)})).failed,1);
  const state=service.automaticStates().get(f.source);
  assert.equal(state.settled,false);assert.ok(state.frozenPosition.tail);
  oldScanned=service.automaticScanned('2026-12-08');
 }finally{service.close()}
 await f.write([f.claude('a','corrected source with longer text')],9);
 let runs=0;
 service=await openService(f.memory,{async run({record}){
  runs++;assert.deepEqual(record.records.map(r=>r.record.message.content),['corrected source with longer text']);
  return {session:'fixture',report:'verified'};
 }});
 try{
  const r=await f.scheduler(service).tick({now:day(9)});
  assert.equal(r.superseded,1);assert.equal(r.completed,1);assert.equal(r.failed,0);
  assert.equal(service.automaticScanned('2026-12-08'),oldScanned);
  assert.equal(service.automaticStates().get(f.source).position.byte,Buffer.byteLength(raw([f.claude('a','corrected source with longer text')])));
 }finally{service.close()}
 assert.equal(runs,1);
});
test('temporarily absent frozen source stays pending and resumes only when the same source is available',async t=>{
 const f=await fixture(t);await f.write([f.claude('a','original')],8);
 let runs=0;
 const service=await openService(f.memory,{async run(){runs++;return {session:'fixture',report:'verified'}}});
 try{
  await f.scheduler(service,async()=>{throw Error('selection fixture')}).tick({now:day(8)});
  const moved=f.file+'.tmp';await rename(f.file,moved);
  assert.equal((await f.scheduler(service).tick({now:day(9)})).pending,1);
  assert.equal(runs,0);
  await rename(moved,f.file);
  assert.equal((await f.scheduler(service).tick({now:day(10)})).completed,1);
  assert.equal(runs,1);
 }finally{service.close()}
});
test('DSH inherited and mixed packed history and receipts cannot become new or cross-scope work',async t=>{
 const f=await fixture(t,'dsh',1);
 const rows=[{type:'session',id,version:1,cwd:f.workspace,parentSession:'parent',seedLength:2},
  {type:'user/message',seq:0,time:1,data:{source:{kind:'user'},content:[{type:'text',text:'copied secret'}]}},
  {type:'text-chunks',seq0:1,time0:2,data:{turn:1,step:1,index:0,dt:[1,1],texts:['copied chunk','own chunk 1','own chunk 2']}},
  {type:'user/message',seq:4,time:5,data:{source:{kind:'user'},content:[{type:'text',text:'own user request'}]}},
  {type:'plugin:carry/memory-batch',seq:5,time:6,ignorable:true,data:{report:'old maintenance receipt'}}];
 await f.write(rows,8);
 let calls=0,reference;
 const service=await openService(f.memory,{async run({record,materialsPath}){
  calls++;const material=JSON.parse(decode(await readFile(materialsPath,'utf8')));
  const text=JSON.stringify(material);
  assert.ok(text.includes('own user request'));assert.ok(text.includes('own chunk 1'));
  assert.ok(!text.includes('copied secret'));assert.ok(!text.includes('copied chunk'));assert.ok(!text.includes('old maintenance receipt'));
  const projected=material.records.find(r=>r.view);
  assert.deepEqual(projected.record.data.texts,['own chunk 1','own chunk 2']);
  assert.deepEqual(projected.seqRange,{from:2,before:4});
  assert.deepEqual(record.records[2].record,rows[2]);reference=projected.ref;
  return {session:'fixture',report:'verified'};
 }});
 try{
  assert.equal((await f.scheduler(service,skip).tick({now:day(8)})).completed,1);
  assert.equal(calls,1);
  const position=service.automaticStates().get(f.source).position;
  const history=createHistoryReader([{sessionId:f.source,position}],[f.spec],f.workspace);
  const result=await history({sessionId:f.source,reference});
  assert.ok(result.text.includes('own chunk 1'));assert.ok(!result.text.includes('copied chunk'));
 }finally{service.close()}
});
test('initial setup page cannot reflect before a subsequent native maintenance marker; exclusion is durable',async t=>{
 const f=await fixture(t,'dsh',1);
 const header={type:'session',version:1,id,cwd:f.workspace,seedLength:1};
 const rows=[header,{type:'user/message',seq:0,data:{source:{kind:'user'},content:[{type:'text',text:'copied user input'}]}},
  {type:'plugin:carry/memory-run',seq:1,ignorable:true,data:{owner:'legacy'}},
  {type:'user/message',seq:2,data:{source:{kind:'carry-step'},content:[{type:'text',text:'maintenance generated'}]}}];
 await f.write(rows,8);
 const reader=await createRolloutSource(f.spec),session=(await reader.discover()).sessions[0];
 let selection=0;
 const service=await openService(f.memory,{async run(){assert.fail('maintenance source must not run')}});
 const authorize=()=>true;
 async function admit(page,from){
  await service.admitScanned({source:f.source,host:'dsh',workspace:f.workspace,from,
   next:{...page.next,seq:0,offset:page.next.byte,sourceRoot:f.history,workspace:f.workspace,complete:page.status==='complete'},
   records:page.records,scanDay:'2026-12-08',complete:page.status==='complete'});
  await service.cycle({authorizeAutomatic:authorize,select:async c=>{selection++;return choose(c)}});
 }
 try{
  const first=await reader.read(session,{maxBytes:Buffer.byteLength(raw(rows.slice(0,2)))});
  assert.equal(first.status,'more');await admit(first,0);
  const p=service.automaticStates().get(f.source).position;assert.equal(p.rolePending,true);
  const second=await reader.read(session,{position:p,maxBytes:4096});await admit(second,p.byte);
  assert.equal(service.automaticStates().get(f.source).position.excludedMaintenance,true);
  await f.append([{type:'assistant/message',seq:3,data:{message:{content:[{type:'text',text:'generated again'}]}}}],9);
  assert.equal((await f.scheduler(service).tick({now:day(9)})).completed,2);
  assert.equal(selection,0);assert.equal(service.automaticScanned('2026-12-09'),0);
 }finally{service.close()}
});
test('Codex incomplete turn waits for cwd evidence and a mismatched turn cannot enter the old project',async t=>{
 const f=await fixture(t,'codex');
 const header={type:'session_meta',payload:{id,cwd:f.workspace}};
 const turn={type:'event_msg',payload:{type:'turn_started',turn_id:'t1'}};
 const user={type:'event_msg',payload:{type:'user_message',message:'new project decision'}};
 await f.write([header,turn,user],8);
 let calls=0;const logs=[];
 const service=await openService(f.memory,{async run(){calls++;return {session:'fixture',report:'verified'}}});
 try{
  await f.scheduler(service,choose,s=>logs.push(s)).tick({now:day(8)});
  assert.equal(calls,0);
  assert.equal(service.automaticStates().get(f.source).position.byte,Buffer.byteLength(raw([header])));
  await f.append([{type:'turn_context',payload:{turn_id:'t1',cwd:f.other}}],9);
  await f.scheduler(service,choose,s=>logs.push(s)).tick({now:day(9)});
  assert.equal(calls,0);assert.ok(logs.some(s=>s.includes('crosses workspaces')));
  assert.equal(service.automaticStates().get(f.source).position.byte,Buffer.byteLength(raw([header])));
 }finally{service.close()}
});
test('complete compacted conversation cannot be settled by an unqualified skip',async t=>{
 const f=await fixture(t);await f.write([f.claude('a','earlier user correction'),f.claude('s','summary',{isCompactSummary:true})],8);
 let runs=0;
 const service=await openService(f.memory,{async run({record}){runs++;assert.equal(record.records[1].origin,'compaction');return {session:'fixture',report:'verified'}}});
 try{assert.equal((await f.scheduler(service,skip).tick({now:day(8)})).completed,1);assert.equal(runs,1)}
 finally{service.close()}
});

test('DSH v4 nested fork uses last native inherited marker and replays only own records',async t=>{
 const f=await fixture(t,'dsh');
 const u=(seq,text)=>({type:'user/message',seq,time:seq+1,data:{source:{kind:'user'},content:[{type:'text',text}]}});
 const marker=seq=>({type:'session/end-seed',seq,time:seq+1,data:{inherited:true}});
 const header={type:'session',id,version:4,isSeeded:true,cwd:f.workspace,parentSession:'parent'};
 const rows=[header,u(0,'old inherited'),marker(1),u(2,'nested inherited'),marker(3),u(4,'own decision')];
 await f.write(rows,8);
 const reader=await createRolloutSource(f.spec),session=(await reader.discover()).sessions[0];
 const partial=await reader.read(session,{maxBytes:Buffer.byteLength(raw(rows.slice(0,4)))});
 assert.equal(partial.status,'seed-boundary-unresolved');assert.deepEqual(partial.records,[]);assert.equal(partial.next,null);
 let reference;
 const service=await openService(f.memory,{async run({record,materialsPath}){
   const material=JSON.parse(decode(await readFile(materialsPath,'utf8')));
   assert.ok(JSON.stringify(material).includes('own decision'));assert.ok(!JSON.stringify(material).includes('nested inherited'));
   assert.ok(!JSON.stringify(material).includes('old inherited'));reference=record.records.at(-1).ref;
   return {session:'fixture',report:'verified'};
 }});
 try{
   assert.equal((await f.scheduler(service,skip).tick({now:day(8)})).completed,1);
   const position=service.automaticStates().get(f.source).position;
   assert.equal(position.header.seedLength,3);
   const history=createHistoryReader([{sessionId:f.source,position}],[f.spec],f.workspace);
   assert.match((await history({sessionId:f.source,reference})).text,/own decision/);
   await f.append([u(5,'later own decision')],9);
   const next=(await reader.discover()).sessions[0];
   assert.equal((await reader.read(next,{position,maxBytes:4096})).records[0].origin,'user-candidate');
 }finally{service.close()}
});

test('daily DSH generation replacement reconciles the original source instead of creating a second cursor',async t=>{
 const f=await fixture(t,'dsh',1);
 const user=(seq,text)=>({type:'user/message',seq,time:seq+1,data:{source:{kind:'user'},content:[{type:'text',text}]}});
 await f.write([{type:'session',version:1,id,cwd:f.workspace,seedLength:0},user(0,'original source')],8);
 const calls=[];
 const service=await openService(f.memory,{async run({record}){calls.push(record);return {session:'fixture',report:'verified'}}});
 try{
  await f.scheduler(service).tick({now:day(8)});
  const old=service.automaticStates().get(f.source).position;
  const newer=join(dirname(f.file),'session.v4.jsonl.zstd');
  const {zstdCompressSync}=await import('node:zlib');
  await writeFile(newer,zstdCompressSync(Buffer.from(raw([{type:'session',version:4,isSeeded:false,id,cwd:f.workspace},user(0,'rewritten source'),user(1,'added source')]))));
  await utimes(newer,day(9),day(9));
  await f.scheduler(service).tick({now:day(9)});
  const position=service.automaticStates().get(f.source).position;
  assert.equal(service.automaticStates().size,1);assert.notEqual(position.locator,old.locator);
  assert.equal(calls.length,2);assert.equal(calls[1].reconcile,true);
 }finally{service.close()}
});
