import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {openService} from '../src/service.mjs';
import {screeningDecisions} from '../src/screening.mjs';
const day='2026-12-09', MiB=1024*1024;
async function fixture(t) {
 const root=await mkdtemp(join(tmpdir(),'carry-screen-'));
 t.after(()=>rm(root,{recursive:true,force:true,maxRetries:4,retryDelay:100}));
 const workspace=join(root,'workspace'), memory=join(root,'memory');
 await mkdir(workspace);
 function batch(source,bytes=100,complete=true){
   return {source,host:'claude-code',workspace,from:0,next:{seq:0,offset:bytes,size:bytes,mtimeMs:1},
     records:[{origin:'user-candidate',record:{text:source}}],scanDay:day,complete};
 }
 function inspect(){
  const db=new DatabaseSync(join(memory,'maintenance.sqlite'),{readOnly:true});
  try{return {requests:db.prepare('SELECT * FROM requests').all(),progress:db.prepare('SELECT * FROM progress').all()}}
  finally{db.close()}
 }
 return {memory,batch,inspect};
}
const entry=id=>({conversation_id:id,reason:'fixture decision'});
const empty={selected_conversations:[],skipped_conversations:[]};
test('selection rejects unknown or conflicting IDs and does not treat omission as skip',()=>{
 const candidates=[{id:'a',complete:true},{id:'b',complete:false}];
 assert.equal(screeningDecisions(candidates,empty).size,0);
 assert.throws(()=>screeningDecisions(candidates,{...empty,skipped_conversations:[entry('unknown')]}),/Invalid/);
 assert.throws(()=>screeningDecisions(candidates,{selected_conversations:[entry('a')],skipped_conversations:[entry('a')]}),/duplicate/);
 assert.throws(()=>screeningDecisions(candidates,JSON.stringify(empty)),/Invalid screening response/);
 assert.equal(screeningDecisions(candidates,{...empty,skipped_conversations:[entry('b')]}).get('b').action,'select');
});
test('explicit skip settles without maintenance, omission stays pending, partial skip selects',async t=>{
 const f=await fixture(t),seen=[];
 const service=await openService(f.memory,{async run({record}){seen.push(record.source);return {session:'fixture',report:'verified'}}});
 try{
  const r=await service.cycle({scanned:[f.batch('skip'),f.batch('omitted'),f.batch('partial',100,false)],
   select:async c=>({...empty,skipped_conversations:c.filter(x=>x.source!=='omitted').map(x=>entry(x.id))})});
  assert.equal(r.completed,2);assert.equal(r.pending,1);
  assert.deepEqual(seen,['partial']);
  assert.equal(service.automaticScanned(day),300);
 }finally{service.close()}
 const state=f.inspect();assert.equal(state.progress.length,2);
 assert.equal(state.requests.filter(r=>r.batch===null).length,2);
 assert.ok(state.requests.find(r=>r.state==='pending').batch);
});
test('screen failure leaves frozen material and daily capacity; reopen without reading again',async t=>{
 const f=await fixture(t);let runs=0;
 let service=await openService(f.memory,{async run(){throw Error('must not run')}});
 try{
  const r=await service.cycle({scanned:[f.batch('a',24*MiB)],select:async()=>{throw Error('fixture screening failure')}});
  assert.equal(r.pending,1);assert.equal(service.automaticScanned(day),24*MiB);
 }finally{service.close()}
 assert.equal(f.inspect().progress.length,0);
 service=await openService(f.memory,{async run(){runs++;return {session:'fixture',report:'verified'}}});
 try{
  assert.equal(service.automaticScanned(day),24*MiB);
  await assert.rejects(service.cycle({scanned:[f.batch('b',8*MiB)]}),/capacity exceeded/);
  const r=await service.cycle({select:async c=>({...empty,selected_conversations:c.map(x=>entry(x.id))})});
  assert.equal(r.completed,1);assert.equal(service.automaticScanned(day),24*MiB);
 }finally{service.close()}
 assert.equal(runs,1);assert.equal(f.inspect().requests[0].batch,null);
});
test('failed maintenance resumes frozen scanned batch without new allocation',async t=>{
 const f=await fixture(t);
 const choose=async c=>({...empty,selected_conversations:c.map(x=>entry(x.id))});
 let service=await openService(f.memory,{async run(){throw Error('fixture maintenance failure')}});
 try{
  assert.equal((await service.cycle({scanned:[f.batch('a',24*MiB)],select:choose})).failed,1);
  assert.equal(service.automaticScanned(day),24*MiB);
 }finally{service.close()}
 assert.equal(f.inspect().progress.length,0);
 let runs=0;
 service=await openService(f.memory,{async run(){runs++;return {session:'fixture',report:'verified'}}});
 try{
  assert.equal((await service.cycle({select:choose})).failed,1);
  assert.equal((await service.cycle({retryAutomatic:true,select:choose})).completed,1);
  assert.equal(service.automaticScanned(day),24*MiB);
 }finally{service.close()}
 assert.equal(runs,1);assert.equal(f.inspect().requests.length,1);
});

import {randomUUID} from 'node:crypto';
test('full automatic allocation does not reduce either manual request capacity; all ranges still need screening',async t=>{
 const f=await fixture(t),manualScanId=randomUUID(),otherId=randomUUID(),seen=[];
 const manual=(source,bytes,id)=>{const {scanDay,...batch}=f.batch(source,bytes);return {...batch,manualScanId:id}};
 const service=await openService(f.memory,{async run(){assert.fail('all candidates should be screened out')}});
 try{
  await service.admitScanned(f.batch('automatic',30*MiB));
  await service.admitScanned(manual('manual-first',25*MiB,manualScanId));
  await assert.rejects(service.admitScanned(manual('too-much',6*MiB,manualScanId)),/Manual scan capacity exceeded/);
  await service.admitScanned(manual('manual-second',30*MiB,otherId));
  await assert.rejects(service.admitScanned(f.batch('over-automatic',MiB)),/Daily scan capacity exceeded/);
  await assert.rejects(service.admitScanned({...f.batch('ambiguous'),manualScanId}),/conflicting scan range metadata/);
  assert.equal(service.automaticScanned(day),30*MiB);
  assert.equal(service.manualScanned(manualScanId),25*MiB);
  assert.equal(service.manualScanned(otherId),30*MiB);
  const counts=await service.cycle({select:async c=>{seen.push(...c.map(x=>x.source));return {...empty,skipped_conversations:c.map(x=>entry(x.id))}}});
  assert.equal(counts.completed,3);
  assert.deepEqual(seen,['automatic','manual-first','manual-second']);
  assert.equal(service.automaticScanned(day),30*MiB);
 }finally{service.close()}
});
