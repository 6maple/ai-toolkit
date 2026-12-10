import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,writeFile,rm,readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {openService} from '../src/service.mjs';

const day='2026-12-09';
async function fixture(t){
 const root=await mkdtemp(join(tmpdir(),'carry-multiple-'));
 t.after(()=>rm(root,{recursive:true,force:true,maxRetries:4,retryDelay:100}));
 const memory=join(root,'memory'), project=join(root,'project'), other=join(root,'other');
 await mkdir(project);await mkdir(other);
 const batch=(source,time,workspace=project)=>({source,host:'claude-code',workspace,from:0,
  next:{seq:0,offset:100,size:100,mtimeMs:1},complete:true,scanDay:day,
  records:[{origin:'user-candidate',time,record:{text:source},ref:{sessionId:source,range:{start:0,end:100}}}]});
 const batches=[batch('latest','2026-12-09T10:00:00Z'),batch('initial','2026-12-07T10:00:00Z')];
 function inspect(){
  const db=new DatabaseSync(join(memory,'maintenance.sqlite'),{readOnly:true});
  try{return {requests:db.prepare('SELECT * FROM requests').all(),progress:db.prepare('SELECT * FROM progress').all()}}
  finally{db.close()}
 }
 return {memory,project,other,batches,batch,inspect};
}
const select=async c=>({selected_conversations:c.map(x=>({conversation_id:x.id,reason:'fixture'})),skipped_conversations:[]});
test('same-project selected sources reach one maintenance in original chronological order',async t=>{
 const f=await fixture(t);let calls=0;
 const service=await openService(f.memory,{async run({materialsPath,scope}){
  calls++;
  const m=JSON.parse(await readFile(materialsPath,'utf8'));
  assert.equal(m.kind,'multi_transcript_reflection_payload');
  assert.deepEqual(m.transcripts.map(x=>x.source),['initial','latest']);
  for(const entry of m.transcripts){
   const p=JSON.parse(await readFile(entry.payload_path,'utf8'));
   assert.deepEqual(p.records,f.batches.find(x=>x.source===p.source).records);
  }
  await writeFile(join(scope.project.directory,'MEMORY.md'),'fixture combined');
  return {session:'fixture-combined',report:'verified'};
 }});
 try{
  assert.equal((await service.cycle({scanned:f.batches,select})).completed,2);
  assert.equal(service.automaticScanned(day),200);
 }finally{service.close()}
 assert.equal(calls,1);
 const s=f.inspect();assert.equal(s.progress.length,2);assert.ok(s.requests.every(r=>r.batch===null));
});
test('combined maintenance failure leaves every member frozen; retry settles both',async t=>{
 const f=await fixture(t);
 let service=await openService(f.memory,{async run(){throw Error('fixture combined failure')}});
 try{assert.equal((await service.cycle({scanned:f.batches,select})).failed,2)}finally{service.close()}
 let s=f.inspect();assert.equal(s.progress.length,0);assert.ok(s.requests.every(r=>r.batch));
 let runs=0;
 service=await openService(f.memory,{async run({materialsPath}){
  runs++;assert.equal(JSON.parse(await readFile(materialsPath,'utf8')).transcripts.length,2);
  return {session:'fixture',report:'verified'};
 }});
 try{assert.equal((await service.cycle({retryAutomatic:true,select})).completed,2);assert.equal(service.automaticScanned(day),200)}finally{service.close()}
 assert.equal(runs,1);s=f.inspect();assert.equal(s.progress.length,2);assert.ok(s.requests.every(r=>r.batch===null));
});
test('interrupted combined publication recovers all members without rerunning AI',async t=>{
 const f=await fixture(t);
 let service=await openService(f.memory,{async run({scope}){
  await writeFile(join(scope.project.directory,'MEMORY.md'),'fixture core');
  await writeFile(join(scope.project.directory,'topics','topic.md'),'fixture topic');
  return {session:'fixture',report:'verified'};
 },async afterFile(){throw Error('fixture interrupted')}});
 try{await assert.rejects(service.cycle({scanned:f.batches,select}),/fixture interrupted/)}finally{service.close()}
 let s=f.inspect();assert.equal(s.progress.length,0);assert.ok(s.requests.every(r=>r.batch));
 service=await openService(f.memory,{async run(){throw Error('must not rerun')}});
 try{assert.equal((await service.cycle()).completed,2)}finally{service.close()}
 s=f.inspect();assert.equal(s.progress.length,2);assert.ok(s.requests.every(r=>r.batch===null));
 assert.deepEqual(await readdir(join(f.memory,'publications')),[]);
});
test('selected sources from different projects stay in different maintenance runs',async t=>{
 const f=await fixture(t), scopes=[];
 const service=await openService(f.memory,{async run({record,scope,materialsPath}){
  const m=JSON.parse(await readFile(materialsPath,'utf8'));
  scopes.push(scope.project.workspace);assert.equal(m.records.length,1);
  return {session:'fixture',report:'verified'};
 }});
 try{assert.equal((await service.cycle({scanned:[f.batches[0],f.batch('other','2026-12-08',f.other)],select})).completed,2)}
 finally{service.close()}
 assert.equal(new Set(scopes).size,2);
});