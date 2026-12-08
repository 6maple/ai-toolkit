import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { Context } from '@deepseek-ai/cordis';
import { ToolsService } from '@deepseek-ai/dsh-tools';
import { readQuestions,pendingQuestions,parseAnswerInput } from '../src/questions.mts';
import { admitCorrection,readCorrections,correctionWatermark } from '../src/corrections.mts';
import { registerTaskQuestion } from '../src/task-questions.mts';
import { readCarryEntries,publishCarryView } from '../src/carry-view.mts';
import { bindCommand } from '../src/command.mts';
import { createCarryJobs } from '../src/background.mts';
import { makeJobsStub } from './host-stub.mjs';

function fixture(){
  const events=[];
  const session={id:'root',header:{id:'root'},inheritedEventCount:0,
    eventAt:seq=>events[seq],snapshotEvents:(from,before)=>events.slice(from,before),
    append(type,data,ignorable){const seq=events.length;events.push({seq,time:seq+1,type,data,ignorable});return seq;}};
  const agent={id:session.id,session};
  const lifetime=new AbortController();
  const command=bindCommand(agent,lifetime.signal,{commandId:'work',commandSeq:0,rawInput:'真实委托',attachments:[],taskIds:{cognition:'c',execution:'e'}});
  const writeRecord=(s,type,data)=>s.append(type,data,true);
  session.append('user/message',{id:'initial',source:{kind:'user'},content:[{type:'text',text:'真实委托'}]});
  publishCarryView(command,{kind:'input',rawInput:'真实委托',content:[],request:{seq:0,taskIds:command.taskIds}},writeRecord);
  const question=(id,role='execution')=>{const row={id,commandId:command.commandId,childId:command.taskIds[role],role,phase:3,callId:id,question:'问题 '+id};writeRecord(session,'plugin:carry/question',row);return row;};
  const entry=()=>readCarryEntries(events)[command.commandId];
  const message=(text,kind='user')=>session.append('user/message',{id:'u'+events.length,source:{kind},content:[{type:'text',text}]});
  const answer=(questionId,sourceSeq,target)=>admitCorrection({agent,entry:entry(),questionId,sourceSeq,target,writeRecord,flush:async()=>true});
  return {events,agent,session,lifetime,command,writeRecord,question,entry,message,answer};
}
test('multiple pending questions use actual source and target; answers remain separate and idempotent',async()=>{
  const f=fixture();
  f.question('q1','cognition');f.question('q2');
  const fake=f.message('模型自己同意','carry-step');
  await assert.rejects(f.answer('q1',fake),/无法取得/);
  const real=f.message('第一个按方案A；第二个拒绝');
  await assert.rejects(f.answer('foreign',real),/不属于本委托/);
  await assert.rejects(f.answer('q1',real,'execution'),/范围.*不一致/);
  const one=await f.answer('q1',real);
  const retry=await f.answer('q1',real);
  assert.equal(one.seq,retry.seq);
  assert.deepEqual(pendingQuestions(f.events,'work').map(q=>q.id),['q2']);
  assert.equal(f.entry().questions[0].answerSourceSeq,real);
  const later=f.message('新答案');
  await assert.rejects(f.answer('q1',later),/已有实际答复/);
  await f.answer('q2',real);
  assert.equal(pendingQuestions(f.events,'work').length,0);
  assert.deepEqual(readCorrections(f.events,'work','cognition').map(r=>r.questionId),['q1']);
  assert.deepEqual(readCorrections(f.events,'work','execution').map(r=>r.questionId),['q1','q2']);
  assert.equal(readQuestions(f.events,'work').length,2);
  assert.equal(parseAnswerInput('q1   缩进\n末尾  ').text,'  缩进\n末尾  ');
});
test('reply at the waiting settlement boundary cannot launch a second execution before the first settles', {timeout:4000}, async()=>{
  const f=fixture(),jobs=makeJobsStub();
  f.question('q1');f.question('q2');
  const atFlush=Promise.withResolvers(),finishFlush=Promise.withResolvers();
  let executions=0;
  const run=async command=>({status:'completed',output:'delivery',text:++executions===1?'部分结果':'复验结果',
    source:{childSessionId:'e',turn:executions,assistantEventSeq:10,correctionSeq:correctionWatermark(command)}});
  const runtime=createCarryJobs(jobs,run,f.lifetime.signal,f.writeRecord,async()=>{
    if(executions===1){atFlush.resolve();await finishFlush.promise;}
    return true;
  });
  try{
    runtime.submit(f.command);
    await atFlush.promise;
    assert.equal(f.entry().status,'waiting');
    const one=f.message('第一项同意');
    await f.answer('q1',one);
    assert.equal(pendingQuestions(f.events,'work').length,1);
    const two=f.message('第二项拒绝');
    await f.answer('q2',two);
    const ready=()=>f.entry().status==='waiting'&&!pendingQuestions(f.events,'work').length;
    const first=runtime.resumeWaiting(f.command,ready);
    const duplicate=runtime.resumeWaiting(f.command,ready);
    assert.equal(jobs.records.size,1);
    finishFlush.resolve();
    const results=await Promise.all([first,duplicate]);
    assert.ok(results.every(r=>r.kind==='success'));
    assert.equal(jobs.records.size,2);
    await jobs.records.get('carry-stub-2').done;
    assert.equal(f.entry().status,'completed');
    assert.equal(f.entry().text,'复验结果');
    assert.equal(executions,2);
  }finally{finishFlush.resolve();f.lifetime.abort();await runtime.drain();}
});
test('actual rc5 tool registry masks inherited native ask only in work scope and gates Carry ask by stage',async()=>{
  const f=fixture(),root=new Context();
  const prompt=root.plugin(ctx=>ctx.reflect.provide('systemPrompt',{tools(){}}));
  let toolFiber,dep,scope,otherScope,disposeAsk,disposeNative;
  try{
    await prompt;toolFiber=root.plugin(ToolsService);await toolFiber;
    const require=createRequire(import.meta.url);
    const resolveScope=createRequire(require.resolve('@deepseek-ai/dsh-tools')).resolve('@deepseek-ai/dsh-scope');
    const {createScope}=await import(pathToFileURL(resolveScope).href);
    let injected;dep=root.inject(['tools','systemPrompt'],ctx=>{injected=ctx;});await dep;
    disposeNative=injected.tools.register({name:'ask_user_question',description:'native',parameters:{type:'object',properties:{}},output:{schema:{type:'object',properties:{}},render(){return[];}},execute(){return {};}});
    const child={id:'e',session:{header:{parentSession:f.agent.id}}},other={id:'other'};
    scope=createScope(injected,child);otherScope=createScope(injected,other);
    let stage=0;
    disposeAsk=registerTaskQuestion(scope.ctx,child,f.command,'execution',()=>stage,()=>stage>0,f.writeRecord,async()=>true);
    async function visible(agent){
      const set=await injected.tools.resolve({agent,signal:f.lifetime.signal,modelSelection:{provider:'fixture',model:'fixture'}});
      try{return injected.tools.schemas(agent,set).map(s=>s.name).filter(name=>name.includes('ask_user')).sort();}
      finally{set.dispose();}
    }
    assert.deepEqual(await visible(child),[]);
    stage=1;
    assert.deepEqual(await visible(child),['carry_ask_user']);
    assert.deepEqual(await visible(other),['ask_user_question']);
    stage=0;
    assert.deepEqual(await visible(child),[]);
    disposeAsk();disposeAsk=undefined;
    assert.deepEqual(await visible(child),['ask_user_question']);
  }finally{disposeAsk?.();disposeNative?.();await scope?.dispose();await otherScope?.dispose();await dep?.dispose();await toolFiber?.dispose();await prompt.dispose();f.lifetime.abort();}
});
test('ancestor preset scope tools (not global) are masked in work scope and edit/write stay hidden for cognition',async()=>{
  const f=fixture(),root=new Context();
  const prompt=root.plugin(ctx=>ctx.reflect.provide('systemPrompt',{tools(){}}));
  let toolFiber,dep,presetScope,cognitionScope,otherScope,disposeAsk,disposeCognitionEdit,disposeCognitionWrite;
  const disposes=[];
  try{
    await prompt;toolFiber=root.plugin(ToolsService);await toolFiber;
    const require=createRequire(import.meta.url);
    const resolveScope=createRequire(require.resolve('@deepseek-ai/dsh-tools')).resolve('@deepseek-ai/dsh-scope');
    const {createScope,bindScopeParent}=await import(pathToFileURL(resolveScope).href);
    let injected;dep=root.inject(['tools','systemPrompt'],ctx=>{injected=ctx;});await dep;
    const presetAgent={id:'preset'},child={id:'c',session:{header:{parentSession:f.agent.id}}},other={id:'other'};
    presetScope=createScope(injected,presetAgent);
    cognitionScope=createScope(injected,child);
    otherScope=createScope(injected,other);
    bindScopeParent(child,presetAgent);
    bindScopeParent(other,presetAgent);
    for(const name of ['ask_user_question','edit','write','read']){
      disposes.push(presetScope.ctx.tools.register({name,description:name,parameters:{type:'object',properties:{}},output:{schema:{type:'object',properties:{}},render(){return[];}},execute(){return {};}}));
    }
    assert.equal(cognitionScope.ctx.tools.get('ask_user_question'),undefined);
    assert.ok(cognitionScope.ctx.tools.get('ask_user_question',child));
    disposeAsk=registerTaskQuestion(cognitionScope.ctx,child,f.command,'cognition',()=>2,()=>true,f.writeRecord,async()=>true);
    if(cognitionScope.ctx.tools.get('edit',child))disposeCognitionEdit=cognitionScope.ctx.tools.restrict({deny:['edit']});
    if(cognitionScope.ctx.tools.get('write',child))disposeCognitionWrite=cognitionScope.ctx.tools.restrict({deny:['write']});
    async function visible(agent){
      const set=await injected.tools.resolve({agent,signal:f.lifetime.signal,modelSelection:{provider:'fixture',model:'fixture'}});
      try{return injected.tools.schemas(agent,set).map(s=>s.name).sort();}
      finally{set.dispose();}
    }
    assert.deepEqual(await visible(child),['carry_ask_user','read']);
    assert.deepEqual(await visible(other),['ask_user_question','edit','read','write']);
  }finally{disposeCognitionWrite?.();disposeCognitionEdit?.();disposeAsk?.();for(const d of disposes)d();await otherScope?.dispose();await cognitionScope?.dispose();await presetScope?.dispose();await dep?.dispose();await toolFiber?.dispose();await prompt.dispose();f.lifetime.abort();}
});
