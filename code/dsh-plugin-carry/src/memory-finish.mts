import type { ToolDefinition } from '@deepseek-ai/dsh-tools';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { Context } from '@deepseek-ai/cordis';
import type { SessionEvent } from '@deepseek-ai/dsh-session';
import type { MemoryScope } from './memory-store.mts';
import { snapshotMemory } from './memory-rounds.mts';

export type MaintenanceReport = { status: 'completed' | 'incomplete'; report: string };
type Submission = MaintenanceReport & { callId:string; snapshot:Map<string,string> };

const schema = {
  type:'object', properties:{
    status:{type:'string',enum:['completed','incomplete']},
    report:{type:'string'},
  },required:['status','report'],additionalProperties:false,
} satisfies ToolDefinition['output']['schema'];
function parse(value:unknown):MaintenanceReport {
  if(!value||typeof value!=='object'||Object.keys(value).length!==2||!('status' in value)||!('report' in value)||
     (value.status!=='completed'&&value.status!=='incomplete')||typeof value.report!=='string'||!value.report.trim())
    throw new Error('请提交实际维护状态及报告');
  return {status:value.status,report:value.report};
}

export function registerMemoryFinish(ctx:Context, agent:Agent, scope:MemoryScope) {
  let phase=0, submitted:Submission|undefined;
  const dispose=ctx.tools.register({
    name:'carry_memory_finish',
    description:'完成本批记忆检视及必要修正后，提交实际维护结果并结束当前轮。报告说明实际变更、依据及仍未完成事项。请在其他工具操作完成后单独调用。',
    parameters:schema,
    output:{
      schema,
      render(_args,value){const result=parse(value);return [{type:'text',text:'已受理维护结果：'+result.status}];},
      presentationMeta(_args,value){return parse(value);},
    },
    async execute(args,exec){
      exec.signal.throwIfAborted();
      if(exec.agent!==agent||phase!==3||submitted||exec.parent)throw new Error('当前调用不能提交本批记忆维护结果');
      const result=parse(args);
      const snapshot=await snapshotMemory(scope);
      exec.signal.throwIfAborted();
      if(phase!==3||submitted)throw new Error('本批维护提交已失效');
      submitted={...result,callId:exec.callId,snapshot};
      exec.concludeTurn();
      return result;
    },
  },{when:({agent:current})=>current===agent&&phase===3&&!submitted});
  return {
    enter(step:number){if(step!==phase+1||step>3)throw new Error('维护阶段顺序无效');phase=step;},
    async result(events:readonly SessionEvent[],turn:number):Promise<MaintenanceReport>{
      if(phase!==3||!submitted)throw new Error('没有有效维护结果提交');
      const value=submitted;
      const calls=events.filter(e=>e.type==='tool/call'&&e.data.turn===turn);
      const call=calls.find(e=>e.type==='tool/call'&&e.data.callId===value.callId&&e.data.name==='carry_memory_finish');
      const result=events.find(e=>e.type==='tool/result'&&e.data.turn===turn&&e.data.message.toolCallId===value.callId);
      if(!call||!result||result.type!=='tool/result'||result.data.message.isError||result.seq<=call.seq)
        throw new Error('维护提交没有成功的持久工具结果');
      const meta=parse(result.data.meta);
      if(meta.status!==value.status||meta.report!==value.report)throw new Error('维护提交结果与实际回执不一致');
      // Native batch executes siblings even after a terminal marker. Accept only
      // a final isolated submission; do not treat subsequent work as reviewed.
      if(calls.some(e=>e.seq>call.seq)||events.some(e=>e.seq>result.seq&&
        ((e.type==='tool/result'&&e.data.turn===turn)||(e.type==='step/start'&&e.data.turn===turn))))
        throw new Error('提交后仍有工具操作或新的模型步骤，需要重新检视');
      const end=events.find(e=>e.type==='turn/end'&&e.data.turn===turn);
      if(!end||end.type!=='turn/end'||end.seq<=result.seq||end.data.reason.kind!=='completed')throw new Error('维护提交轮尚未正常结算');
      const actual=await snapshotMemory(scope);
      if(actual.size!==value.snapshot.size||[...actual].some(([path,text])=>value.snapshot.get(path)!==text))
        throw new Error('提交后实际记忆发生变化，需要重新检视');
      return meta;
    },
    dispose(){phase=0;submitted=undefined;dispose();},
  };
}
