import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import {Context} from '@deepseek-ai/cordis';
import {ToolsService} from '@deepseek-ai/dsh-tools';
import {registerMemoryEvidence,evidenceRanges} from '../src/memory-evidence.mts';

const event=(seq,type,data)=>({seq,time:seq+1,type,data});
const source=(id,cwd,events,inheritedEventCount=0)=>({id,cwd,events,inheritedEventCount,origin:id==='root'});
const textEvent=(seq,text)=>event(seq,'user/message',{id:'m'+seq,source:{kind:'user'},content:[{type:'text',text}]});
function fixture(){
  const root=source('root','D:/workspace',[textEvent(0,'真实旧消息'),textEvent(1,'实际新消息')]);
  const child=source('child','D:/other-cwd',[
    textEvent(0,'继承记录'),
    event(1,'tool/result',{turn:1,step:1,message:{toolCallId:'c',isError:false,content:[{type:'text',text:'证据😀'.repeat(12000)},{type:'file',attachment:{id:'attachment-reference'}}]}}),
    event(2,'system/message',{text:'internal'}),
    textEvent(3,'新到达的未来事件'),
  ],1);
  const unrelated=source('other','D:/other-cwd',[textEvent(0,'不应开放')]);
  const batch={text:'本批材料',positions:{root:{seq:1,offset:0},child:{seq:3,offset:0}},remaining:true,ranges:[{sessionId:'child',fromSeq:1,beforeSeq:3}]};
  return {root,child,unrelated,batch,sources:[root,child,unrelated]};
}
test('maintenance evidence only uses validated observed batch and prior ranges, not later or unrelated records',()=>{
  const f=fixture();
  assert.deepEqual(evidenceRanges(f.batch,f.sources).map(r=>[r.source.id,r.beforeSeq]),[['root',1],['child',3]]);
  assert.throws(()=>evidenceRanges({...f.batch,ranges:[{sessionId:'missing',beforeSeq:1}]},f.sources),/不可取得/);
  assert.throws(()=>evidenceRanges({...f.batch,ranges:[{sessionId:'child',beforeSeq:5}]},f.sources),/不可取得/);
});
test('raw evidence paging reconstructs exact event and rejects other agent, unobserved, inherited and internal events',async()=>{
  const f=fixture(),agent={session:{header:{cwd:'D:/workspace'}}};
  const controller=new AbortController();let phase=0,def,disposed=false;
  const ctx={tools:{get:()=>({}),register(tool){def=tool;return()=>{disposed=true;};}}};
  const control=registerMemoryEvidence(ctx,agent,f.batch,f.sources,()=>phase,controller.signal);
  assert.match(control.guidance,/child/);assert.doesNotMatch(control.guidance,/root（/);
  const exec={agent,signal:controller.signal};
  const read=(sessionId,seq,offset=0)=>def.execute({sessionId,seq,offset},exec);
  await assert.rejects(read('child',1),/不能读取/);
  phase=1;
  await assert.rejects(def.execute({sessionId:'child',seq:1},{...exec,agent:{}}),/不能读取/);
  for(const [id,seq] of [['child',0],['child',3],['other',0],['root',0]])await assert.rejects(read(id,seq),/实际来源范围/);
  await assert.rejects(read('child',2),/实际工作事件/);
  let offset=0,joined='';
  for(let i=0;i<20;i++){
    const {text}=await read('child',1,offset);
    const nl=text.indexOf('\n'),head=text.slice(0,nl);
    joined+=text.slice(nl+1);
    const next=head.match(/下一偏移 (\d+)/u);
    if(!next)break;
    offset=Number(next[1]);
  }
  assert.equal(joined,JSON.stringify(f.child.events[1],null,2));
  assert.match(joined,/attachment-reference/);
  phase=3;
  control.dispose();assert.equal(disposed,true);
  await assert.rejects(read('child',1),/不能读取/);
});
test('actual 0.3.0-rc.4 registry exposes evidence only in actual maintenance scope with missing native access',async()=>{
  const f=fixture(),root=new Context(),signal=new AbortController().signal;
  const prompt=root.plugin(ctx=>ctx.reflect.provide('systemPrompt',{tools(){}}));
  let toolFiber,dep,scope,otherScope,native,control,second,unsetRoot;
  const makeRoot=()=>{const inc=new Set(),ent=new Map();return {register(tool){ent.set(tool.name,tool);return()=>ent.delete(tool.name);},include(r){inc.add(r);return()=>inc.delete(r);},get(n,s){if(ent.has(n))return ent.get(n);for(const r of inc){const x=r.get(n,s);if(x)return x;}},getAll(s){const m=new Map(ent);for(const r of inc)for(const t of r.getAll(s))m.set(t.name,t);return [...m.values()];}};};
  try{
    await prompt;toolFiber=root.plugin(ToolsService);await toolFiber;
    const require=createRequire(import.meta.url);
    const resolveScope=createRequire(require.resolve('@deepseek-ai/dsh-tools')).resolve('@deepseek-ai/dsh-scope');
    const {createScope}=await import(pathToFileURL(resolveScope).href);
    let injected;dep=root.inject(['tools','systemPrompt'],ctx=>{injected=ctx;});await dep;
    unsetRoot=injected.tools.setRoot(makeRoot());
    native=injected.tools.register({name:'session_event_read',description:'native',parameters:{type:'object',properties:{}},output:{schema:{type:'object',properties:{}},render(){return[];}},async execute(){return {};}});
    const agent={id:'m',session:{header:{cwd:f.root.cwd}}},other={id:'o',session:{header:{cwd:f.root.cwd}}};
    scope=createScope(injected,agent);otherScope=createScope(injected,other);
    let phase=0;
    const same={...f.batch,positions:{root:{seq:1,offset:0}},ranges:[]};
    second=registerMemoryEvidence(scope.ctx,agent,same,f.sources,()=>phase,signal);
    assert.equal(second.guidance,'');
    control=registerMemoryEvidence(scope.ctx,agent,f.batch,f.sources,()=>phase,signal);
    const visible=caller=>injected.tools.getAll(caller).map(s=>s.name).filter(n=>n==='carry_memory_read'||n==='session_event_read').sort();
    assert.deepEqual(visible(agent),['carry_memory_read','session_event_read']);
    await assert.rejects(injected.tools.get('carry_memory_read',agent).execute({sessionId:'child',seq:1},{agent,signal}),/不能读取/);
    phase=1;assert.deepEqual(visible(other),['session_event_read']);
    control.dispose();control=undefined;
    native();native=undefined;
    control=registerMemoryEvidence(scope.ctx,agent,same,f.sources,()=>phase,signal);
    assert.match(control.guidance,/root/);
    assert.deepEqual(visible(agent),['carry_memory_read']);assert.deepEqual(visible(other),[]);
    control.dispose();control=undefined;
    assert.deepEqual(visible(agent),[]);
  }finally{control?.dispose();second?.dispose();native?.();unsetRoot?.();await scope?.dispose();await otherScope?.dispose();await dep?.dispose();await toolFiber?.dispose();await prompt.dispose();}
});
