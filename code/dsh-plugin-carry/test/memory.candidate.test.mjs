import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, mkdir, writeFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveMemoryScope, prepareMemoryDirectories, readMemoryCores, loadCarryMemory } from '../src/memory-store.mts';
import { buildMemoryBatch } from '../src/memory-materials.mts';
import { collectMemorySources } from '../src/memory-sources.mts';

const signal = new AbortController().signal;
const event = (seq, type, data, time=seq+1) => ({seq,type,data,time,ignorable:type.startsWith('plugin:')});
const user = (seq,text) => event(seq,'user/message',{id:'user-'+seq,source:{kind:'user'},content:[{type:'text',text}]});
const source = (id,events,inheritedEventCount=0,origin=true) => ({id,events,inheritedEventCount,origin});

test('canonical project identity, independent core directories, absent and empty states', async t => {
  const dir=await mkdtemp(join(tmpdir(),'carry-memory-test-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const a=join(dir,'a','same'), b=join(dir,'b','same'), alias=join(dir,'alias'), root=join(dir,'memory');
  await mkdir(a,{recursive:true}); await mkdir(b,{recursive:true});
  await symlink(a,alias,process.platform==='win32'?'junction':'dir');
  const first=await resolveMemoryScope(a,root);
  const second=await resolveMemoryScope(b,root);
  assert.equal((await resolveMemoryScope(alias,root)).project.id,first.project.id);
  assert.notEqual(first.project.id,second.project.id);
  assert.equal((await resolveMemoryScope(null,root)).project,undefined);
  assert.ok((await resolveMemoryScope(join(dir,'missing'),root)).workspaceError);
  await prepareMemoryDirectories(first);
  assert.deepEqual((await readMemoryCores(first)).map(x=>x.status),['absent','absent']);
  await writeFile(join(first.globalDir,'USER.md'),'全局正文 {{literal}}','utf8');
  await writeFile(join(first.project.directory,'MEMORY.md'),'','utf8');
  let delivered;
  const agent={ctx:{systemPrompt:{getContextOrder:()=>0,context:x=>delivered=x}}};
  const cores=await loadCarryMemory(agent,first,signal);
  assert.deepEqual(cores.map(x=>x.status),['present','present']);
  assert.match(delivered.text,/全局正文 \{\{literal\}\}/);
  assert.match(delivered.text,/文件存在，正文为空/);
  assert.equal(delivered.interpolate,false);
  await rm(join(first.project.directory,'MEMORY.md'));
  await mkdir(join(first.project.directory,'MEMORY.md'));
  assert.equal((await readMemoryCores(first))[1].status,'unavailable');
});

test('ordinary dialogue stays whole; raw large tool payload becomes source reference',()=>{
  const large='真实用户要求😀'.repeat(400);
  const events=[
    event(0,'turn/start',{turn:1}),
    user(1,large),
    event(2,'tool/call',{turn:1,step:1,callId:'c',name:'read',arguments:'opaque'}),
    event(3,'tool/result',{turn:1,step:1,message:{toolCallId:'c',isError:true,content:[{type:'text',text:'PRIVATE_TOOL_PAYLOAD'.repeat(1000)}]},error:{name:'Failed',code:'EIO'}}),
    event(4,'assistant/message',{turn:1,step:2,message:{content:[{type:'text',text:'实际答复'}]}}),
    event(5,'turn/end',{turn:1,reason:{kind:'completed'}}),
    event(6,'turn/start',{turn:2}),
    user(7,'后续纠正'),
    event(8,'turn/end',{turn:2,reason:{kind:'completed'}})
  ];
  const batch=buildMemoryBatch([source('root',events)],{},1024);
  assert.equal(batch.positions.root.seq,6);
  assert.equal(batch.remaining,true);
  assert.ok(!batch.text.includes('PRIVATE_TOOL_PAYLOAD'));
  assert.match(batch.text,/实际答复/);
  assert.match(batch.text,/EIO/);
  const m=/事件 1 · 正文分段 (\d+)\n([^]*?)\n\n会话/.exec(batch.text);
  assert.ok(m);
  const raw=m[2].split('\n').join('');
  assert.equal(JSON.parse(raw).content[0].text,large);
  const next=buildMemoryBatch([source('root',events)],batch.positions,1024);
  assert.match(next.text,/后续纠正/);
  assert.equal(next.remaining,false);
  assert.equal(buildMemoryBatch([source('root',events)],next.positions,1024).text,'');
});

test('old partial cursor rereads whole event; fork inherited prefix is omitted',()=>{
  const events=[user(0,'父会话原话'),user(1,'本任务原话')];
  const batch=buildMemoryBatch([source('child',events,1,false)],{child:{seq:1,offset:15}},1024);
  assert.match(batch.text,/本任务原话/);
  assert.doesNotMatch(batch.text,/父会话原话/);
  assert.deepEqual(batch.positions.child,{seq:2,offset:0});
  assert.throws(()=>buildMemoryBatch([source('child',events)],{missing:{seq:1,offset:0}}),/不可取得/);
  assert.throws(()=>buildMemoryBatch([source('child',[user(2,'缺失')])],{}),/缺口/);
});

test('original attachment references and actual settlement kept, internal prompts excluded',()=>{
  const events=[
    user(0,'用户原话'),
    event(1,'user/message',{source:{kind:'carry-step'},content:[{type:'text',text:'INTERNAL_PROMPT'}]}),
    event(2,'user/message',{id:'attachment-msg',source:{kind:'user'},content:[{type:'image',attachment:{encoded:'SECRET_IMAGE'}},{type:'text',text:'请看图'}]}),
    event(3,'plugin:carry/view',{kind:'settled',commandId:'x',title:'任务',status:'failed',text:'未完成原因'}),
  ];
  const batch=buildMemoryBatch([source('root',events)],{});
  assert.match(batch.text,/未完成原因/);
  assert.match(batch.text,/blockIndex/);
  assert.match(batch.text,/请看图/);
  assert.doesNotMatch(batch.text,/INTERNAL_PROMPT|SECRET_IMAGE/);
});

test('source collection includes enabled ordinary root and nested subagents, skips unrelated fork and maintenance',async()=>{
  const headers=[
    {id:'root'}, {id:'other'},
    {id:'child',parentSession:'root',origin:'subagent'},
    {id:'nested',parentSession:'child',origin:'subagent'},
    {id:'fork',parentSession:'root'},
    {id:'maintenance',parentSession:'root',origin:'subagent'},
    {id:'maintenance-child',parentSession:'maintenance',origin:'subagent'},
  ];
  const logs=new Map(headers.map(h=>[h.id,[user(0,h.id+' 内容')]]));
  logs.set('maintenance',[event(0,'plugin:carry/memory-run',{}),user(1,'维护材料')]);
  const opened=[];
  const ctx={sessions:{list:()=>[],get:()=>undefined},sessionPersistence:{
    list:async()=>headers.map(header=>({header})),
    open:async id=>{opened.push(id);return {header:headers.find(h=>h.id===id),inheritedEventCount:0,read:async()=>({events:logs.get(id)}),close:async()=>{}}}
  }};
  const actual=await collectMemorySources(ctx,'root',true,{},signal);
  assert.deepEqual(actual.map(x=>x.id),['root','child','nested']);
  assert.deepEqual(opened,['root','child','nested','maintenance']);
  assert.match(buildMemoryBatch(actual,{}).text,/root 内容/);
  await assert.rejects(collectMemorySources(ctx,'root',false,{},signal),/未启用/);
  await assert.rejects(collectMemorySources(ctx,'root',true,{missing:{seq:1,offset:0}},signal),/不可取得/);
});

test('live snapshot flush failure is reported, not consumed',async()=>{
  const live={id:'root',header:{id:'root'},snapshotEvents:()=>[user(0,'原话')],inheritedEventCount:0};
  const ctx={sessions:{list:()=>[live],get:()=>live,flush:async()=>false},sessionPersistence:{list:async()=>[]}};
  await assert.rejects(collectMemorySources(ctx,'root',true,{},signal),/未确认保存/);
});

test('explicitly linked nested task follows verified ancestors; missing recorded task fails',async()=>{
  const headers=[{id:'root'},{id:'intermediate',parentSession:'root'},{id:'nested',parentSession:'intermediate'}];
  const entry=event(0,'plugin:carry/view',{kind:'task',commandId:'cmd',title:'委托',task:{id:'nested',parentId:'intermediate',role:'execution',title:'任务',phase:'完成'}});
  const ctx={sessions:{list:()=>[],get:()=>undefined},sessionPersistence:{
    list:async()=>headers.map(header=>({header})),
    open:async id=>({header:headers.find(h=>h.id===id),inheritedEventCount:0,read:async()=>({events:id==='root'?[entry]:[user(0,id)]}),close:async()=>{}})
  }};
  assert.deepEqual((await collectMemorySources(ctx,'root',true,{},signal)).map(x=>x.id),['root','intermediate','nested']);
  headers.pop();
  await assert.rejects(collectMemorySources(ctx,'root',true,{},signal),/不可取得/);
});
