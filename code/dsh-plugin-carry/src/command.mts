import type { CommandInvocation, CommandResult } from '@deepseek-ai/dsh-commands';
import type { Session, SessionLogOffset, SessionSeq } from '@deepseek-ai/dsh-session';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { CarryCommand, CommandIdentity, SessionEvent } from './types.mts';

export function bindCommand(agent: Agent, signal: AbortSignal, input: Omit<CommandIdentity, 'sessionId'>): CarryCommand {
  const session = agent.session;
  return {
    ...input, sessionId: session.id, parent: agent, signal,
    origin: {
      id: session.id, cwd: session.header.cwd,
      eventAt: seq => session.eventAt(seq),
      events: (from, before) => session.snapshotEvents(from as SessionLogOffset, before as SessionLogOffset),
    },
  };
}

export function makeCommandIngress(
  submit: (command: CarryCommand) => CommandResult | Promise<CommandResult>,
  persist: (command: CarryCommand) => Promise<void> = async () => {},
) {
  const anchors = new Map<string, SessionSeq>();
  const key = (sessionId: string, commandId: string) => JSON.stringify([sessionId, commandId]);

  return {
    observe(session: Session, event: SessionEvent) {
      if (event.type === 'command/run' && event.data.name === 'carry' &&
          event.data.source.kind === 'user') {
        anchors.set(key(session.id, event.data.commandId), event.seq);
      }
      if (event.type === 'command/done') anchors.delete(key(session.id, event.data.commandId));
    },

    async handle(invocation: CommandInvocation): Promise<CommandResult> {
      const session = invocation.agent.session;
      const sessionId = session.id;
      const commandSeq = anchors.get(key(sessionId, invocation.commandId));
      if (commandSeq === undefined) return { kind: 'error', text: '找不到对应的 /carry 原话' };

      if (!invocation.rawInput.trim() && !invocation.attachments.length) {
        return { kind: 'error', text: '请提供委托内容或附件' };
      }

      try {
        // 用原命令的位置和原话受理委托，可以立即把任务回执交给 DSH。
        const command = bindCommand(invocation.agent, invocation.signal, {
          commandSeq,
          commandId: invocation.commandId,
          rawInput: invocation.rawInput,
          attachments: invocation.attachments,
        });
        await persist(command);
        return await submit(command);
      } catch (error) {
        return { kind: 'error', text: error instanceof Error ? error.message : String(error) };
      }
    },
  };
}
