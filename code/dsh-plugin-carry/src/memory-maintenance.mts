import { createHash } from 'node:crypto';
import { Service, type Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { SessionId, SessionEvent } from '@deepseek-ai/dsh-session';
import { pluginRecordOf } from '@deepseek-ai/dsh-session-store';
import { buildMemoryBatch, validateSource, type MemoryBatch,type MemorySource, type Positions } from './memory-materials.mts';
import { collectMemorySources } from './memory-sources.mts';
import { hasCarryWorkMarker,isOriginalAssistant } from './work-role.mts';
import { createMemoryWorker, openMemoryQueue } from './memory-queue.mts';
import type { CarryLogWriter } from './carry-view.mts';
import {errorDetails,type CarryTrace} from './diagnostics.mts';

declare module '@deepseek-ai/dsh-session' {
  interface PluginRecordMap {
    'plugin:carry/memory-run': { owner: string };
    'plugin:carry/memory-maintained': { commandId: string; maintenanceSession: string; report: string };
    'plugin:carry/memory-batch': { positions: Positions; maintenanceSession: string; report: string; remaining: boolean; finishedAt: number; requestId?:string; receiptUpdatedAt?:string };
  }
}

export function memorySourceText(event:SessionEvent|undefined):string|undefined{
  if(event?.type==='user/message'&&event.data.source.kind==='user')return event.data.content.flatMap(b=>b.type==='text'?[b.text]:[]).join('\n');
  if(event?.type==='command/run'&&(event.data.name==='carry'||event.data.name==='carry-answer')&&event.data.source.kind==='user')return event.data.args??'';
}
function explicitBefore(events:readonly SessionEvent[],seq:number):number{
  const event=events[seq];
  if(event?.type!=='command/run')return seq+1;
  const input=events.find(e=>{
    const record=pluginRecordOf(e);
    if(record?.type!=='plugin:carry/view'||e.seq<=seq)return false;
    const data=record.data;
    return !!data&&typeof data==='object'&&'kind' in data&&data.kind==='input'&&'commandId' in data&&data.commandId===event.data.commandId&&'request' in data&&!!data.request&&typeof data.request==='object'&&'seq' in data.request&&data.request.seq===seq;
  });
  return input?input.seq+1:seq+1;
}

export function createGlobalMemoryMaintenance({ctx,root,intervalMs,maxChars=150_000,automatic=true,signal,writeRecord,run,trace}:{
  ctx:Context; root:string; intervalMs:number; maxChars?:number; automatic?:boolean; signal:AbortSignal; writeRecord:CarryLogWriter;trace?:CarryTrace;
  run:(owner:SessionId,workspace:string|undefined,batch:MemoryBatch,signal:AbortSignal,sources:readonly MemorySource[])=>Promise<{session:SessionId;report:string}>;
}) {
  const queue=openMemoryQueue(root);
  const nextDue=new Map<string,number>();
  // A root can be closed. The persistent session header and log are the source.
  async function readOwner(id:SessionId) {
    const live=ctx.sessions.get(id);
    if(live) {
      if(!isOriginalAssistant(live))throw new Error('记忆来源不是原助手');
      const events=live.snapshotEvents();
      if(!await ctx.sessions.flush(live))throw new Error('原始会话未确认保存');
      return {header:live.header,source:{id,cwd:live.header.cwd,origin:true,events,inheritedEventCount:live.inheritedEventCount}};
    }
    const stored=await ctx.sessionPersistence.stat(id,{signal});
    if(!stored||stored.header.parentSession||stored.header.origin==='subagent')throw new Error('原助手持久会话不可取得');
    const handle=await ctx.sessionPersistence.open(id,'read',{signal});
    try{
      if(handle.header.id!==id||handle.header.parentSession||handle.header.origin==='subagent')throw new Error('原助手持久归属不一致');
      const events=(await handle.read(undefined,undefined,{signal})).events;
      if(hasCarryWorkMarker(events))throw new Error('记忆来源不是原助手');
      return {header:handle.header,source:{id,cwd:handle.header.cwd,origin:true,events,inheritedEventCount:handle.inheritedEventCount}};
    }finally{await handle.close();}
  }
  const worker=createMemoryWorker(queue,{
    available:()=>true,
    async run(request,prior,freeze) {
      signal.throwIfAborted();
      const owner=request.owner as SessionId;
      trace?.('memory.run.begin',{requestId:request.id,owner,kind:request.kind,frozen:!!request.batch,prior});
      const original=await readOwner(owner);
      const sources=request.kind==='explicit'?[original.source]:
        await collectMemorySources(ctx,owner,queue.enabled(owner),prior,signal);
      let explicit:{source:MemorySource;seq:number}|undefined;
      if(request.kind==='explicit'){
        const [sessionId,seq]=JSON.parse(request.sourceKey!) as [string,number];
        const source=sources.find(s=>s.id===sessionId);
        const event=source?.events[seq];
        const text=memorySourceText(event);
        if(text===undefined||!source||seq<source.inheritedEventCount||event?.seq!==seq)throw new Error('明确请求原话不可取得');
        if(createHash('sha256').update(text).digest('hex')!==request.sourceHash)throw new Error('明确请求正文与原始消息不一致');
        explicit={source,seq};
      }
      let batch:MemoryBatch;
      if(request.batch) {
        batch=JSON.parse(request.batch) as MemoryBatch;
        for(const source of sources)validateSource(source,batch.positions[source.id]);
        for(const id of Object.keys(batch.positions))if(!sources.some(s=>s.id===id))throw new Error('冻结批次原始材料不可取得：'+id);
        for(const range of batch.ranges) {
          const source=sources.find(s=>s.id===range.sessionId);
          if(!source || range.fromSeq<source.inheritedEventCount||!Number.isSafeInteger(range.fromSeq)||!Number.isSafeInteger(range.beforeSeq)||range.fromSeq>=range.beforeSeq||source.events.length<range.beforeSeq)throw new Error('冻结批次原始材料不可取得：'+range.sessionId);
        }
      } else {
        if(explicit) {
          const {source,seq}=explicit;
          // A request such as "remember this" can depend on the preceding exchange.
          // Preserve that exchange and the exact request without cutting off the latter.
          let from=seq;
          for(let i=seq-1;i>=source.inheritedEventCount;i--){
            if(memorySourceText(source.events[i])!==undefined){from=i;break;}
          }
          const material=buildMemoryBatch([{...source,events:source.events.slice(0,explicitBefore(source.events,seq))}],{[source.id]:{seq:from,offset:0}},Number.MAX_SAFE_INTEGER);
          batch={...material,text:'用户明确要求维护长期记忆。当前明确请求：会话 '+source.id+' · 事件 '+seq+'。前面的实际交流供理解本次请求；根据原话判断所指内容，仍有必要时继续回查原始证据。\n\n'+material.text,positions:{}};
        } else batch=buildMemoryBatch(sources,prior,maxChars);
        freeze(batch);
      }
      trace?.('memory.batch.ready',{requestId:request.id,owner,kind:request.kind,ranges:batch.ranges,positions:batch.positions,remaining:batch.remaining,chars:batch.text.length,sources:sources.map(s=>({id:s.id,cwd:s.cwd,events:s.events.length,inherited:s.inheritedEventCount}))});
      if(!batch.text) return {session:'',report:'没有新增记忆材料',positions:batch.positions,remaining:false};
      const result=await run(owner,original.header.cwd,batch,signal,sources);
      signal.throwIfAborted();
      return {...result,positions:batch.positions,remaining:batch.remaining};
    },
    async onResult(request,result){
      trace?.('memory.run.completed',{requestId:request.id,owner:request.owner,kind:request.kind,maintenanceSession:result.session,positions:result.positions,remaining:result.remaining,reportChars:result.report.length});
      const agent=ctx.agents.get(request.owner as SessionId);
      if(!agent)return;
      writeRecord(agent.session,'plugin:carry/memory-batch',{
        positions:queue.prior(agent.id).positions,maintenanceSession:result.session,report:result.report,
        remaining:result.remaining,finishedAt:Date.now(),
      });
      if(!await ctx.sessions.flush(agent.session))throw new Error('记忆维护结果已保存，但助手显示记录未确认落盘');
    },
    onError:(error,request,stage)=>{trace?.("memory.error",{requestId:request.id,owner:request.owner,kind:request.kind,stage,...errorDetails(error)});ctx.logger?.warn('Carry 记忆维护待处理：'+String(error));},
  });
  function kick(){return worker.kick().catch(error=>{ctx.logger?.warn('Carry 维护队列：'+String(error));});}
  function assertRoot(agent:Agent){
    signal.throwIfAborted();
    if(!isOriginalAssistant(agent.session) || ctx.agents.get(agent.id)!==agent)throw new Error('不是当前原助手');
  }
  async function registerSource(agent:Agent){
    assertRoot(agent);
    if(!await ctx.sessions.flush(agent.session))throw new Error('原助手记录未确认保存');
    signal.throwIfAborted();
    queue.enable(agent.id);
    trace?.('memory.source.registered',{owner:agent.id,cwd:agent.session.header.cwd});
  }
  function maintainAll(){
    signal.throwIfAborted();
    const requests=queue.owners().map(owner=>{queue.retryOwner(owner);return queue.enqueue(owner);});
    trace?.('memory.incremental.enqueued',{requests:requests.map(r=>({id:r.id,owner:r.owner,state:r.state}))});
    void kick();
    return '已受理全局记忆维护请求 '+requests.length+' 项，实际保存完成后更新维护结果。';
  }
  async function maintain(agent:Agent){
    await registerSource(agent);
    return maintainAll();
  }
  async function submitExplicit(agent:Agent,sourceKey:string,sourceText:string){
    assertRoot(agent);
    // Ensure original request is durable before acknowledging queue admission.
    if(!await ctx.sessions.flush(agent.session))throw new Error('原助手记录未确认保存');
    signal.throwIfAborted();
    const [sessionId,seq]=JSON.parse(sourceKey) as [string,number];
    if(!Number.isSafeInteger(seq)||seq<0||JSON.stringify([sessionId,seq])!==sourceKey) throw new Error('明确记忆请求来源无效');
    const event=agent.session.snapshotEvents()[seq];
    const actual=memorySourceText(event);
    if(sessionId!==agent.id||seq<agent.session.inheritedEventCount||!event||event.seq!==seq||actual===undefined)throw new Error('明确记忆请求来源不是实际用户消息');
    if(actual!==sourceText) throw new Error('明确记忆请求与实际原话不一致');
    signal.throwIfAborted();
    queue.enable(agent.id);
    const request=queue.enqueue(agent.id,{key:sourceKey,text:actual});
    trace?.('memory.explicit.enqueued',{requestId:request.id,owner:agent.id,sourceSeq:seq,state:request.state});
    kick();
    return request;
  }
  function tick(){
    if(signal.aborted)return;
    const now=Date.now();
    for(const owner of queue.owners()){
      const due=nextDue.get(owner)??queue.prior(owner).finishedAt+intervalMs;
      if(now<due)continue;
      queue.retryOwner(owner);
      queue.enqueue(owner);
      nextDue.set(owner,now+intervalMs);
    }
    kick();
  }
  // One host timer; persisted sources and queued work do not require a live original agent.
  const timer=automatic&&Number.isFinite(intervalMs)&&intervalMs>0?setInterval(()=>{try{tick();}catch(error){ctx.logger?.warn('Carry 维护调度：'+String(error));}},Math.min(intervalMs,60_000)).unref():undefined;
  return {maintain,maintainAll,registerSource,submitExplicit,explicitRequest:(owner:string,seq:number)=>queue.explicitRequest(JSON.stringify([owner,seq])),kick,status:()=>({automatic,intervalMs,sources:queue.owners(),requests:queue.recent(),counts:queue.counts(),unavailableReason:undefined as string|undefined}),async stop(){if(timer)clearInterval(timer);await worker.stop();}};
}

declare module '@deepseek-ai/cordis' {
  interface Context { carryMemory: CarryMemoryService }
}
export class CarryMemoryService extends Service {
  readonly runtime:ReturnType<typeof createGlobalMemoryMaintenance>|ReturnType<typeof import('./memory-external.mts').createExternalMemoryRuntime>;
  constructor(ctx:Context,runtime:CarryMemoryService['runtime']){
    super(ctx,'carryMemory');
    this.runtime=runtime;
  }
}