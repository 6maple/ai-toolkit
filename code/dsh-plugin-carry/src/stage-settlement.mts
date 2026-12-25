import type { Agent } from '@deepseek-ai/dsh-agent';
import type { MessageId } from '@deepseek-ai/dsh-llm';
import type { Context } from '@deepseek-ai/cordis';
import type { SessionEvent } from '@deepseek-ai/dsh-session';
import { pluginRecordOf } from '@deepseek-ai/dsh-session-store';
import type { Receipt, SettledTurn } from './types.mts';
import { readTurnResult } from './runtime.mts';
import type { CarryLogWriter } from './carry-view.mts';

interface StageCut { messageId: MessageId; throughSeq: number }
declare module '@deepseek-ai/dsh-session' {
  interface PluginRecordMap { 'plugin:carry/stage-settled': StageCut }
}

export function isOrdinaryWorkInput(source:{kind:string}):boolean {
  return source.kind==='user'||source.kind==='retry';
}

/** Return events belonging to this session after any fork seed boundary (`session/end-seed`). */
export function ownSessionEvents(events: readonly SessionEvent[]): readonly SessionEvent[] {
  const endSeedIndex = events.findLastIndex(event => event.type === 'session/end-seed');
  return endSeedIndex >= 0 ? events.slice(endSeedIndex + 1) : events;
}

/** Read the final actual turn of this stage, bounded by the next phase input. */
export function readStageResult(events: readonly SessionEvent[], receipt: Receipt): SettledTurn {
  const ownEvents = ownSessionEvents(events);
  let phaseFound=false, activeTurn:number|undefined, lastMessage:MessageId|undefined;
  let lastTurn:number|undefined, ended=false, correctionSeq=-1;
  for (const event of ownEvents) {
    if (event.type==='turn/start') {
      if (phaseFound) {lastMessage=undefined;lastTurn=event.data.turn;ended=false;}
      activeTurn=event.data.turn;
    }
    if (event.type==='user/message' && activeTurn!==undefined) {
      const source=event.data.source;
      if(isOrdinaryWorkInput(source))return {status:'stopped',reason:'阶段中混入普通会话输入'};
      if (!phaseFound && event.data.id===receipt.messageId) {
        if(source.kind!=='carry-step')return {status:'stopped',reason:'阶段输入身份不符'};
        phaseFound=true;lastTurn=activeTurn;
        correctionSeq=source.correctionSeq??-1;
      } else if (phaseFound && source.kind==='carry-step') {
        // The previous turn is already complete. No later stage may change it.
        return {status:'stopped',reason:'阶段尚未保存交接凭证，已有后续阶段'};
      }
      if (phaseFound) {
        // DSH emits additional runtime-context and plugin-defined context messages.
        // Internal context belongs to the active phase.
        if(source.kind==='carry-correction')correctionSeq=Math.max(correctionSeq,source.seq);
        lastMessage=event.data.id;
      }
    }
    if (event.type==='turn/end') {
      if (phaseFound && event.data.turn===lastTurn) {
        if (event.data.reason.kind!=='completed')return {status:'stopped',reason:event.data.reason.kind};
        ended=true;
      }
      if(event.data.turn===activeTurn)activeTurn=undefined;
    }
  }
  if(!phaseFound||!ended||lastMessage===undefined)return {status:'waiting',reason:'阶段最后工作轮未确认结束'};
  const result=readTurnResult(ownEvents,{childId:receipt.childId,messageId:lastMessage,claimedTurn:lastTurn});
  return result.status==='completed'?{...result,value:{...result.value,source:{...result.value.source,correctionSeq}}}:result;
}

/** Recovery may reuse only a stage with a persisted completion cut. */
export function readSavedStage(events:readonly SessionEvent[],receipt:Receipt):SettledTurn|undefined {
  const record=ownSessionEvents(events).map(pluginRecordOf).findLast(r=>r?.type==='plugin:carry/stage-settled'&&
    typeof r.data==='object'&&r.data!==null&&'messageId' in r.data&&r.data.messageId===receipt.messageId);
  if(!record)return undefined;
  const data=record.data as Partial<StageCut>;
  const cut=data.throughSeq;
  if(cut===undefined)throw new Error('阶段交接凭证不完整');
  if(!Number.isSafeInteger(cut)||cut>=record.seq||!events.some(e=>e.seq===cut))
    throw new Error('阶段交接凭证不完整');
  const result=readStageResult(events.filter(e=>e.seq<=cut),receipt);
  if(result.status!=='completed'&&!(result.status==='stopped'&&result.reason==='missing-final-text'))
    throw new Error('阶段交接凭证与实际结果不符');
  return result;
}

/** Observe all published native activations belonging to this live root. */
export function monitorStageTree(ctx:Context,agent:Agent) {
  const active=new Set<string>();
  const offStart=ctx.on('subagent/start', info=>{
    const parent=ctx.agents.get(info.parentSessionId);
    if(parent && ctx.subagents.rootOf(parent)===agent)active.add(info.runId);
  });
  const offEnd=ctx.on('subagent/end',info=>{active.delete(info.runId);});
  return { active, dispose(){offStart();offEnd();} };
}

/** Join actual native work outside the model loop, and confirm its persisted cut.
 * The monitor must be installed before the first phase input is admitted.
 * Cancellation stops only this root and its native descendants before returning.
 */
export async function settleStage(ctx:Context,agent:Agent,receipt:Receipt,monitor:ReturnType<typeof monitorStageTree>,write:CarryLogWriter,signal:AbortSignal):Promise<SettledTurn>{
  if(ctx.subagents.rootOf(agent)!==agent||receipt.childId!==agent.id)throw new Error('阶段运行根不匹配');
  let stopping:Promise<void>|undefined;
  const abort=()=>{
    if(stopping)return;
    stopping=(async()=>{
      try{agent.cancel({kind:'user'});}
      finally{await ctx.subagents.drainDescendants([agent]);await agent.whenIdle();}
    })();
    void stopping.catch(()=>{});
  };
  signal.addEventListener('abort',abort,{once:true});
  if(signal.aborted)abort();
  try{
  while(true){
    signal.throwIfAborted();
    await agent.whenIdle();
    signal.throwIfAborted();
    if(await ctx.subagents.waitForTreeWork(agent))continue;
    signal.throwIfAborted();
    if(agent.status!=='idle')continue;
    if(monitor.active.size||agent.inbox.nextTurn.length||agent.inbox.nextStep.some(m=>m.source.kind!=='carry-correction'))
      return {status:'waiting',reason:'仍有未结算的原生工作或待处理输入'};
    const events=agent.session.snapshotEvents();
    const result=readStageResult(events,receipt);
    if(result.status==='waiting'||result.status==='stopped'&&result.reason!=='missing-final-text')return result;
    const last=events.at(-1);
    if(!last)throw new Error('阶段没有真实会话记录');
    write(agent.session,'plugin:carry/stage-settled',{messageId:receipt.messageId,throughSeq:last.seq});
    if(!await ctx.sessions.flush(agent.session))throw new Error('阶段交接凭证未确认保存');
    signal.throwIfAborted();
    return result;
  }
  }finally{
    signal.removeEventListener('abort',abort);
    await stopping;
  }
}
