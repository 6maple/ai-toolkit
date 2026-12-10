import type { ToolDefinition } from '@deepseek-ai/dsh-tools';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { Context } from '@deepseek-ai/cordis';
import type { UserMessage, ContentBlock } from '@deepseek-ai/dsh-llm';
import type { SessionEvent, SessionSeq } from '@deepseek-ai/dsh-session';
import { isOriginalAssistant } from './work-role.mts';
import type { CommandInvocation, CommandResult } from '@deepseek-ai/dsh-commands';
import type { CarryCommand } from './types.mts';
import type { Entry,CarryLogWriter } from './carry-view.mts';
import { bindCommand } from './command.mts';
import { registerCarryTasks } from './carry-tasks.mts';
import { registerAssistantMemory } from './memory-store.mts';
import { userFacingExpression } from './work-methods.mts';
import { admitCorrection,type Correction,readCorrections } from './corrections.mts';

type Source = {seq:SessionSeq;text:string;attachments:ContentBlock[]};
type Claim = {turn:number;ids:Set<string>};
export const assistantRole = `## Carry 助手职责

结合当前消息、相关前文和适用记忆，理解用户希望你承担的工作。能够有依据地确认简单的交流、追问及已有结果的解释，直接处理。无法有依据地确认简单，且确实需要持续专业调查、设计、执行或检视的委托，调用 carry_delegate，说明目标、相关背景及用户已明确的决定、条件和授权。原话与附件由程序关联；需要承接已结束委托时关联原委托。受理回执不是最终交付。

用户询问进展、结果、续作或任务有待决定的问题时，使用 carry_tasks 取得实际记录，按需回查完整结果或问题。向用户说明完整待决定问题及依据，等待用户答复；收到对应答复时使用 carry_correct 并指定问题编号。用户纠正已有未完成工作时，先据任务记录确定对象和影响范围，仍不能确定才询问用户，再用 carry_correct 传递实际纠正。用户明确要求停止运行中的工作时，确定对应实际任务并使用宿主停止能力；明确要求取消已等待决定或中断的委托时使用 carry_cancel。根据实际状态和已发生的操作报告结果。

按记忆入口读取并落实适用的长期要求。用户明确要求保存、修订或遗忘长期记忆时，调用 carry_remember 提交对应原始消息；工作中确认对未来会话有重要价值的认识时，主动提交 note，说明依据及适用条件；新的有效要求立即用于当前工作，实际保存完成后才报告已保存。`;

export function createAssistantIngress(options:{
  ctx:Context;enabled?:boolean;memoryRoot?:string;signal:AbortSignal;
  readEntries(agent:Agent):Record<string,Entry>;
  persist(command:CarryCommand):Promise<void>;
  submit(command:CarryCommand):CommandResult|Promise<CommandResult>;
  registerSource?(agent:Agent):Promise<void>;
  remember(agent:Agent,key:string,text:string,note?:string):Promise<{id:string;state:string;report?:string|null}>;
  memorySubmitted(owner:string,seq:number):boolean;
  writeRecord:CarryLogWriter;
  notifyCorrection?(agent:Agent,entry:Entry,row:ReturnType<typeof readCorrections>[number],signal:AbortSignal):void|string|Promise<void|string>;
  cancelInactive?(agent:Agent,commandId:string,sourceSeq:number,signal:AbortSignal,callId?:string):Promise<string>;
}){
  const {ctx,signal}=options;
  const active=new Map<Agent,Claim>();
  const scopes=new Map<Agent,Array<()=>void>>();
  const admissions=new Map<string,{instruction:string;relatedTo?:string;promise:Promise<CommandResult>}>();
  const eligible=(agent:Agent)=>options.enabled!==false&&isOriginalAssistant(agent.session);
  const registeredSources=new WeakSet<Agent>();
  function claim({agent,message,turn}:{agent:Agent;message:UserMessage;turn:number}){
    if(!scopes.has(agent)||!eligible(agent)||message.source.kind!=='user')return;
    let current=active.get(agent);
    if(!current||current.turn!==turn){current={turn,ids:new Set()};active.set(agent,current);}
    current.ids.add(message.id);
  }
  function observe(session:Agent['session'],event:SessionEvent){
    const agent=ctx.agents.get(session.id);
    if(!agent)return;
    if(event.type==='user/message'&&event.data.source.kind==='user'&&options.registerSource&&eligible(agent)&&active.get(agent)?.ids.has(event.data.id)&&!registeredSources.has(agent)){
      // A real new user interaction admits this conversation, not merely opening an old session.
      registeredSources.add(agent);
      void options.registerSource(agent).catch(error=>{registeredSources.delete(agent);ctx.logger?.warn('Carry 记忆来源登记失败：'+String(error));});
    }
    if(event.type==='turn/end'&&active.get(agent)?.turn===event.data.turn)active.delete(agent);
  }
  function source(agent:Agent,requested:unknown):Source{
    const current=active.get(agent);
    if(!current||!eligible(agent)||ctx.agents.get(agent.id)!==agent)throw new Error('当前没有可绑定的实际用户消息');
    const events=agent.session.snapshotEvents();
    const found=events.filter(e=>e.type==='user/message'&&e.seq>=agent.session.inheritedEventCount&&e.data.source.kind==='user'&&current.ids.has(e.data.id));
    const choices=found.map(e=>({seq:e.seq,text:e.type==='user/message'?e.data.content.flatMap(b=>b.type==='text'?[b.text]:[]).join('\n'):''}));
    if(requested===undefined&&found.length!==1)throw new Error('请选择本次动作对应的原始用户消息 sourceSeq：'+JSON.stringify(choices));
    const match=requested===undefined?found[0]:found.find(e=>e.seq===requested);
    if(match?.type!=='user/message')throw new Error('所选原话不属于本轮实际用户消息');
    return {seq:match.seq,text:match.data.content.flatMap(b=>b.type==='text'?[b.text]:[]).join('\n'),attachments:match.data.content.filter(b=>b.type!=='text')};
  }
  function verify(agent:Agent,caller:Agent|undefined){
    signal.throwIfAborted();
    if(caller!==agent||!eligible(agent)||!active.has(agent)||ctx.agents.get(agent.id)!==agent)throw new Error('当前工具调用不属于适用的原助手用户轮');
  }
  const sourceParam={type:'integer',minimum:0};
  const output:ToolDefinition["output"]={schema:{type:'object',properties:{text:{type:'string'}},required:['text']},render(_args:unknown,value:unknown){
    if(value&&typeof value==='object'&&'text' in value&&typeof value.text==='string')return [{type:'text' as const,text:value.text}];
    throw new Error('缺少实际结果');
  }};
  async function attach(agent:Agent){
    if(!eligible(agent)||scopes.has(agent))return;
    const off:Array<()=>void>=[];scopes.set(agent,off);
    try{
      off.push(await registerAssistantMemory(agent,options.memoryRoot,signal));
      off.push(agent.ctx.systemPrompt.section({name:'carry-assistant',order:80,interpolate:false,text:assistantRole+'\n\n'+userFacingExpression}));
      const when=({agent:caller}:{agent:Agent})=>caller===agent&&eligible(agent)&&active.has(agent);
      // The claimed message may not be in the durable log until the first model
      // request enters. Keep the action discoverable for such a message.
      const pendingSource=(done:(seq:number)=>boolean)=>{
        const claim=active.get(agent);
        if(!claim)return false;
        const events=agent.session.snapshotEvents();
        return [...claim.ids].some(id=>{
          const event=events.find(e=>e.type==='user/message'&&e.data.id===id);
          return !event||!done(event.seq);
        });
      };
      off.push(agent.ctx.tools.register({
        name:'carry_delegate',description:'将需要持续专业工作的用户委托交给 Carry，返回真实受理状态。instruction 是工作说明；relatedTo 可关联已有委托。sourceSeq 仅在本轮有多条原始用户消息时选择对应消息。',
        parameters:{type:'object',properties:{instruction:{type:'string'},relatedTo:{type:'string'},sourceSeq:sourceParam},required:['instruction'],additionalProperties:false},
        output,
        async execute(args,exec){
          exec.signal.throwIfAborted();verify(agent,exec.agent);
          if(!args||typeof args!=='object'||!('instruction' in args)||typeof args.instruction!=='string'||!args.instruction.trim())throw new Error('缺少实际工作说明');
          const raw=source(agent,'sourceSeq' in args?args.sourceSeq:undefined);
          if(!raw.text.trim()&&!raw.attachments.length)throw new Error('原始用户消息没有正文或附件');
          const relatedTo='relatedTo' in args&&typeof args.relatedTo==='string'?args.relatedTo:undefined;
          const entries=options.readEntries(agent);
          if(relatedTo&&!Object.hasOwn(entries,relatedTo))throw new Error('关联委托不属于本助手');
          const id=('carry-user-'+raw.seq) as CommandInvocation['commandId'];
          const key=JSON.stringify([agent.id,id]);
          let pending=admissions.get(key);
          const instruction=args.instruction;
          if(pending&&(pending.instruction!==instruction||pending.relatedTo!==relatedTo))
            throw new Error('本条原始消息正在受理，工作说明或关联不同');
          if(!pending){
            const promise=(async():Promise<CommandResult>=>{
              const existing=options.readEntries(agent)[id];
              if(existing?.request){
                if(existing.request.instruction!==instruction||existing.request.relatedTo!==relatedTo)throw new Error('原始消息已受理，工作说明或关联不同；读取已有委托后使用真实纠正或续作入口');
                if(existing.status!=='running'||existing.jobId){
                  if(!await ctx.sessions.flush(agent.session))throw new Error('受理记录未确认保存');
                  return {kind:'success',text:'该消息对应的委托已受理：'+id+'；状态：'+existing.status};
                }
              }
              const command=bindCommand(agent,exec.signal,{commandSeq:raw.seq,commandId:id,rawInput:raw.text,attachments:raw.attachments,instruction,relatedTo,sourceCallId:exec.callId});
              await options.persist(command);
              const result=await options.submit(command);
              if(result.kind==='success'&&!await ctx.sessions.flush(agent.session))throw new Error('委托已提交，但受理记录未确认保存');
              return result;
            })();
            pending={instruction,relatedTo,promise};
            admissions.set(key,pending);
          }
          try{const result=await pending.promise;if(result.kind!=='success')throw new Error(result.text??'委托未受理');return {text:result.text??'已受理 '+id};}
          finally{if(admissions.get(key)===pending)admissions.delete(key);}
        }
      },{when:context=>when(context)&&pendingSource(seq=>!!options.readEntries(agent)['carry-user-'+seq]?.jobId)}));
      off.push(agent.ctx.tools.register({
        name:'carry_remember',description:'提交长期记忆。用户明确要求时提交对应原话；主动发现长期有效认识时填写 note，说明对象、依据、结论及适用条件。排队并不等于已保存。sourceSeq 仅在多条原始消息时指定。',
        parameters:{type:'object',properties:{sourceSeq:sourceParam,note:{type:'string',minLength:1}},additionalProperties:false},output,
        async execute(args,exec){
          exec.signal.throwIfAborted();verify(agent,exec.agent);
          const raw=source(agent,args&&typeof args==='object'&&'sourceSeq' in args?args.sourceSeq:undefined);
          const note=args&&typeof args==='object'&&'note' in args?args.note:undefined;
          if(note!==undefined&&(typeof note!=='string'||!note.trim()))throw Error('缺少有效的主动记忆认识');
          const result=await options.remember(agent,JSON.stringify([agent.id,raw.seq]),raw.text,note);
          return {text:'记忆请求 '+result.id+'；实际状态：'+result.state+(result.report?'\n实际维护报告：'+result.report:'')};
        }
      },{when:context=>when(context)&&pendingSource(seq=>options.registerSource?options.memorySubmitted(agent.id,seq):false)}));
      off.push(agent.ctx.tools.register({
        name:'carry_correct',
        description:'保存并传递用户对已有工作任务的实际答复或纠正。commandId 来自本助手任务记录；回答待决定问题时指定 questionId，程序按实际提问任务关联答复；其他纠正指定 target。已结束委托的返工使用关联续作。sourceSeq 仅在多条原话时选择。',
        parameters:{type:'object',properties:{commandId:{type:'string'},target:{type:'string',enum:['all','cognition','execution']},questionId:{type:'string'},sourceSeq:sourceParam},required:['commandId'],additionalProperties:false},output,
        async execute(args,exec){
          exec.signal.throwIfAborted();verify(agent,exec.agent);
          if(!args||typeof args!=='object'||!('commandId' in args)||typeof args.commandId!=='string')throw new Error('请选择实际委托');
          const target='target' in args?args.target:undefined;
          if(target!==undefined&&target!=='all'&&target!=='cognition'&&target!=='execution')throw new Error('纠正范围无效');
          const questionId='questionId' in args&&typeof args.questionId==='string'&&args.questionId.trim()?args.questionId:undefined;
          if(!target&&!questionId)throw new Error('请选择实际问题或纠正范围');
          const raw=source(agent,'sourceSeq' in args?args.sourceSeq:undefined);
          const entries=options.readEntries(agent);
          if(!Object.hasOwn(entries,args.commandId))throw new Error('没有本助手的可纠正委托');
          const entry=entries[args.commandId];
          const actual=await admitCorrection({agent,entry,sourceSeq:raw.seq,target,questionId,callId:exec.callId,writeRecord:options.writeRecord,flush:()=>ctx.sessions.flush(agent.session)});
          let next='';
          try{next=await options.notifyCorrection?.(agent,entry,actual,exec.signal)??'';}
          catch(error){ctx.logger?.warn('答复或纠正已保存，当前任务通知或恢复未成功：'+String(error));next='已保存，但当前任务恢复或即时通知未成功，请查看任务后继续。';}
          return {text:(questionId?'实际用户答复':'纠正')+'已保存，记录 '+actual.seq+'；实际修正结果仍需核对。'+(next?'\n'+next:'')};
        },
      },{when:context=>when(context)&&Object.values(options.readEntries(agent)).some(e=>e.request&&(e.status==='running'||e.status==='interrupted'||e.status==='stopped'||e.status==='waiting'||e.status==='failed'))}));
      if(options.cancelInactive)off.push(agent.ctx.tools.register({
        name:'carry_cancel',
        description:'用户明确取消本助手已等待决定或已中断的委托时，结束该委托并保留已有实际成果。正在运行的任务使用宿主原生停止能力。commandId 来自任务记录。',
        parameters:{type:'object',properties:{commandId:{type:'string'},sourceSeq:sourceParam},required:['commandId'],additionalProperties:false},output,
        async execute(args,exec){
          exec.signal.throwIfAborted();verify(agent,exec.agent);
          if(!args||typeof args!=='object'||!('commandId' in args)||typeof args.commandId!=='string')throw new Error('请选择实际要取消的委托');
          const raw=source(agent,'sourceSeq' in args?args.sourceSeq:undefined);
          return {text:await options.cancelInactive!(agent,args.commandId,raw.seq,exec.signal,exec.callId)};
        },
      },{when:context=>when(context)&&Object.values(options.readEntries(agent)).some(e=>e.request&&(e.status==='waiting'||e.status==='interrupted'||e.status==='stopped'))}));
      off.push(registerCarryTasks(agent.ctx,undefined,()=>options.readEntries(agent),{when:({agent:caller})=>caller===agent&&eligible(agent)&&active.has(agent)&&Object.keys(options.readEntries(agent)).length>0}));
    }catch(error){detach(agent);throw error;}
  }
  function detach(agent:Agent){active.delete(agent);const off=scopes.get(agent);scopes.delete(agent);for(const dispose of off?.reverse()??[])dispose();}
  return {attach,detach,claim,observe,close(){for(const agent of [...scopes.keys()])detach(agent);}};
}
