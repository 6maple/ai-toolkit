import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { Context } from '@deepseek-ai/cordis';
import { ToolsService } from '@deepseek-ai/dsh-tools';
import { createAssistantIngress } from '../src/assistant-ingress.mts';
import { createGlobalMemoryMaintenance } from '../src/memory-maintenance.mts';
import { registerTaskRemember } from '../src/task-memory.mts';
import { bindCommand } from '../src/command.mts';
import { readCorrections } from '../src/corrections.mts';
import { readCarryEntries,publishCarryView } from '../src/carry-view.mts';

async function fixture(t){
  const root=await mkdtemp(join(tmpdir(),'carry-assistant-test-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const events=[];
  const header={id:'root',cwd:root,agentPreset:'standard'};
  const session={id:header.id,header,inheritedEventCount:0,eventAt:seq=>events[seq],snapshotEvents:(from,before)=>events.slice(from,before),
    append(type,data,ignorable){events.push({seq:events.length,time:events.length+1,type,data,ignorable});}};
  const tools=new Map(),conditions=new Map();
  const context={systemPrompt:{section(){return()=>{};},getContextOrder(){return 0;},context(){return()=>{};}},tools:{register(tool,options){tools.set(tool.name,tool);conditions.set(tool.name,options?.when);return()=>tools.delete(tool.name);}}};
  const agent={id:header.id,session,ctx:context};
  const other={id:'other',session:{...session,id:'other',header:{id:'other',cwd:root,agentPreset:'ordinary'}},ctx:context};
  const signal=new AbortController().signal;
  const ctx={agents:{get:id=>id===agent.id?agent:undefined},sessions:{get:id=>id===agent.id?session:undefined,list:()=>[session],flush:async()=>true},
    sessionPersistence:{list:async()=>[{header}]},logger:{warn(){}}};
  const writeRecord=(s,type,data)=>s.append(type,data,true);
  let runs=0;const materials=[];
  const memory=createGlobalMemoryMaintenance({ctx,root,intervalMs:0,signal,writeRecord,async run(_owner,_workspace,batch){runs++;materials.push(batch.text);return {session:'maintained',report:'实际处理'};}});
  let submits=0,admit=true;
  const ingress=createAssistantIngress({ctx,memoryRoot:root,signal,
    readEntries:()=>readCarryEntries(events),registerSource:memory.registerSource,remember:memory.submitExplicit,memorySubmitted:(owner,seq)=>!!memory.explicitRequest(owner,seq),writeRecord,
    async persist(command){
      if(!readCarryEntries(events)[command.commandId]){
        command.taskIds={cognition:'c',execution:'e'};
        publishCarryView(command,{kind:'input',rawInput:command.rawInput,content:[...command.attachments],request:{seq:command.commandSeq,taskIds:command.taskIds,instruction:command.instruction,...(command.relatedTo?{relatedTo:command.relatedTo}:{})}},writeRecord);
      }
    },
    submit(command){submits++;if(!admit)return {kind:'error',text:'未受理'};publishCarryView(command,{kind:'job',jobId:'job-'+submits},writeRecord);return {kind:'success',text:'已受理'};}
  });
  await ingress.attach(agent);
  function claim(id,text,turn=1,source={kind:'user'},attachments=[]){
    const message={id,source,content:[{type:'text',text},...attachments]};
    ingress.claim({agent,message,turn});
    const seq=events.length;session.append('user/message',message);ingress.observe(session,events[seq]);return seq;
  }
  const execution={agent,signal},visible=name=>conditions.get(name)({agent,signal,modelSelection:{provider:'fixture',model:'fixture'}});
  return {root,events,agent,other,session,ctx,signal,tools,conditions,memory,materials,ingress,claim,execution,visible,submits:()=>submits,runs:()=>runs,setAdmit:v=>{admit=v;},
    async close(){ingress.close();await memory.stop();}};
}

test('opening history alone does not admit memory source; new actual user message does',async t=>{
  const f=await fixture(t);
  try{
    assert.deepEqual(f.memory.status().sources,[]);
    f.session.append('user/message',{id:'history',source:{kind:'user'},content:[{type:'text',text:'existing history'}]});
    f.ingress.observe(f.session,f.events.at(-1));
    await new Promise(setImmediate);
    assert.deepEqual(f.memory.status().sources,[]);
    f.claim('host','host event',1,{kind:'carry-step'});
    await new Promise(setImmediate);
    assert.deepEqual(f.memory.status().sources,[]);
    f.claim('new','new user exchange',2);
    await new Promise(setImmediate);
    assert.deepEqual(f.memory.status().sources,['root']);
  }finally{await f.close();}
});

test('actual user claims, multiple sources, attachment identity, duplicates, related work and scope',async t=>{
  const f=await fixture(t);
  try{
    assert.equal(f.conditions.get('carry_delegate')({agent:f.other}),false);
    assert.equal(f.visible('carry_delegate'),false);
    const prior=f.events.length;f.session.append('user/message',{id:'old',source:{kind:'user'},content:[{type:'text',text:'旧消息'}]});
    f.claim('a','第一条');
    const b=f.claim('b','第二条',1,{kind:'user'},[{type:'file',attachment:{attachmentId:'file',name:'a.txt'}}]);
    assert.equal(f.visible('carry_delegate'),true);
    const tool=f.tools.get('carry_delegate');
    await assert.rejects(tool.execute({instruction:'工作'},f.execution),/请选择/);
    await assert.rejects(tool.execute({instruction:'工作',sourceSeq:prior},f.execution),/不属于本轮/);
    await assert.rejects(tool.execute({instruction:'工作',sourceSeq:b},{...f.execution,agent:f.other}),/不属于适用/);
    await tool.execute({instruction:'工作',sourceSeq:b},f.execution);
    await tool.execute({instruction:'工作',sourceSeq:b},f.execution);
    assert.equal(f.submits(),1);
    const id='carry-user-'+b;
    await assert.rejects(tool.execute({instruction:'不同工作',sourceSeq:b},f.execution),/工作说明或关联不同/);
    assert.equal(readCarryEntries(f.events)[id].rawInput,'第二条');
    assert.equal(readCarryEntries(f.events)[id].content[0].attachment.attachmentId,'file');
    f.ingress.observe(f.session,{type:'turn/end',data:{turn:1}});
    assert.equal(f.visible('carry_delegate'),false);
    const c=f.claim('c','继续刚才的工作',2);
    await tool.execute({instruction:'返工',relatedTo:id},f.execution);
    assert.equal(readCarryEntries(f.events)['carry-user-'+c].request.relatedTo,id);
    const detail=JSON.parse((await f.tools.get('carry_tasks').execute({commandId:id},f.execution)).text);
    assert.equal(detail.rawInput,'第二条');
  }finally{await f.close();}
});
test('root and worker share actual memory request source; raw /carry command can also be maintained',async t=>{
  const f=await fixture(t);
  try{
    const seq=f.claim('memory','长期偏好：使用中文');
    const remember=f.tools.get('carry_remember');
    const result=await remember.execute({},f.execution);
    assert.match(result.text,/实际状态：pending/);
    assert.equal(f.visible('carry_remember'),false);
    await f.memory.kick();
    assert.equal(f.runs(),1);
    const worker={id:'worker'};let tool,when,source=[seq];
    const command=bindCommand(f.agent,f.signal,{commandId:'work',commandSeq:seq,rawInput:'长期偏好：使用中文'});
    registerTaskRemember({tools:{register(def,opts){tool=def;when=opts.when;return()=>{};}}},worker,command,()=>source,()=>f.memory);
    assert.equal(when({agent:worker}),false);
    const index=f.events.length;
    f.session.append('command/run',{commandId:'memory-command',name:'carry',args:'明确长期要求：保存这个规则',source:{kind:'user'}});
    source=[index];
    assert.equal(when({agent:worker}),true);assert.equal(when({agent:f.agent}),false);
    const execution={agent:worker,signal:f.signal};
    await assert.rejects(tool.execute({sourceSeq:seq},execution),/不属于本阶段/);
    await tool.execute({},execution);await f.memory.kick();
    assert.equal(f.runs(),2);assert.equal(when({agent:worker}),false);
    assert.match(f.materials[1],/明确长期要求：保存这个规则/);
  }finally{await f.close();}
});
test('actual rc5 registry does not expose original assistant actions outside eligible user turn',async t=>{
  const f=await fixture(t);
  const root=new Context(),prompt=root.plugin(ctx=>ctx.reflect.provide('systemPrompt',{tools(){},section(){return()=>{};},context(){return()=>{};},getContextOrder(){return 0;}}));
  let toolFiber,dep,scope,otherScope,ingress;
  try{
    await prompt;toolFiber=root.plugin(ToolsService);await toolFiber;
    const require=createRequire(import.meta.url);
    const resolveScope=createRequire(require.resolve('@deepseek-ai/dsh-tools')).resolve('@deepseek-ai/dsh-scope');
    const {createScope}=await import(pathToFileURL(resolveScope).href);
    let injected;dep=root.inject(['tools','systemPrompt'],ctx=>{injected=ctx;});await dep;
    const agent={id:'root',session:f.session},other={id:'other',session:f.other.session};
    scope=createScope(injected,agent);otherScope=createScope(injected,other);
    agent.ctx=scope.ctx;other.ctx=otherScope.ctx;
    ingress=createAssistantIngress({ctx:{...f.ctx,agents:{get:id=>id==='root'?agent:other}},memoryRoot:f.root,signal:f.signal,
      readEntries:()=>({}),registerSource:async()=>{},remember:async()=>({id:'r',state:'pending'}),memorySubmitted:()=>false,writeRecord(){},persist:async()=>{},submit:()=>({kind:'success'})});
    await ingress.attach(agent);await ingress.attach(other);
    async function visible(current){
      const set=await injected.tools.resolve({agent:current,signal:f.signal,modelSelection:{provider:'fixture',model:'fixture'}});
      try{return injected.tools.schemas(current,set).map(s=>s.name).filter(name=>name.startsWith('carry_')).sort();}
      finally{set.dispose();}
    }
    assert.deepEqual(await visible(agent),[]);
    ingress.claim({agent,message:{id:'first',source:{kind:'user'},content:[{type:'text',text:'普通用户原话'}]},turn:1});
    assert.deepEqual(await visible(agent),['carry_delegate','carry_remember']);
    assert.deepEqual(await visible(other),[]);
    ingress.claim({agent:other,message:{id:'other-user',source:{kind:'user'},content:[{type:'text',text:'另一预设的用户消息'}]},turn:1});
    assert.deepEqual(await visible(other),['carry_delegate','carry_remember']);
    ingress.observe(other.session,{type:'turn/end',data:{turn:1}});
    assert.deepEqual(await visible(other),[]);
    ingress.observe(agent.session,{type:'turn/end',data:{turn:1}});
    assert.deepEqual(await visible(agent),[]);
  }finally{ingress?.close();await scope?.dispose();await otherScope?.dispose();await dep?.dispose();await toolFiber?.dispose();await prompt.dispose();await f.close();}
});

test('ordinary Carry work identities do not gain assistant ingress even with the same preset',async t=>{
  const f=await fixture(t);
  try{
    for(const type of ['plugin:carry/task-origin','plugin:carry/memory-run']){
      const events=[{type,seq:0,time:1,ignorable:true,data:type==='plugin:carry/memory-run'?{owner:'root'}:{originId:'root',title:'work'}}];
      const id='worker-'+type;
      const worker={id,session:{...f.session,id,header:{id,cwd:f.root,agentPreset:'standard'},snapshotEvents:()=>events},ctx:{get systemPrompt(){assert.fail('work agent must not mount assistant context');}}};
      await f.ingress.attach(worker);
      const get=f.ctx.agents.get;
      f.ctx.agents.get=id=>id===worker.id?worker:get(id);
      await assert.rejects(f.memory.registerSource(worker));
      f.ctx.agents.get=get;
    }
    assert.equal(f.tools.has('carry_delegate'),true);
  }finally{await f.close();}
});