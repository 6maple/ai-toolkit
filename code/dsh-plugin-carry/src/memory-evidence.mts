import type { Agent } from '@deepseek-ai/dsh-agent';
import type { Context } from '@deepseek-ai/cordis';
import { pluginRecordOf,type SessionEvent } from '@deepseek-ai/dsh-session';
import type { MemoryBatch,MemorySource } from './memory-materials.mts';

/** Only the actual sources and cutoffs chosen by the host may be read. */
export function evidenceRanges(batch:MemoryBatch,sources:readonly MemorySource[]){
  const bounds=new Map<string,number>();
  const add=(id:string,seq:number)=>{
    if(!Number.isSafeInteger(seq)||seq<0)throw new Error('原始证据范围无效');
    bounds.set(id,Math.max(bounds.get(id)??0,seq));
  };
  for(const [id,p] of Object.entries(batch.positions))add(id,p.seq);
  for(const r of batch.ranges)add(r.sessionId,r.beforeSeq);
  const byId=new Map(sources.map(s=>[s.id,s]));
  if(byId.size!==sources.length)throw new Error('原始证据来源重复');
  return [...bounds].map(([id,beforeSeq])=>{
    const source=byId.get(id);
    if(!source||source.events.length<beforeSeq)throw new Error('原始证据不可取得：'+id);
    return {source,beforeSeq};
  }).filter(({source,beforeSeq})=>beforeSeq>source.inheritedEventCount);
}
export function isWorkEvent(event:SessionEvent){
  if(['user/message','assistant/message','turn/start','turn/end','tool/call','tool/result','assistant/attempt','tool/code-dispatch','command/run','command/result'].includes(event.type))return true;
  const record=pluginRecordOf(event);
  return !!record&&['plugin:carry/view','plugin:carry/question','plugin:carry/correction','plugin:carry/task-origin'].includes(record.type);
}

/** Reuse native query for sources it can actually reach. Only expose missing
 * source reads on the maintenance agent, never on the original/work agent. */
export function registerMemoryEvidence(ctx:Context,agent:Agent,batch:MemoryBatch,sources:readonly MemorySource[],phase:()=>number,signal:AbortSignal){
  // executable() excludes unavailable, conditional and restricted definitions.
  const native=!!ctx.tools.executable?.('session_event_read',agent);
  const cwd=agent.session.header.cwd;
  const missing=evidenceRanges(batch,sources).filter(({source})=>!native||cwd===undefined||source.cwd!==cwd);
  if(!missing.length)return {dispose:()=>{},guidance:''};
  const allowed=new Map(missing.map(row=>[row.source.id,row]));
  let active=true;
  const when=({agent:caller}:{agent?:Agent})=>active&&caller===agent&&phase()>=1&&phase()<=3&&!signal.aborted;
  const off=ctx.tools.register({
    name:'carry_memory_read',
    description:'回查本批记忆材料中原生会话查询无法覆盖的实际原始事件。按材料中的会话编号、事件位置读取，较长正文按返回的下一偏移继续读取。附件返回原始引用，附件内容未读取时须保留这一证据缺口。',
    parameters:{type:'object',properties:{
      sessionId:{type:'string',description:'工作材料中的实际会话编号'},
      seq:{type:'integer',minimum:0,description:'实际事件位置'},
      offset:{type:'integer',minimum:0,description:'正文读取偏移，首次省略；继续读取使用返回的下一偏移'},
    },required:['sessionId','seq'],additionalProperties:false},
    output:{schema:{type:'object',properties:{text:{type:'string'}},required:['text']},
      render(_args,value){if(!value||typeof value!=='object'||!('text' in value)||typeof value.text!=='string')throw new Error('原始证据结果无效');return [{type:'text',text:value.text}];}},
    async execute(args,exec){
      exec.signal.throwIfAborted();signal.throwIfAborted();
      if(!when({agent:exec.agent}))throw new Error('当前调用不能读取本批原始证据');
      if(!args||typeof args!=='object'||!('sessionId' in args)||typeof args.sessionId!=='string'||!('seq' in args)||typeof args.seq!=='number'||!Number.isSafeInteger(args.seq))throw new Error('请提供实际会话及事件位置');
      const row=allowed.get(args.sessionId),seq=args.seq;
      if(!row||seq<row.source.inheritedEventCount||seq>=row.beforeSeq)throw new Error('事件不属于本批可回查的实际来源范围');
      const event=row.source.events[seq];
      if(!event||event.seq!==seq||!isWorkEvent(event))throw new Error('该位置没有可回查的实际工作事件');
      const raw=JSON.stringify(event,null,2);
      const offset='offset' in args?args.offset:0;
      if(typeof offset!=='number'||!Number.isSafeInteger(offset)||offset<0||offset>=raw.length)throw new Error('原始证据读取偏移无效');
      if(offset>0&&/[\uDC00-\uDFFF]/u.test(raw[offset]))throw new Error('请使用上一页给出的下一偏移');
      let end=Math.min(raw.length,offset+12000);
      if(end<raw.length&&/[\uD800-\uDBFF]/u.test(raw[end-1]))end--;
      const next=end<raw.length?'；下一偏移 '+end:'；已读到该事件末尾';
      return {text:'会话 '+args.sessionId+' · 事件 '+seq+' · 正文 '+offset+'–'+end+' / '+raw.length+next+'\n'+raw.slice(offset,end)};
    },
  },{when});
  return {dispose(){active=false;off();},guidance:'以下材料来源无法使用原生会话查询直接回查，请使用 carry_memory_read 按实际事件位置读取：\n'+
    missing.map(({source,beforeSeq})=>source.id+'（事件 '+source.inheritedEventCount+' 至 '+(beforeSeq-1)+'）').join('\n')+
    '\n其余来源使用原生 session_event_read。未能取得必要证据时保留具体缺口，不能据此推定事实。'};
}
