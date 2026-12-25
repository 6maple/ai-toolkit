import type { ToolDefinition } from '@deepseek-ai/dsh-tools';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { Context } from '@deepseek-ai/cordis';
import type { UserMessage, ContentBlock } from '@deepseek-ai/dsh-llm';
import type { SessionEvent, SessionSeq } from '@deepseek-ai/dsh-session';
import { isOriginalAssistant } from './work-role.mts';
import type { CommandResult } from '@deepseek-ai/dsh-commands';
import type { CarryCommand } from './types.mts';
import type { Entry, CarryLogWriter } from './carry-view.mts';
import { registerAssistantMemory } from './memory-store.mts';
import { readCorrections } from './corrections.mts';

type Source = { seq: SessionSeq; text: string; attachments: ContentBlock[] };
type Claim = { turn: number; ids: Set<string> };

/**
 * 普通会话入口：仅注入 Carry 长期记忆读取入口（registerAssistantMemory）与维护工具（carry_remember）。
 * 不向普通会话注入 carry_delegate、carry-assistant 角色提示或 userFacingExpression，
 * Carry 工作流仅由用户显式执行 /carry 触发。
 */
export function createAssistantIngress(options: {
  ctx: Context;
  enabled?: boolean;
  memoryRoot?: string;
  signal: AbortSignal;
  readEntries(agent: Agent): Record<string, Entry>;
  persist(command: CarryCommand): Promise<void>;
  submit(command: CarryCommand): CommandResult | Promise<CommandResult>;
  registerSource?(agent: Agent): Promise<void>;
  remember(agent: Agent, key: string, text: string, note?: string): Promise<{ id: string; state: string; report?: string | null }>;
  writeRecord: CarryLogWriter;
  notifyCorrection?(agent: Agent, entry: Entry, row: ReturnType<typeof readCorrections>[number], signal: AbortSignal): void | string | Promise<void | string>;
  cancelInactive?(agent: Agent, commandId: string, sourceSeq: number, signal: AbortSignal, callId?: string): Promise<string>;
}) {
  const { ctx, signal } = options;
  const active = new Map<Agent, Claim>();
  const scopes = new Map<Agent, Array<() => void>>();
  const eligible = (agent: Agent) => options.enabled !== false && isOriginalAssistant(agent.session);
  const registeredSources = new WeakSet<Agent>();

  function claim({ agent, message, turn }: { agent: Agent; message: UserMessage; turn: number }) {
    if (!scopes.has(agent) || !eligible(agent) || message.source.kind !== 'user') return;
    let current = active.get(agent);
    if (!current || current.turn !== turn) { current = { turn, ids: new Set() }; active.set(agent, current); }
    current.ids.add(message.id);
  }

  function observe(session: Agent['session'], event: SessionEvent) {
    const agent = ctx.agents.get(session.id);
    if (!agent) return;
    if (event.type === 'user/message' && event.data.source.kind === 'user' && options.registerSource && eligible(agent) && active.get(agent)?.ids.has(event.data.id) && !registeredSources.has(agent)) {
      // A real new user interaction admits this conversation, not merely opening an old session.
      registeredSources.add(agent);
      void options.registerSource(agent).catch(error => { registeredSources.delete(agent); ctx.logger?.warn('Carry 记忆来源登记失败：' + String(error)); });
    }
    if (event.type === 'turn/end' && active.get(agent)?.turn === event.data.turn) active.delete(agent);
  }

  function source(agent: Agent, requested: unknown): Source {
    const current = active.get(agent);
    if (!current || !eligible(agent) || ctx.agents.get(agent.id) !== agent) throw new Error('当前没有可绑定的实际用户消息');
    const events = agent.session.snapshotEvents();
    const found = events.filter(e => e.type === 'user/message' && e.seq >= agent.session.inheritedEventCount && e.data.source.kind === 'user' && current.ids.has(e.data.id));
    const choices = found.map(e => ({ seq: e.seq, text: e.type === 'user/message' ? e.data.content.flatMap(b => b.type === 'text' ? [b.text] : []).join('\n') : '' }));
    if (requested === undefined && found.length !== 1) throw new Error('请选择本次动作对应的原始用户消息 sourceSeq：' + JSON.stringify(choices));
    const match = requested === undefined ? found[0] : found.find(e => e.seq === requested);
    if (match?.type !== 'user/message') throw new Error('所选原话不属于本轮实际用户消息');
    return { seq: match.seq, text: match.data.content.flatMap(b => b.type === 'text' ? [b.text] : []).join('\n'), attachments: match.data.content.filter(b => b.type !== 'text') };
  }

  function verify(agent: Agent, caller: Agent | undefined) {
    signal.throwIfAborted();
    if (caller !== agent || !eligible(agent) || !active.has(agent) || ctx.agents.get(agent.id) !== agent) throw new Error('当前工具调用不属于适用的原助手用户轮');
  }

  const sourceParam = { type: 'integer', minimum: 0 };
  const output: ToolDefinition['output'] = {
    schema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
    render(_args: unknown, value: unknown) {
      if (value && typeof value === 'object' && 'text' in value && typeof value.text === 'string') return [{ type: 'text' as const, text: value.text }];
      throw new Error('缺少实际结果');
    },
  };

  async function attach(agent: Agent) {
    if (!eligible(agent) || scopes.has(agent)) return;
    const off: Array<() => void> = [];
    scopes.set(agent, off);
    try {
      off.push(await registerAssistantMemory(agent, options.memoryRoot, signal));
      off.push(agent.ctx.tools.register({
        name: 'carry_remember',
        description: '提交长期记忆。用户明确要求时提交对应原话；主动发现长期有效认识时填写 note，说明对象、依据、结论及适用条件。排队并不等于已保存。sourceSeq 仅在多条原始消息时指定。',
        parameters: { type: 'object', properties: { sourceSeq: sourceParam, note: { type: 'string', minLength: 1 } }, additionalProperties: false },
        output,
        async execute(args, exec) {
          exec.signal.throwIfAborted(); verify(agent, exec.agent);
          const raw = source(agent, args && typeof args === 'object' && 'sourceSeq' in args ? args.sourceSeq : undefined);
          const note = args && typeof args === 'object' && 'note' in args ? args.note : undefined;
          if (note !== undefined && (typeof note !== 'string' || !note.trim())) throw Error('缺少有效的主动记忆认识');
          const result = await options.remember(agent, JSON.stringify([agent.id, raw.seq]), raw.text, note);
          return { text: '记忆请求 ' + result.id + '；实际状态：' + result.state + (result.report ? '\n实际维护报告：' + result.report : '') };
        },
      }));
    } catch (error) { detach(agent); throw error; }
  }

  function detach(agent: Agent) {
    active.delete(agent);
    const off = scopes.get(agent);
    scopes.delete(agent);
    for (const dispose of off?.reverse() ?? []) dispose();
  }

  return { attach, detach, claim, observe, close() { for (const agent of [...scopes.keys()]) detach(agent); } };
}