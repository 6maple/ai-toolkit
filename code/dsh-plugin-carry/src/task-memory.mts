import type { Agent } from '@deepseek-ai/dsh-agent';
import type { Context } from '@deepseek-ai/cordis';
import type { CarryCommand } from './types.mts';
import { memorySourceText } from './memory-maintenance.mts';
import type { createGlobalMemoryMaintenance } from './memory-maintenance.mts';

export type MemoryActions=Pick<ReturnType<typeof createGlobalMemoryMaintenance>,'submitExplicit'|'explicitRequest'>;

/** The host supplies only actual user sources exposed to this work stage. */
export function registerTaskRemember(ctx:Context,agent:Agent,command:CarryCommand,
  sources:()=>readonly number[],actions:()=>MemoryActions|undefined){
  function choices(){
    const memory=actions();
    if(!memory)return [];
    const events=command.parent.session.snapshotEvents();
    return [...new Set(sources())].flatMap(seq=>{
      const event=events[seq];
      const text=memorySourceText(event);
      return event?.seq===seq&&seq>=command.parent.session.inheritedEventCount&&text?.trim()&&!memory.explicitRequest(command.sessionId,seq)?[{seq,text}]:[];
    });
  }
  return ctx.tools.register({
    name:'carry_remember',
    description:'用户明确要求保存或修订长期记忆时，将本阶段实际提供的对应原始用户消息提交统一维护队列。sourceSeq 仅在多条来源时指定。已受理不等于已保存。',
    parameters:{type:'object',properties:{sourceSeq:{type:'integer',minimum:0}},additionalProperties:false},
    output:{schema:{type:'object',properties:{text:{type:'string'}},required:['text']},
      render(_args,value){if(value&&typeof value==='object'&&'text' in value&&typeof value.text==='string')return [{type:'text',text:value.text}];throw new Error('缺少实际记忆请求结果');}},
    async execute(args,exec){
      exec.signal.throwIfAborted();command.signal.throwIfAborted();
      if(exec.agent!==agent)throw new Error('不是当前任务的记忆提交');
      const memory=actions();if(!memory)throw new Error('统一记忆维护不可用');
      const available=choices(),requested=args&&typeof args==='object'&&'sourceSeq' in args?args.sourceSeq:undefined;
      if(requested===undefined&&available.length!==1)throw new Error('请选择实际原始消息 sourceSeq：'+JSON.stringify(available));
      const source=requested===undefined?available[0]:available.find(item=>item.seq===requested);
      if(!source)throw new Error('所选来源不属于本阶段可提交的实际用户消息');
      const result=await memory.submitExplicit(command.parent,JSON.stringify([command.sessionId,source.seq]),source.text);
      return {text:'记忆请求 '+result.id+'；实际状态：'+result.state+(result.report?'\n实际维护报告：'+result.report:'')};
    },
  },{when:({agent:caller})=>caller===agent&&!command.signal.aborted&&choices().length>0});
}
