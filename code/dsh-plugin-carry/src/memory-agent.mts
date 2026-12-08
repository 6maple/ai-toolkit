import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Context } from '@deepseek-ai/cordis';
import type { AgentOptions,AgentHandle,ModelSelection } from '@deepseek-ai/dsh-agent';
import { createUserMessage } from '@deepseek-ai/dsh-llm';
import type { Session,SessionId } from '@deepseek-ai/dsh-session';
import type { CarryLogWriter } from './carry-view.mts';

import { loadCarryMemory,prepareMemoryDirectories,resolveMemoryScope } from './memory-store.mts';
import type { MemoryBatch,MemorySource } from './memory-materials.mts';
import { registerMemoryEvidence } from './memory-evidence.mts';
import { maintenanceRole } from './memory-prompts.mts';
import { runMemoryRounds } from './memory-rounds.mts';
import { registerMemoryFinish } from './memory-finish.mts';
import { MemoryWorkerUnsettled } from './memory-queue.mts';
import { monitorStageTree,settleStage } from './stage-settlement.mts';

export async function resolveMaintenanceComposition(ctx:Context,preset:string|undefined,options:AgentOptions){
  if(preset===undefined){
    const registry=ctx.get('agentPresets');
    if(!registry)throw new Error('DSH 原生预设服务不可用，无法取得默认预设');
    const selected=await registry.resolve();
    if(selected.broken!==undefined)throw new Error('DSH 默认预设不可用：'+selected.broken);
    preset=selected.id;
  }
  const {provider,model}=options;
  if(Boolean(provider)!==Boolean(model))throw new Error('独立维护模型须同时指定 provider 和 model');
  let agentOptions=options;
  if(!provider&&!model){
    const defaults=ctx.get('agentDefaultModel') as {currentSelection():ModelSelection}|undefined;
    const selection=defaults?.currentSelection();
    if(!selection?.provider||!selection.model)throw new Error('DSH 默认模型未配置或不可用');
    agentOptions={...options,...selection};
  }
  return {preset,agentOptions};
}

export async function runIndependentMaintenance(ctx:Context,options:{
  owner:SessionId;workspace?:string;memoryRoot:string;batch:MemoryBatch;sources:readonly MemorySource[];signal:AbortSignal;
  agentOptions:AgentOptions;preset?:string;permissionPreset?:string;writeRecord:CarryLogWriter;
}){
  const {owner,workspace,memoryRoot,batch,signal,writeRecord}=options;
  signal.throwIfAborted();
  const {preset,agentOptions}=await resolveMaintenanceComposition(ctx,options.preset,options.agentOptions);
  signal.throwIfAborted();
  const scope=await resolveMemoryScope(workspace,memoryRoot);
  await prepareMemoryDirectories(scope);
  const id=randomUUID() as SessionId,folder=join(scope.root,'maintenance-runs',id);
  await mkdir(folder,{recursive:true});
  const materialsPath=join(folder,'materials.txt');
  await writeFile(materialsPath,batch.text,'utf8');
  let handle:AgentHandle|undefined,finish:ReturnType<typeof registerMemoryFinish>|undefined;
  let evidence:ReturnType<typeof registerMemoryEvidence>|undefined,phase=0;
  let monitor:ReturnType<typeof monitorStageTree>|undefined;
  try{
    handle=await ctx.agents.create({
      sessionId:id,meta:{cwd:workspace??scope.root,agentPreset:preset,delegationDepth:0},
      signal,agentOptions:{...agentOptions,subagentDepth:0},
      async setup(childCtx,agent){
        writeRecord(agent.session,'plugin:carry/memory-run',{owner});
        const presets=childCtx.get('agentPresets');
        if(!presets)throw new Error('独立维护 Agent 缺少 DSH 预设服务');
        await presets.mount(childCtx,preset);
        childCtx.systemPrompt.section({name:'carry-memory-maintenance',order:80,interpolate:false,text:maintenanceRole});
        const cores=await loadCarryMemory(agent,scope,signal,true);
        if(cores.some(core=>core.status==='unavailable'))throw new Error('必需记忆正文不可读取');
        monitor=monitorStageTree(ctx,agent);
        finish=registerMemoryFinish(childCtx,agent,scope);
        evidence=registerMemoryEvidence(childCtx,agent,batch,options.sources,()=>phase,signal);
      },
    });
    const agent=handle.agent;
    // Select the actual native permission preset after creation/initial seeding,
    // before any model message. "auto" is a live, separately admitted preset.
    const permission=agent.ctx.get('permissionPresets') as {names:readonly string[];set(session:Session,name:string):void;current(session:Session):string}|undefined;
    const selected=options.permissionPreset??'auto';
    if(!permission?.names.includes(selected))throw new Error('独立维护 Agent 的原生权限预设不可用：'+selected);
    permission.set(agent.session,selected);
    if(permission.current(agent.session)!==selected)throw new Error('独立维护 Agent 的权限预设未生效');
    const controller=finish;
    if(!controller||!monitor)throw new Error('维护提交工具或原生工作监听未装配');
    const tree=monitor;
    if(!await ctx.sessions.flush(agent.session))throw new Error('维护会话未确认保存');
    {
      const result=await runMemoryRounds({
        scope,folder,materialsPath,evidenceGuidance:evidence?.guidance,
        async send(step,text){
          signal.throwIfAborted();
          phase=step;
          controller.enter(step);
          const message=createUserMessage({source:{kind:'carry-step',step},content:[{type:'text',text}]});
          agent.followup(message);
          const outcome=await settleStage(ctx,agent,{childId:id,messageId:message.id},tree,writeRecord,signal);
          const events=agent.session.snapshotEvents();
          if(step===3){
            if(outcome.status!=='completed'&&!(outcome.status==='stopped'&&outcome.reason==='missing-final-text'))
              throw new Error('维护检视未正常结算：'+outcome.reason);
            const end=events.findLast(e=>e.type==='turn/end');
            if(!end||end.type!=='turn/end')throw new Error('维护消息未取得真实轮次');
            return {text:'',events,submission:await controller.result(events,end.data.turn)};
          }
          if(outcome.status!=='completed')throw new Error('维护轮缺少实际成果：'+outcome.reason);
          return {text:outcome.value.text,events};
        },
      });
      return {session:id,report:result.report+'\n\n实际变更及检视依据：'+join(folder,'result.txt')};
    }
  }finally{
    try{
      try{
        if(handle)await ctx.subagents.drainDescendants([handle.agent]);
      }finally{
        phase=0;
        evidence?.dispose();
        finish?.dispose();
        try{await handle?.dispose();}
        finally{monitor?.dispose();}
      }
      if(ctx.agents.get(id))throw new Error('维护会话仍在宿主中');
    }catch(error){throw new MemoryWorkerUnsettled('未确认独立维护Agent停止：'+String(error));}
  }
}
