import { createAssistantMessageEventStream, type AssistantMessage, type Context } from '@earendil-works/pi-ai';
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { Type } from 'typebox';

function text(content: string | readonly {type: string; text?: string}[]) {
  return typeof content === 'string' ? content : content.map(part => part.type === 'text' ? part.text : '').join('');
}

let call = 0;
let checkedFirstPreparation = false;
const tool = (name: string, args: Record<string, string | number>): AssistantMessage['content'][number] => ({
  type: 'toolCall', id: `fixed_${++call}`, name, arguments: args,
});
const say = (value: string): AssistantMessage['content'][number] => ({type: 'text', text: value});

function systemPrompt(context: Context) {
  return context.messages.filter(message => message.role === 'system')
    .flatMap(message => [text(message.content), ...Object.values(message.sections ?? {})]).join('\n');
}

function hasTool(context: Context, name: string) {
  let active = false;
  for (const message of context.messages) {
    if (message.role !== 'system') continue;
    const tools = message.sections?.tools;
    if (typeof tools === 'string') active = tools.includes(`- ${name}:`);
    else if (text(message.content).includes(`- ${name}:`)) active = true;
    if (message.toolsRemoved?.some(tool => tool.name === name)) active = false;
    if (message.toolsAdded?.some(tool => tool.name === name)) active = true;
  }
  return active;
}

function assertTool(context: Context, name: string, expected: boolean) {
  if (hasTool(context, name) !== expected) {
    throw new Error(`工具暴露不符合阶段要求：${name}，预期 ${expected ? '可见' : '隐藏'}`);
  }
}

function reply(context: Context) {
  const last = context.messages.at(-1);
  const user = context.messages.findLast(message => message.role === 'user');
  const currentUser = context.messages.findLastIndex(message => message.role === 'user');
  const currentResults = context.messages.slice(currentUser + 1).filter(message => message.role === 'toolResult');
  const prompt = user ? text(user.content) : '';
  const origin = prompt.split('## 本轮用户原话\n\n').at(-1) ?? '';
  const prior = context.messages.filter(message => message.role === 'user').map(message => text(message.content)).join('\n');
  const referring = prior.includes('### 用户原话\n\n刚才那个记一下。\n');
  const preference = prior.includes('### 用户原话\n\n记一下：以后都用中文。\n');
  const evidence = context.messages.filter(message => message.role === 'toolResult').map(message => text(message.content)).join('\n');
  const hasReceipt = last?.role === 'toolResult';
  if (prompt.startsWith('先想清楚接下来怎样工作')) {
    if (!checkedFirstPreparation) {
      checkedFirstPreparation = true;
      if (!prior.includes('使用二十四小时制') || !evidence.includes('交接资料原始工具结果')) {
        throw new Error('认知准备没有继承较早的用户决定和父会话工具结果');
      }
      assertTool(context, 'read', true);
      assertTool(context, 'grep', false);
      const earlier = context.messages.find(message =>
        message.role === 'user' && text(message.content).includes('使用二十四小时制'));
      if (earlier?.role !== 'user' || typeof earlier.content === 'string' ||
        !earlier.content.some(block => block.type === 'image')) throw new Error('认知准备漏掉父会话附件');
      if (!systemPrompt(context).includes('Carry SDK 项目指令夹具')) throw new Error('子会话未加载 Pi 项目指令');
      if (prior.includes('我们做个排班确认工具')) throw new Error('C1 提前收到本轮原话');
    }
    assertTool(context, 'tool_search', false);
    assertTool(context, 'carry_ask_user', false);
    assertTool(context, 'carry_remember', false);
    return say('准备成果');
  }
  if (prompt.startsWith('**目标**')) {
    if (origin === '我们做个排班确认工具，先聊方案。') {
      if (user?.role !== 'user' || typeof user.content === 'string' ||
        !user.content.some(block => block.type === 'image')) throw new Error('C2 漏掉本轮附件');
      assertTool(context, 'read', true);
      assertTool(context, 'grep', false);
      if (!evidence.includes('当前阶段新证据')) return tool('read', {path: 'new-evidence.txt'});
      const blocked = currentResults.find(message => text(message.content).includes('父会话禁止读取夹具'));
      if (!blocked && !evidence.includes('受限夹具明文')) return tool('read', {path: 'guarded.txt'});
      if (!blocked?.isError || evidence.includes('受限夹具明文')) throw new Error('子会话绕过父会话读取限制');
      if (!currentResults.some(message => message.toolName === 'find')) return tool('find', {pattern: '*.txt'});
      if (!evidence.includes('父会话覆盖的 find')) throw new Error('子会话没有执行父会话覆盖的 find');
    }
    if (origin.includes('主管换班')) {
      assertTool(context, 'tool_search', true);
      if (!hasTool(context, 'carry_ask_user')) {
        if (evidence.includes('No matching tools found.')) throw new Error('tool_search 未找到 carry_ask_user');
        return tool('tool_search', {query: 'carry_ask_user', limit: 1});
      }
      if (!evidence.includes('只有值班主管')) {
        return tool('carry_ask_user', {question: '谁可以代为换班？'});
      }
      return say('已确认，只有值班主管有权代为换班。');
    }
    if (origin === '刚才那个记一下。') {
      assertTool(context, 'tool_search', true);
      if (evidence.includes('已受理长期记忆请求') || evidence.includes('已保存长期记忆')) {
        return say('认知已形成');
      }
      if (!hasTool(context, 'carry_remember')) {
        if (evidence.includes('No matching tools found.')) throw new Error('tool_search 未找到 carry_remember');
        return tool('tool_search', {query: 'carry_remember', limit: 1});
      }
      return tool('carry_remember', {rawInput: origin});
    }
    return say('认知已形成');
  }
  if (prompt.startsWith('对照用户原话')) {
    assertTool(context, 'tool_search', true);
    const current = context.messages.findLast(message =>
      message.role === 'user' && text(message.content).startsWith('**目标**'));
    if (current?.role === 'user' && text(current.content).includes('我们做个排班确认工具') &&
      !evidence.includes('当前阶段新证据')) throw new Error('C3 无法从自身历史回查 C2 工具结果');
    return say('已检视目前认知');
  }
  if (prompt.startsWith('根据用户原话和核实')) {
    assertTool(context, 'tool_search', true);
    if (origin.includes('只做确认页') && !prior.includes('主管换班')) throw new Error('未收到上一轮纠正');
    if (origin.includes('主管换班') && !evidence.includes('只有值班主管')) throw new Error('漏掉原生提问的答复');
    return say(`认知结果：${origin}${origin.includes('主管换班') ? '；只有值班主管' : ''}`);
  }
  if (hasTool(context, 'carry_run')) {
    if (prompt === '测试未调用入口。') return say('本轮跳过入口的测试响应。');
    const outcome = currentResults.find(message => message.toolName === 'carry_run');
    if (outcome) return say(text(outcome.content));
    assertTool(context, 'read', false);
    return tool('carry_run', {});
  }
  if (prompt.startsWith('## 目标\n\n从本批实际交流')) {
    assertTool(context, 'carry_memory_read', true);
    assertTool(context, 'carry_memory_write', false);
    assertTool(context, 'carry_memory_finish', false);
    if (!hasReceipt) return tool('carry_memory_read', {path: 'global/USER.md'});
    if (preference) return say('已取得跨项目有效的用户偏好');
    if (referring) {
      if (!prompt.includes('用户：只做确认页。')) throw new Error('缺少用户所指的具体前文');
      return say('核对实际交流确认的项目决定');
    }
    if (!/### 用户原话\n\n记一下：站会时间为(九|十)点。\n/u.test(prompt)) throw new Error('没有收到完整记忆原文');
    return say('核对用户的明确长期要求');
  }
  if (prompt.startsWith('## 目标\n\n根据本批形成')) {
    assertTool(context, 'carry_memory_read', true);
    assertTool(context, 'carry_memory_write', true);
    assertTool(context, 'carry_memory_finish', false);
    if (!hasReceipt && preference) return tool('carry_memory_write', {path: 'global/USER.md', text: '以后都用中文。\n'});
    if (!hasReceipt && referring) {
      return tool('carry_memory_write', {path: 'project/topics/schedule.md', text: '排班工具只做确认页。\n'});
    }
    const value = prior.includes('### 用户原话\n\n记一下：站会时间为十点。\n') ? '十点' : '九点';
    if (!hasReceipt) return tool('carry_memory_write', {path: 'project/MEMORY.md', text: `站会时间为${value}。\n`});
    return say('已暂存项目记忆');
  }
  if (prompt.startsWith('## 目标\n\n核对长期记忆')) {
    assertTool(context, 'carry_memory_read', true);
    assertTool(context, 'carry_memory_write', true);
    assertTool(context, 'carry_memory_finish', true);
    if (!evidence.includes('已收到检视结果') && !hasReceipt) {
      const path = preference ? 'global/USER.md' : referring ? 'project/topics/schedule.md' : 'project/MEMORY.md';
      return tool('carry_memory_read', {path});
    }
    if (!evidence.includes('已收到检视结果')) return tool('carry_memory_finish', {status: 'completed', report: '站会时间已核对。'});
    return say('维护已检视');
  }
  if (prompt.startsWith('记一下：')||prompt==='已核实测试经验。') {
    assertTool(context, 'tool_search', true);
    const receipt = currentResults.findLast(message => message.toolName === 'carry_remember');
    if (receipt?.role === 'toolResult' && !receipt.isError) {
      assertTool(context, 'carry_remember', false);
      return say(text(receipt.content));
    }
    if (!hasTool(context, 'carry_remember')) {
      if (evidence.includes('No matching tools found.')) throw new Error('tool_search 未找到 carry_remember');
      return tool('tool_search', {query: 'carry_remember', limit: 1});
    }
    return tool('carry_remember', {rawInput: prompt,...(prompt==='已核实测试经验。'?{note:'测试确认的长期经验'}:{})});
  }
  if (prompt === '站会几点？') {
    if (!systemPrompt(context).includes('站会时间为九点。')) throw new Error('新会话未收到项目记忆');
    if (!hasReceipt) return tool('read', {path: 'facts.md'});
    if (!evidence.includes('实际为十点')) throw new Error('未查到当下事实');
    return say('已核实，最新站会时间为十点。');
  }
  if (prompt === '检查记忆作用域。') {
    const prompt = systemPrompt(context);
    if (!prompt.includes('以后都用中文。') || prompt.includes('站会时间为')) {
      throw new Error('全局记忆或项目记忆作用域不正确');
    }
    return say('全局偏好可用，项目记忆独立。');
  }
  if (prompt === '核查交接资料。') {
    if (!hasReceipt) return tool('read', {path: 'handoff.txt'});
    if (!evidence.includes('交接资料原始工具结果')) throw new Error('原会话未调用 read');
    return say('交接资料已查。');
  }
  return say('普通对话');
}

export default function offline(pi: ExtensionAPI) {
  pi.on('session_start', () => {
    pi.setActiveTools([...new Set([...pi.getActiveTools().filter(name => name !== 'grep'), 'find'])]);
  });
  pi.on('tool_call', event => {
    if (event.toolName === 'read' && event.input.path === 'guarded.txt') {
      return {block: true, reason: '父会话禁止读取夹具'};
    }
  });
  pi.registerTool({
    name: 'find', label: '覆盖 find', description: '用固定结果验证父会话的工具替换。',
    parameters: Type.Object({pattern: Type.String()}),
    async execute() {
      return {content: [{type: 'text', text: '父会话覆盖的 find'}], details: undefined};
    },
  });
  pi.registerProvider('carry-offline', {
    baseUrl: 'http://127.0.0.1:1', apiKey: 'offline-test', api: 'openai-completions',
    models: [{id: 'fixed', name: 'Carry offline test', reasoning: false, input: ['text', 'image'],
      cost: {input: 0, output: 0, cacheRead: 0, cacheWrite: 0}, contextWindow: 65536, maxTokens: 4096}],
    streamSimple(model, context) {
      const stream = createAssistantMessageEventStream();
      const message: AssistantMessage = {role: 'assistant', content: [], api: model.api, provider: model.provider,
        model: model.id, timestamp: Date.now(), stopReason: 'stop',
        usage: {input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
          cost: {input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0}},
      };
      try {
        const result = reply(context);
        message.content.push(result);
        message.stopReason = result.type === 'toolCall' ? 'toolUse' : 'stop';
        stream.push({type: 'start', partial: message});
        if (result.type === 'toolCall') stream.push({type: 'toolcall_end', contentIndex: 0, toolCall: result, partial: message});
        if (result.type === 'text') stream.push({type: 'text_end', contentIndex: 0, content: result.text, partial: message});
        stream.push({type: 'done', reason: message.stopReason, message});
      } catch (error) {
        message.stopReason = 'error';
        message.errorMessage = String(error);
        stream.push({type: 'error', reason: 'error', error: message});
      }
      stream.end();
      return stream;
    },
  });
}
