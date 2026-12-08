import type { AssistantEvent, CarryRequest, CommandIdentity, DialogueMessage, OriginSession, SessionEvent, SharedValue, TextBlock, WorkflowStep } from './types.mts';

export const historyLimits = { events: 512, messages: 12, characters: 8000 };

function publicText(content: readonly { type: string; text?: unknown }[] | undefined): string {
  return (content ?? [])
    .flatMap(block => block.type === 'text' && typeof block.text === 'string' ? [block.text] : [])
    .join('\n\n');
}

export function finalAssistantText(event: SessionEvent | undefined): string {
  if (event?.type !== 'assistant/message' || event.data.interrupted) return '';
  return publicText(event.data.message.content);
}

function collectRecent(session: OriginSession, boundary: number, limits: typeof historyLimits) {
  const fromSeq = Math.max(0, boundary - limits.events);
  const visible: DialogueMessage[] = [];
  const commandRuns = new Set<string>();
  let turn: { number: number; human: boolean; lastStep?: number; assistant?: AssistantEvent } | undefined;

  const add = (role: DialogueMessage['role'], text: string, seq: number) => {
    if (text.trim()) visible.push({ role, text, source: { sessionId: session.id, seq } });
  };

  // 扫描原命令之前的日志区间，从事件中筛选公开对话。
  for (const event of session.events(fromSeq, boundary)) {
    const { seq, type, data } = event;
    switch (type) {
      case 'turn/start':
        turn = { number: data.turn, human: false, lastStep: undefined, assistant: undefined };
        break;
      case 'user/message':
        if (data.source.kind === 'user') {
          if (turn) turn.human = true;
          add('user', publicText(data.content), seq);
        }
        break;
      case 'step/end':
        if (turn?.number === data.turn) turn.lastStep = data.step;
        break;
      case 'assistant/message':
        if (turn?.number === data.turn) turn.assistant = event;
        break;
      case 'turn/end':
        if (turn?.number === data.turn) {
          if (turn.human && data.reason.kind === 'completed' && turn.assistant &&
              turn.assistant.data.step === turn.lastStep) {
            add('assistant', finalAssistantText(turn.assistant), turn.assistant.seq);
          }
          turn = undefined;
        }
        break;
      case 'command/run':
        if (data.name === 'carry' && data.source.kind === 'user' && typeof data.args === 'string') {
          commandRuns.add(data.commandId);
          add('user', data.args, seq);
        }
        break;
      case 'command/done':
        if (commandRuns.has(data.commandId) && data.kind === 'success' && typeof data.text === 'string') {
          add('assistant', data.text, seq);
        }
        break;
    }
  }
  visible.sort((a, b) => a.source.seq - b.source.seq);

  const selected = [];
  let remaining = limits.characters;
  for (const item of visible.toReversed()) {
    const length = Array.from(item.text).length;
    if (selected.length >= limits.messages) break;
    if (length > remaining) continue;
    selected.push(item);
    remaining -= length;
  }
  return {
    history: selected.reverse(),
    window: { fromSeq, beforeSeq: boundary, omitted: fromSeq > 0 || selected.length < visible.length },
  };
}

export function captureRequest(command: CommandIdentity, session: OriginSession, limits = historyLimits): CarryRequest {
  if (session.id !== command.sessionId) throw new Error('original session mismatch');
  if (typeof command.rawInput !== 'string' || !command.rawInput.trim()) throw new Error('empty /carry request');
  if (command.attachments?.length) throw new Error('/carry validation accepts text only');

  // 按 DSH 日志序号回查原命令，再核对命令 ID 和原话。
  const anchor = session.eventAt(command.commandSeq);
  if (anchor?.type !== 'command/run' || anchor.data.commandId !== command.commandId ||
      anchor.data.name !== 'carry' || anchor.data.source.kind !== 'user' ||
      anchor.data.args !== command.rawInput) {
    throw new Error('missing or mismatched /carry command record');
  }

  return {
    message: { role: 'user', text: command.rawInput, source: { sessionId: session.id, seq: anchor.seq } },
    ...collectRecent(session, anchor.seq, limits),
    workspace: session.cwd ?? null,
  };
}

export function buildStepMessage(step: WorkflowStep, values: ReadonlyMap<string, SharedValue>): TextBlock[] {
  const content: TextBlock[] = [{ type: 'text', text: step.promptText }];
  for (const name of step.input) {
    if (!values.has(name)) throw new Error('missing input: ' + name);
    content.push({ type: 'text', text: '[' + name + ']\n' + JSON.stringify(values.get(name), null, 2) });
  }
  return content;
}
