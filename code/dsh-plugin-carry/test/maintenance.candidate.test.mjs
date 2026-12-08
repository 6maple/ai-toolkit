import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp,mkdir,writeFile,readFile,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { openMemoryQueue,createMemoryWorker } from '../src/memory-queue.mts';
import { runMemoryRounds,unresolvedWriteFailures } from '../src/memory-rounds.mts';
import { resolveMemoryScope,prepareMemoryDirectories } from '../src/memory-store.mts';
import { createGlobalMemoryMaintenance } from '../src/memory-maintenance.mts';

async function temp(t) { const path=await mkdtemp(join(tmpdir(),'carry-maintenance-test-')); t.after(()=>rm(path,{recursive:true,force:true}));return path; }
const batch={text:'原材料',positions:{root:{seq:2,offset:0}},ranges:[{sessionId:'root',fromSeq:0,beforeSeq:2}],remaining:false};
const outcome={session:'memory-agent',report:'完成',positions:batch.positions,remaining:false};
const deferred=()=>Promise.withResolvers();

test('one queue owner across processes; requests and frozen batch survive reopening',async t=>{
  const path=await temp(t);
  let q=openMemoryQueue(path);
  const a=q.enqueue('root'); q.start(a.id);q.freeze(a.id,batch);
  const blocked=spawnSync(process.execPath,['--input-type=module','-e',
    "import { DatabaseSync } from 'node:sqlite';const db=new DatabaseSync(process.argv[1],{timeout:0});try{db.exec('BEGIN EXCLUSIVE');process.exitCode=2}catch(e){if(!/locked/i.test(String(e)))throw e;}",join(path,'maintenance.sqlite')],{encoding:'utf8'});
  assert.equal(blocked.status,0,blocked.stderr);
  assert.throws(()=>openMemoryQueue(path),/locked/i);
  q.close();
  q=openMemoryQueue(path);
  const pending=q.pending()[0];assert.equal(pending.id,a.id);assert.deepEqual(JSON.parse(pending.batch),batch);
  q.start(a.id);q.complete(pending,outcome);assert.deepEqual(q.prior('root').positions,batch.positions);
  assert.equal(q.get(a.id).batch,null);assert.deepEqual(JSON.parse(q.get(a.id).ranges),batch.ranges);
  assert.equal(q.get(a.id).maintenanceSession,'memory-agent');
  q.close();
});

test('explicit requests during active work queue in FIFO; no simultaneous run',async t=>{
  const q=openMemoryQueue(await temp(t));
  const gate=deferred(),started=deferred();let active=0;const order=[];
  q.enqueue('a');
  const worker=createMemoryWorker(q,{available:()=>true,async run(req,prior,freeze){
    assert.equal(++active,1);order.push(req.owner);freeze(batch);
    if(req.owner==='a'){started.resolve();await gate.promise;}
    active--;return outcome;
  }});
  const running=worker.kick();await started.promise;
  const b=q.enqueue('b',{key:'source-b',text:'明确要求'});const c=q.enqueue('c',{key:'source-c',text:'另一明确要求'});
  assert.equal(q.enqueue('b',{key:'source-b',text:'明确要求'}).id,b.id);
  assert.throws(()=>q.enqueue('b',{key:'source-b',text:'不同原话'}),/不一致/);
  assert.equal(q.get(c.id).state,'pending');gate.resolve();await running;
  assert.deepEqual(order,['a','b','c']);assert.deepEqual(q.prior('b').positions,{});await worker.stop();
});

test('failed range stays frozen; later incremental cannot overtake it; other owner continues',async t=>{
  const q=openMemoryQueue(await temp(t));const a=q.enqueue('a');const order=[];let fail=true;let later;
  const worker=createMemoryWorker(q,{available:()=>true,async run(req,prior,freeze){
    order.push(req.id);
    if(!req.batch)freeze(batch);
    if(req.id===a.id&&fail){later=q.enqueue('a');q.enqueue('b');throw new Error('写入失败');}
    return outcome;
  }});
  await worker.kick();assert.equal(q.get(a.id).state,'failed');assert.equal(q.get(later.id).state,'pending');
  assert.deepEqual(q.prior('a').positions,{});assert.deepEqual(q.prior('b').positions,batch.positions);
  fail=false;q.retryOwner('a');await worker.kick();assert.equal(q.get(a.id).state,'completed');
  assert.equal(q.get(later.id).state,'completed');assert.deepEqual(q.prior('a').positions,batch.positions);await worker.stop();
});

test('failed atomic completion does not advance cursor',async t=>{
  const q=openMemoryQueue(await temp(t));const a=q.enqueue('root');q.start(a.id);q.freeze(a.id,batch);
  assert.throws(()=>q.complete(a,{session:'x',report:'missing',remaining:false}),/缺少实际范围/);
  assert.equal(q.get(a.id).state,'running');assert.deepEqual(q.prior('root').positions,{});q.close();
});

async function fixture(t){
  const root=await temp(t),scope=await resolveMemoryScope(null,root);await prepareMemoryDirectories(scope);
  const folder=join(root,'run');await mkdir(folder);const materialsPath=join(folder,'materials.txt');
  const core=join(scope.globalDir,'USER.md');await writeFile(core,'旧认识');await writeFile(materialsPath,'实际用户要求');
  return {scope,folder,materialsPath,core};
}
test('same three rounds deliver actual prior text, changes and final state; no-op also succeeds',async t=>{
  const f=await fixture(t),steps=[];
  const result=await runMemoryRounds({...f,async send(step,text){
    steps.push(step);
    if(step===1)return {text:'待维护认识',events:[]};
    if(step===2){assert.match(text,/待维护认识/);await writeFile(f.core,'更新认识');return {text:'实际报告',events:[]};}
    assert.match(text,/实际报告/);assert.equal(await readFile(join(f.folder,'before','global','USER.md'),'utf8'),'旧认识');
    const manifest=JSON.parse(await readFile(join(f.folder,'review-materials.txt'),'utf8'));
    assert.equal(manifest.changed.length,1);return {text:'',submission:{status:'completed',report:'已核对'},events:[]};
  }});
  assert.deepEqual(steps,[1,2,3]);assert.equal(result.changed.length,1);
  assert.equal(await readFile(join(f.folder,'after','global','USER.md'),'utf8'),'更新认识');
  const g=await fixture(t);
  const noChange=await runMemoryRounds({...g,async send(step){return {text:step===3?'':'核对结果',...(step===3?{submission:{status:'completed',report:'没有需要维护的认识'}}:{}),events:[]};}});
  assert.deepEqual(noChange.changed,[]);
});
test('incomplete report and known unresolved write cannot be treated as completed',async t=>{
  const f=await fixture(t);
  await assert.rejects(runMemoryRounds({...f,async send(step){return {text:step===3?'':'内容',...(step===3?{submission:{status:'incomplete',report:'材料缺失'}}:{}),events:[]};}}),/尚未确认完成/);
  const g=await fixture(t);
  const call={type:'tool/call',seq:1,data:{callId:'w',name:'edit',arguments:JSON.stringify({file_path:g.core})}};
  const bad={type:'tool/result',seq:2,data:{message:{toolCallId:'w',isError:true,content:[]}}};
  const goodCall={...call,seq:3,data:{...call.data,callId:'w2'}};
  const good={...bad,seq:4,data:{message:{toolCallId:'w2',isError:false,content:[]}}};
  assert.equal(unresolvedWriteFailures([call,bad]).length,1);
  assert.equal(unresolvedWriteFailures([call,bad,goodCall,good]).length,0);
  await assert.rejects(runMemoryRounds({...g,async send(step){return {text:step===3?'':'内容',...(step===3?{submission:{status:'completed',report:'已核对'}}:{}),events:[call,bad]};}}),/实际工具失败/);
});
test('empty incremental skips model; explicit source is verified and does not advance regular cursor',async t=>{
  const root=await temp(t);const events=[];
  const session={id:'root',header:{id:'root'},inheritedEventCount:0,snapshotEvents:()=>events.slice()};
  const agent={id:'root',session};
  const ctx={agents:{get:id=>id==='root'?agent:undefined,list:()=>[agent]},sessions:{get:id=>id==='root'?session:undefined,list:()=>[session],flush:async()=>true},
    sessionPersistence:{list:async()=>[]},logger:{warn:()=>{}}};
  let calls=0;
  const scheduler=createGlobalMemoryMaintenance({ctx,root,intervalMs:0,signal:new AbortController().signal,
    writeRecord(_session,type,data){events.push({seq:events.length,time:events.length+1,type,data,ignorable:true});},
    async run(_owner,_workspace,b){calls++;assert.match(b.text,/明确长期要求/);return {session:'memory',report:'实际完成'};}
  });
  assert.match(await scheduler.maintain(agent),/已受理/);await scheduler.kick();assert.equal(calls,0);
  const seq=events.length;
  events.push({seq,time:seq+1,type:'user/message',data:{id:'u',source:{kind:'user'},content:[{type:'text',text:'明确长期要求'}]}});
  await assert.rejects(scheduler.submitExplicit(agent,JSON.stringify(['root',seq]),'伪造正文'),/不一致/);
  const accepted=await scheduler.submitExplicit(agent,JSON.stringify(['root',seq]),'明确长期要求');
  await scheduler.kick();assert.equal(calls,1);await scheduler.stop();
  const q=openMemoryQueue(root);assert.equal(q.get(accepted.id).state,'completed');assert.deepEqual(q.prior('root').positions,{});q.close();
});

test('enqueue at empty-drain completion wakes immediately without waiting for timer',async t=>{
  const q=openMemoryQueue(await temp(t));let runs=0;
  const worker=createMemoryWorker(q,{available:()=>true,async run(req,prior,freeze){runs++;freeze(batch);return outcome;}});
  const initial=worker.kick();
  await Promise.resolve();
  const next=q.enqueue('root');
  await worker.kick();await initial;
  assert.equal(runs,1);assert.equal(q.get(next.id).state,'completed');
  await worker.stop();
});
