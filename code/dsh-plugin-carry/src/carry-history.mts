import type { Agent } from '@deepseek-ai/dsh-agent';
import type { Context } from '@deepseek-ai/cordis';
import type { ToolRegistrationOptions } from '@deepseek-ai/dsh-tools';
import type { CarryCommand, OriginSession } from './types.mts';
import { readCarryEntries } from './carry-view.mts';

const scanSize = 512;
const pageSize = 20;

export function readCarryMessages(origin: OriginSession, before: number, limit = pageSize) {
  const messages: Array<{ seq: number; text: string }> = [];

  // 从 DSH 原会话向前按区间读取，最多收集一页加一条，用于判断是否还有前文。
  for (let end = before; end > 0 && messages.length <= limit;) {
    const start = Math.max(0, end - scanSize);
    for (const event of origin.events(start, end).toReversed()) {
      if (event.type !== 'command/run' || event.data.name !== 'carry' ||
          event.data.source.kind !== 'user' || typeof event.data.args !== 'string') continue;
      messages.push({ seq: event.seq, text: event.data.args });
      if (messages.length > limit) break;
    }
    end = start;
  }

  const page = messages.slice(0, limit);
  const nextBefore = messages.length > limit ? page.at(-1)?.seq : undefined;
  return { messages: page.reverse(), nextBefore };
}

export function readAssistantHistory(origin:OriginSession,before:number,limit=pageSize){
  const messages:Array<{seq:number;role:'user'|'assistant';text:string;attachmentTypes?:string[]}>=[];
  for(let end=before;end>0&&messages.length<=limit;){
    const start=Math.max(0,end-scanSize);
    for(const event of origin.events(start,end).toReversed()){
      if(event.type==='user/message'&&event.data.source.kind==='user'){
        messages.push({seq:event.seq,role:'user',text:event.data.content.flatMap(b=>b.type==='text'?[b.text]:[]).join('\n'),attachmentTypes:event.data.content.filter(b=>b.type!=='text').map(b=>b.type)});
      }else if(event.type==='assistant/message'){
        const text=event.data.message.content.flatMap(b=>b.type==='text'?[b.text]:[]).join('\n');
        if(text)messages.push({seq:event.seq,role:'assistant',text});
      }else if(event.type==='command/run'&&event.data.name==='carry'&&event.data.source.kind==='user'){
        messages.push({seq:event.seq,role:'user',text:event.data.args??''});
      }
      if(messages.length>limit)break;
    }
    end=start;
  }
  const page=messages.slice(0,limit);
  return {messages:page.reverse(),nextBefore:messages.length>limit?page[0]?.seq:undefined};
}

export function registerCognitionHistory(ctx: Context, command: CarryCommand, injectRecent = true,
  available?:()=>boolean,registration?:ToolRegistrationOptions,agent?:Agent) {
  const { origin, commandSeq } = command;
  ctx.systemPrompt.context({
    name: 'carry-origin', order: ctx.systemPrompt.getContextOrder('SUBAGENT_DELEGATION') + 1,
    required: true, interpolate: false,
    text: available ? ()=>available()?'原助手会话 ID：'+origin.id+'\n本次委托 ID：'+command.commandId+'；原始用户事件：'+commandSeq:'' :
      '原助手会话 ID：' + origin.id + '\n本次委托 ID：' + command.commandId + '；原始用户事件：' + commandSeq,
  });
  const [latest] = injectRecent ? readCarryMessages(origin, commandSeq, 1).messages : [];
  if (latest) {
    const anchor = origin.events(latest.seq, latest.seq + 1)[0];
    const previous = anchor?.type === 'command/run'
      ? readCarryEntries(origin.events(latest.seq, commandSeq))[anchor.data.commandId]
      : undefined;
    const reply = previous?.status === 'completed' ? previous.text : '';
    // 使用 DSH 原生请求上下文，保留原有 system prompt 和准备消息正文。
    const recent='最近一次 Carry 用户消息\n'+latest.text+(reply?'\n\n助手交付\n'+reply:previous?'\n\n委托状态：'+previous.status+'；阶段：'+previous.phase:'');
    ctx.systemPrompt.context({
      name: 'carry-recent-request',
      order: ctx.systemPrompt.getContextOrder('SUBAGENT_DELEGATION') + 1,
      required: true,
      interpolate: false,
      text: available?()=>available()?recent:'':recent,
    });
  }

  // 宿主已提供会话查询时，直接使用原生工具。
  if (ctx.tools.get?.('session_event_read', agent) && ctx.tools.get?.('session_event_search', agent)) return;
  // 兼容未安装原生查询工具的 Agent 预设。
  ctx.tools.register({
    name: 'carry_history',
    description: command.instruction!==undefined?'按页读取当前委托之前原助手的实际用户消息及助手回复。包含原事件序号及附件类型；原始附件按实际资料入口回查。省略 before 从最近前文开始，继续读取传 nextBefore。':'按页读取当前委托之前、同一会话中的 Carry 用户原话。省略 before 从最近的历史开始，继续读取时传入上一页的 nextBefore。',
    parameters: {
      type: 'object', properties: { before: { type: 'integer', minimum: 0 } }, additionalProperties: false,
    },
    output: {
      schema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
      render(_args, result) {
        if (result && typeof result === 'object' && 'text' in result && typeof result.text === 'string') {
          return [{ type: 'text', text: result.text }];
        }
        throw new Error('Carry 历史读取结果缺少正文');
      },
    },
    async execute(args, execution) {
      execution.signal.throwIfAborted();
      const before = args && typeof args === 'object' && 'before' in args ? args.before : undefined;
      const boundary = typeof before === 'number' ? Math.min(commandSeq, before) : commandSeq;
      return { text: JSON.stringify(command.instruction!==undefined?readAssistantHistory(origin,boundary):readCarryMessages(origin, boundary)) };
    },
  }, registration);
}
