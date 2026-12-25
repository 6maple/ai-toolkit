import type { SessionEvent } from '@deepseek-ai/dsh-session';
import { pluginRecordOf } from '@deepseek-ai/dsh-session-store';
import type { ContentBlock } from '@deepseek-ai/dsh-llm';
import type { TaskRole } from './workflow.mts';
import type { CarryCommand } from './types.mts';
import { z } from 'zod';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { taskIdFor, type Entry, type CarryLogWriter } from './carry-view.mts';
import { correctionContent,readQuestions } from './questions.mts';

const correction=z.object({commandId:z.string(),sourceSeq:z.number().int().nonnegative(),target:z.enum(['all','worker','reviewer','cognition','execution']),callId:z.string().optional(),questionId:z.string().optional()});
export type Correction=z.infer<typeof correction>;
declare module '@deepseek-ai/dsh-session' {
  interface PluginRecordMap {'plugin:carry/correction':Correction}
}
declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {'carry-correction':{kind:'carry-correction';seq:number}}
}

export function readCorrections(events:readonly SessionEvent[],commandId:string,role?:TaskRole){
  const rows:Array<Correction&{seq:number;content:ContentBlock[];questionText?:string}>=[];
  let questions:ReturnType<typeof readQuestions>|undefined;
  for(const event of events){
    const record=pluginRecordOf(event);
    if(record?.type!=='plugin:carry/correction')continue;
    const parsed=correction.safeParse(record.data);
    if(!parsed.success)throw new Error('无法验证已保存的纠正记录');
    const row=parsed.data;
    if(row.commandId!==commandId||(role==='worker'&&row.target==='reviewer')||(role==='reviewer'&&row.target==='worker'))continue;
    const original=events.find(e=>e.seq===row.sourceSeq);
    if(!original||original.seq>=event.seq)throw new Error('纠正原话不可取得');
    const question=row.questionId?(questions??=readQuestions(events,commandId)).find(q=>q.id===row.questionId):undefined;
    if(row.questionId&&(!question||question.answerRecordSeq!==event.seq))throw new Error('答复未绑定到实际问题');
    rows.push({...row,seq:event.seq,content:correctionContent(original,row.questionId),...(question?{questionText:question.question}:{})});
  }
  return rows;
}
export function currentCorrections(command:CarryCommand,role?:TaskRole){
  return readCorrections(command.parent.session.snapshotEvents(),command.commandId,role);
}
export function correctionBlocks(rows:ReturnType<typeof readCorrections>):ContentBlock[]{
  return rows.flatMap(row=>[{type:'text' as const,text:'\n\n## '+(row.questionId?'用户对待决定问题的实际答复':'用户对本委托的后续纠正')+'\n原助手事件 '+row.sourceSeq+'；纠正记录 '+row.seq+'；范围 '+row.target+'。'+(row.questionText?'\n原问题：'+row.questionText+'\n用户答复如下。':'')+'\n依据最新有效要求核对并修订受影响的认识、计划和实际成果。保留其他有效条件。\n'},...row.content]);
}
export function correctionWatermark(command:CarryCommand){return currentCorrections(command).at(-1)?.seq??-1;}

/** Shared natural-answer and explicit-command admission; no model-written answer. */
export async function admitCorrection({agent,entry,sourceSeq,target,questionId,callId,writeRecord,flush}:{
  agent:Agent;entry:Entry;sourceSeq:number;target?:Correction['target'];questionId?:string;callId?:string;
  writeRecord:CarryLogWriter;flush:()=>Promise<boolean>;
}){
  if(!entry.request)throw new Error('没有本助手的可纠正委托');
  const events=agent.session.snapshotEvents();
  const source=events.find(e=>e.seq===sourceSeq);
  if(!source||sourceSeq<agent.session.inheritedEventCount)throw new Error('无法取得本助手实际用户消息');
  const content=correctionContent(source,questionId);
  if(!content.some(b=>b.type!=='text'||b.text.trim()))throw new Error('缺少实际用户答复或纠正');
  const question=questionId?readQuestions(events,entry.commandId).find(q=>q.id===questionId):undefined;
  if(questionId&&(!question||sourceSeq<=question.seq||taskIdFor(entry.request.taskIds,question.role)!==question.childId))throw new Error('所选问题不属于本委托或答复来源不成立');
  if(question){
    if(target!==undefined&&target!==question.role)throw new Error('答复范围与实际提问任务不一致');
    target=question.role;
  }
  if(!target)throw new Error('请选择实际纠正范围');
  const rows=readCorrections(events,entry.commandId);
  const prior=rows.find(r=>r.sourceSeq===sourceSeq&&r.target===target&&r.questionId===questionId);
  if(prior){
    if(!await flush())throw new Error('纠正记录未确认保存');
    return prior;
  }
  if(question?.answerRecordSeq!==undefined)throw new Error('该问题已有实际答复；新变化请作为纠正提交');
  if(entry.status!=='running'&&entry.status!=='interrupted'&&entry.status!=='stopped'&&entry.status!=='waiting'&&entry.status!=='failed')throw new Error('该委托已结束，请建立关联续作');
  const row:Correction={commandId:entry.commandId,sourceSeq,target,...(questionId?{questionId}:{}),...(callId?{callId}:{})};
  writeRecord(agent.session,'plugin:carry/correction',row);
  if(!await flush())throw new Error('纠正记录未确认保存');
  const actual=readCorrections(agent.session.snapshotEvents(),entry.commandId).findLast(r=>r.sourceSeq===sourceSeq&&r.target===target&&r.questionId===questionId);
  if(!actual)throw new Error('未取得实际纠正记录');
  return actual;
}