import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp,mkdir,writeFile,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerMemoryFinish } from '../src/memory-finish.mts';
import { runMemoryRounds } from '../src/memory-rounds.mts';
import { resolveMemoryScope,prepareMemoryDirectories } from '../src/memory-store.mts';
import { createGlobalMemoryMaintenance } from '../src/memory-maintenance.mts';
import { openMemoryQueue } from '../src/memory-queue.mts';

async function fixture(t){
  const root=await mkdtemp(join(tmpdir(),'carry-global-memory-test-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const scope=await resolveMemoryScope(undefined,root);
  await prepareMemoryDirectories(scope);
  const core=join(scope.globalDir,'USER.md');
  await writeFile(core,'实际旧正文');
  return {root,scope,core};
}
async function finishFixture(t){
  const f=await fixture(t),agent={id:'maintenance'},other={id:'other'};
  let definition,when,disposed=false,concluded=false;
  const controller=registerMemoryFinish({tools:{register(tool,options){definition=tool;when=options.when;return ()=>{disposed=true;};}}},agent,f.scope);
  const signal=new AbortController().signal;
  const ctx={agent,signal,modelSelection:{provider:'fixture',model:'fixture'}};
  const execution={agent,signal,callId:'finish',concludeTurn(){concluded=true;}};
  const args={status:'completed',report:'实际完成'};
  const event=(seq,type,data)=>({seq,type,data,time:seq});
  function enter(){controller.enter(1);controller.enter(2);controller.enter(3);}
  async function submit(input=args){const value=await definition.execute(input,execution);assert.ok(concluded);return [
    event(0,'tool/call',{turn:3,step:1,callId:'finish',name:'carry_memory_finish'}),
    event(1,'tool/result',{turn:3,step:1,message:{toolCallId:'finish',isError:false},meta:definition.output.presentationMeta(input,value)}),
    event(2,'turn/end',{turn:3,reason:{kind:'completed'}})
  ];}
  return {...f,controller,agent,other,ctx,execution,args,enter,submit,event,definition,when,isDisposed:()=>disposed};
}
test('finish is admitted only for exact maintenance Agent in M3 and disappears after submission',async t=>{
  const f=await finishFixture(t);
  assert.equal(f.when(f.ctx),false);
  f.controller.enter(1);assert.equal(f.when(f.ctx),false);
  await assert.rejects(f.definition.execute(f.args,f.execution),/不能提交/);
  f.controller.enter(2);assert.equal(f.when(f.ctx),false);
  f.controller.enter(3);assert.equal(f.when(f.ctx),true);
  assert.equal(f.when({...f.ctx,agent:f.other}),false);
  await assert.rejects(f.definition.execute(f.args,{...f.execution,agent:f.other}),/不能提交/);
  await assert.rejects(f.definition.execute({status:'invalid',report:'x'},f.execution),/请提交/);
  const events=await f.submit();
  assert.equal(f.when(f.ctx),false);
  assert.deepEqual(await f.controller.result(events,3),f.args);
  await assert.rejects(f.definition.execute(f.args,f.execution),/不能提交/);
  f.controller.dispose();assert.ok(f.isDisposed());assert.equal(f.when(f.ctx),false);
});
test('text alone or unsuccessful actual result cannot complete maintenance',async t=>{
  const f=await finishFixture(t);f.enter();
  await assert.rejects(f.controller.result([],3),/没有有效/);
  const events=await f.submit();
  await assert.rejects(f.controller.result([events[0],events[2]],3),/持久工具结果/);
  events[1].data.message.isError=true;
  await assert.rejects(f.controller.result(events,3),/持久工具结果/);
});
test('later sibling call, interruption and changed files reject an earlier finish',async t=>{
  const f=await finishFixture(t);f.enter();const events=await f.submit();
  const later=[events[0],events[1],f.event(2,'tool/call',{turn:3,step:1,callId:'late',name:'write'}),f.event(3,'turn/end',{turn:3,reason:{kind:'completed'}})];
  await assert.rejects(f.controller.result(later,3),/提交后仍有/);
  const stopped=[events[0],events[1],f.event(2,'turn/end',{turn:3,reason:{kind:'interrupted'}})];
  await assert.rejects(f.controller.result(stopped,3),/尚未正常结算/);
  await writeFile(f.core,'提交之后变化');
  await assert.rejects(f.controller.result(events,3),/提交后实际记忆发生变化/);
});
test('old formatted text is not a valid submission',async t=>{
  const f=await fixture(t),folder=join(f.root,'run');await mkdir(folder);const materialsPath=join(folder,'materials.txt');await writeFile(materialsPath,'实际材料');
  await assert.rejects(runMemoryRounds({...f,folder,materialsPath,async send(step){return {text:step===3?'维护状态：完成':'内容',events:[]};}}),/没有有效/);
});
test('closed registered root is processed by global service without opening an original Agent',async t=>{
  const f=await fixture(t),header={id:'closed',cwd:f.root},events=[{seq:0,time:1,type:'user/message',data:{id:'u',source:{kind:'user'},content:[{type:'text',text:'已关闭助手的原话'}]}}];
  const session={id:'closed',header,inheritedEventCount:0,snapshotEvents:()=>events};
  const agent={id:'closed',session};
  let active=true,runCount=0;
  const ctx={agents:{get:id=>active&&id==='closed'?agent:undefined},sessions:{get:id=>active&&id==='closed'?session:undefined,list:()=>active?[session]:[],flush:async()=>true},
    sessionPersistence:{list:async()=>[{header}],stat:async()=>({header}),open:async()=>({header,inheritedEventCount:0,read:async()=>({events}),close:async()=>{}})},logger:{warn() {}}};
  let service=createGlobalMemoryMaintenance({ctx,root:f.root,intervalMs:0,signal:new AbortController().signal,writeRecord(){},async run(){throw new Error('不应自动运行');}});
  await service.registerSource(agent);assert.deepEqual(service.status().sources,['closed']);await service.stop();
  active=false;
  service=createGlobalMemoryMaintenance({ctx,root:f.root,intervalMs:0,signal:new AbortController().signal,writeRecord(){},async run(owner,workspace,batch){
    assert.equal(owner,'closed');assert.equal(workspace,f.root);assert.match(batch.text,/已关闭助手的原话/);runCount++;return {session:'independent',report:'已处理'};
  }});
  assert.match(service.maintainAll(),/1 项/);await service.kick();assert.equal(runCount,1);
  assert.equal(service.status().requests[0].state,'completed');await service.stop();
  const q=openMemoryQueue(f.root);assert.equal(q.prior('closed').positions.closed.seq,1);q.close();
});
