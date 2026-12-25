import type { SessionEvent } from '@deepseek-ai/dsh-session';
import { pluginRecordOf } from '@deepseek-ai/dsh-session-store';
import type { ContentBlock } from '@deepseek-ai/dsh-llm';
import { z } from 'zod';
import type { StepValue } from './types.mts';

export const questionSchema=z.object({
  id:z.string().min(1),commandId:z.string(),childId:z.string(),
  role:z.enum(['worker','reviewer','cognition','execution']),phase:z.number().int().positive(),
  callId:z.string().min(1),question:z.string().trim().min(1),blocksHandoff:z.boolean().optional(),
});
export type Question=z.infer<typeof questionSchema>;
export const questionViewSchema=questionSchema.extend({
  seq:z.number(),answerSourceSeq:z.number().optional(),answerRecordSeq:z.number().optional(),
});
export type QuestionView=z.infer<typeof questionViewSchema>;
declare module '@deepseek-ai/dsh-session' {
  interface PluginRecordMap {'plugin:carry/question':Question}
}

/** Explicit fallback for assistants that use only /carry, with real command provenance. */
export function parseAnswerInput(input:string){
  const match=/^\s*(\S+)\s([\s\S]+)$/u.exec(input);
  if(!match||!match[2].trim())throw new Error('请提供实际问题编号及答复：/carry-answer <问题编号> <答复>');
  return {questionId:match[1],text:match[2]};
}

export function correctionContent(event:SessionEvent|undefined,questionId?:string):ContentBlock[]{
  if(event?.type==='user/message'&&event.data.source.kind==='user')return [...event.data.content];
  if(questionId&&event?.type==='command/run'&&event.data.name==='carry-answer'&&event.data.source.kind==='user'){
    const answer=parseAnswerInput(event.data.args??'');
    if(answer.questionId===questionId)return [{type:'text',text:answer.text}];
  }
  throw new Error('无法取得对应的实际用户原话');
}

/** The original assistant log is the only owner of question and answer identity. */
export function readQuestions(events:readonly SessionEvent[],commandId:string):QuestionView[]{
  const rows:QuestionView[]=[];
  for(const event of events){
    const record=pluginRecordOf(event);
    if(record?.type==='plugin:carry/question'){
      const parsed=questionSchema.safeParse(record.data);
      if(!parsed.success)throw new Error('无法验证已保存的提问记录');
      const row=parsed.data;
      if(row.commandId!==commandId)continue;
      if(rows.some(q=>q.id===row.id))throw new Error('已保存的提问身份重复');
      rows.push({...row,seq:event.seq});
    }else if(record?.type==='plugin:carry/correction'){
      const data=record.data;
      if(!data||typeof data!=='object'||!('commandId' in data)||data.commandId!==commandId||!('questionId' in data)||data.questionId===undefined)continue;
      const q=rows.find(q=>q.id===data.questionId);
      if(!q||q.answerRecordSeq!==undefined||!('sourceSeq' in data)||typeof data.sourceSeq!=='number'||
        data.sourceSeq<=q.seq||data.sourceSeq>=event.seq||!('target' in data)||data.target!==q.role)throw new Error('已保存的答复与问题来源不一致');
      const source=events.find(e=>e.seq===data.sourceSeq);
      const content=correctionContent(source,q.id);
      if(!content.length||!content.some(b=>b.type!=='text'||b.text.trim()))throw new Error('答复缺少有效用户内容');
      q.answerSourceSeq=data.sourceSeq;q.answerRecordSeq=event.seq;
    }
  }
  return rows;
}
export function pendingQuestions(events:readonly SessionEvent[],commandId:string){
  return readQuestions(events,commandId).filter(q=>q.answerRecordSeq===undefined);
}

/** A real question blocks only the affected handoff; it is not a failed tool. */
export class DecisionWait extends Error {
  readonly phase:string;
  readonly questionIds:readonly string[];
  readonly partial?:StepValue;
  constructor(phase:string,questionIds:readonly string[],partial?:StepValue){
    super(phase+'仍需用户决定');this.name='DecisionWait';this.phase=phase;this.questionIds=questionIds;this.partial=partial;
  }
}
export function questionsBlockingWait(events:readonly SessionEvent[],commandId:string,waitingFor?:readonly string[]){
  const pending=pendingQuestions(events,commandId);
  return waitingFor?pending.filter(q=>waitingFor.includes(q.id)):pending;
}
export function handoffQuestions(events:readonly SessionEvent[],commandId:string,role:Question['role'],order:number,requiredOutputMissing=false){
  return readQuestions(events,commandId).filter(q=>q.role===role&&q.phase<=order&&(requiredOutputMissing||q.blocksHandoff!==false));
}