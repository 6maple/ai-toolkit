import type { Agent } from '@deepseek-ai/dsh-agent';
import type { Context } from '@deepseek-ai/cordis';
import type { CarryCommand } from './types.mts';
import { memorySourceText } from './memory-maintenance.mts';
export type MemoryActions={submitExplicit(agent:Agent,key:string,text:string,note?:string):Promise<{id:string;state:string;report?:string|null}>;explicitRequest(owner:string,seq:number):unknown;supportsNotes?:boolean};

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
      return event?.seq===seq&&seq>=command.parent.session.inheritedEventCount&&text?.trim()&&(memory.supportsNotes||!memory.explicitRequest(command.sessionId,seq))?[{seq,text}]:[];
    });
  }
  return ctx.tools.register({
    name:'carry_remember',
    description:'用户明确要求保存、修订或遗忘长期记忆时，提交实际原话；主动发现长期有效认识时填写 note，说明对象、依据、结论与适用条件。sourceSeq 仅在多条来源时指定。已受理不等于已保存。',
    parameters:{type:'object',properties:{sourceSeq:{type:'integer',minimum:0},note:{type:'string',minLength:1}},additionalProperties:false},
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
      const note=args&&typeof args==='object'&&'note' in args?args.note:undefined;
      if(note!==undefined&&(typeof note!=='string'||!note.trim()||!memory.supportsNotes))throw Error('主动记忆提交不可用或内容为空');
      const result=await memory.submitExplicit(command.parent,JSON.stringify([command.sessionId,source.seq]),source.text,note);
      return {text:'记忆请求 '+result.id+'；实际状态：'+result.state+(result.report?'\n实际维护报告：'+result.report:'')};
    },
  },{when:({agent:caller})=>caller===agent&&!command.signal.aborted&&choices().length>0});
}
