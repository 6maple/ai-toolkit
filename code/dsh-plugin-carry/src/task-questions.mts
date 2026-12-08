import type { Agent } from '@deepseek-ai/dsh-agent';
import type { Context } from '@deepseek-ai/cordis';
import { createHash } from 'node:crypto';
import type { CarryCommand } from './types.mts';
import type { CarryLogWriter } from './carry-view.mts';
import type { TaskRole } from './workflow.mts';
import { readQuestions,type Question } from './questions.mts';

export function registerTaskQuestion(ctx:Context,agent:Agent,command:CarryCommand,role:TaskRole,
  phase:()=>number,available:()=>boolean,writeRecord:CarryLogWriter,flush:()=>Promise<boolean>){
  const when=({agent:caller}:{agent?:Agent})=>caller===agent&&available()&&!command.signal.aborted;
  // The native blocking question rejects delegated callers. Hide the
  // inherited global definition only within this actual work scope.
  const lift=ctx.tools.get?.('ask_user_question',agent)?ctx.tools.restrict({deny:['ask_user_question']}):undefined;
  try{
  const dispose=ctx.tools.register({
    name:'carry_ask_user',
    description:'确实需要用户提供无法自行查明的信息、作出重要决定或给予额外业务授权时，提交具体问题给原助手。写清必要背景、影响、建议及依据。先查已有问题，避免重复提问。提交后继续能独立完成的工作。认知确认或计划自检前必须取得答复才能可靠交接的事项，blocksHandoff 保持默认 true；已经确认不影响下一阶段时设为 false。依赖答复的工作等待真实答复，提交成功不代表已获用户同意。',
    parameters:{type:'object',properties:{question:{type:'string',description:'给用户看的完整问题，包括必要背景、影响及建议。'},blocksHandoff:{type:'boolean',description:'该问题是否阻塞认知确认或计划自检的交接。默认 true；明确可以先开展下一阶段独立工作时设 false。'}},required:['question'],additionalProperties:false},
    output:{schema:{type:'object',properties:{text:{type:'string'}},required:['text']},render(_args,value){
      if(value&&typeof value==='object'&&'text' in value&&typeof value.text==='string')return [{type:'text',text:value.text}];
      throw new Error('缺少实际提问回执');
    }},
    async execute(args,exec){
      exec.signal.throwIfAborted();command.signal.throwIfAborted();
      if(!when({agent:exec.agent})||command.taskIds?.[role]!==agent.id||
          agent.session.header.parentSession!==command.parent.id)throw new Error('当前阶段不能向原助手提交问题');
      if(!exec.callId||!args||typeof args!=='object'||!('question' in args)||typeof args.question!=='string'||!args.question.trim())throw new Error('请提交实际问题正文');
      const question=args.question.trim();
      const blocksHandoff='blocksHandoff' in args?args.blocksHandoff:true;
      if(typeof blocksHandoff!=='boolean')throw new Error('问题的交接条件无效');
      const id=createHash('sha256').update(JSON.stringify([agent.id,exec.callId])).digest('hex');
      const existing=readQuestions(command.parent.session.snapshotEvents(),command.commandId).find(q=>q.id===id);
      if(existing){
        if(existing.question!==question||existing.childId!==agent.id||existing.role!==role||(existing.blocksHandoff??true)!==blocksHandoff)throw new Error('同一提问调用的内容不一致');
      }else{
        const row:Question={id,commandId:command.commandId,childId:agent.id,role,phase:phase(),callId:exec.callId,question,blocksHandoff};
        writeRecord(command.parent.session,'plugin:carry/question',row);
      }
      if(!await flush())throw new Error('问题尚未确认保存');
      return {text:'问题 '+id+' 已保存到原助手。等待真实用户答复；继续不依赖答复的工作，不能据此执行需要用户决定或授权的操作。'};
    },
  },{when});
  return ()=>{dispose();lift?.();};
  }catch(error){lift?.();throw error;}
}
