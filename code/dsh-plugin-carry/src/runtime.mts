import type { MessageId } from '@deepseek-ai/dsh-llm';
import type { SessionId } from '@deepseek-ai/dsh-session';
import type { openRunStore } from './store.mts';
import type { AssistantEvent, CarryCommand, CarryHost, CarryResult, Receipt, RunCarry, SessionEvent, SettledTurn, WorkflowStep } from './types.mts';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildStepMessage, captureRequest, finalAssistantText } from './context.mts';
import { sharedValues } from './shared-context.mts';

const workflowPath = fileURLToPath(new URL('./legacy-workflow.mts', import.meta.url));

async function importWorkflowScript<Module>(path: string): Promise<Module> {
  // 读取旧流程配置源码，TypeScript 配置先去掉类型再加载。
  const source = await readFile(path, 'utf8');
  const code = extname(path) === '.mts' ? stripTypeScriptTypes(source) : source;
  // 按脚本内容加载模块，让新委托可以读取刚编辑的配置。
  return import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));
}

export async function loadWorkflow(configPath?: string): Promise<WorkflowStep[]> {
  // 每件新委托读一次源码。将脚本作为内容加载，编辑它不会卸载正在运行的 Carry。
  const { prepareWorkflow } = await importWorkflowScript<typeof import('./legacy-workflow.mts')>(workflowPath);
  return prepareWorkflow(workflowPath, configPath, importWorkflowScript);
}

function attemptTag(attemptId: string) {
  return '[carry-attempt]\n' + attemptId;
}

export function findRecordedReceipt(childId: SessionId, attemptId: string, events: readonly SessionEvent[]): Receipt | undefined {
  const tag = attemptTag(attemptId);
  const matches = new Set<MessageId>();
  for (const event of events) {
    const messages = event.type === 'user/message' ? [event.data]
      : event.type === 'agent/inbox/spliced' ? event.data.inserted
      : [];
    for (const message of messages) {
      if (message.content.some(block => block.type === 'text' && block.text === tag)) {
        matches.add(message.id);
      }
    }
  }
  if (matches.size > 1) throw new Error('more than one host message has the same attempt ID');
  const [messageId] = matches;
  return messageId ? { childId, messageId } : undefined;
}

export function readTurnResult(events: readonly SessionEvent[], receipt: Receipt): SettledTurn {
  let activeTurn: number | undefined;
  let matchedTurn = receipt.claimedTurn;
  let lastStep: number | undefined;
  let lastAssistant: AssistantEvent | undefined;

  for (const event of events) {
    const { type, data } = event;
    if (type === 'turn/start') activeTurn = data.turn;
    if (type === 'user/message' && data.id === receipt.messageId && activeTurn !== undefined) {
      matchedTurn = activeTurn;
    }
    if (matchedTurn !== undefined && 'turn' in data && data.turn === matchedTurn) {
      if (type === 'step/end') lastStep = data.step;
      if (type === 'assistant/message') lastAssistant = event;
      if (type === 'turn/end') {
        const reason = data.reason.kind;
        if (reason !== 'completed') return { status: 'stopped', reason };
        const text = lastAssistant?.data.step === lastStep && lastStep !== undefined
          ? finalAssistantText(lastAssistant)
          : '';
        if (!lastAssistant || !text.trim()) return { status: 'stopped', reason: 'missing-final-text' };
        return {
          status: 'completed',
          value: {
            text,
            source: { childSessionId: receipt.childId, turn: matchedTurn, assistantEventSeq: lastAssistant.seq },
          },
        };
      }
    }
    if (type === 'turn/end' && data.turn === activeTurn) activeTurn = undefined;
  }
  return { status: 'waiting', reason: 'matched turn has no durable end' };
}

export function createCarry({ host, store, configPath }: {
  host: CarryHost;
  store: ReturnType<typeof openRunStore>;
  configPath?: string;
}): RunCarry {
  const inFlight = new Map<string, Pick<CarryCommand, 'rawInput' | 'commandSeq'> & { promise: Promise<CarryResult> }>();

  async function execute(command: CarryCommand, id: string): Promise<CarryResult> {
    command.signal?.throwIfAborted();
    // 优先加载已开始的旧委托，继续使用当时保存的计划和进度。
    let run = store.load(id);
    if (run) {
      if (run.request.message.text !== command.rawInput ||
          run.request.message.source.seq !== command.commandSeq) {
        throw new Error('existing /carry identity does not match the request');
      }
      if (run.result) return run.result;
    } else {
      const request = captureRequest(command, command.origin);
      const steps = await loadWorkflow(configPath);
      run = {
        id, request, steps, parentId: command.sessionId, childId: randomUUID() as SessionId, next: 0, pending: null, outputs: [],
      };
      store.save(run);
    }

    const values = sharedValues(run);
    while (run.next < run.steps.length) {
      command.signal?.throwIfAborted();
      const step = run.steps[run.next];
      let pending = run.pending;
      const previousPending = pending !== null;
      if (!pending) {
        const id = randomUUID();
        const message = buildStepMessage(step, values);
        message.push({ type: 'text', text: attemptTag(id) });
        pending = { id, output: step.output, message };
        run.pending = pending;
        store.save(run);
      }
      if (!pending.receipt) {
        // 恢复时按原尝试 ID 查回执，首次运行才向子代理发消息。
        const receipt = previousPending
          ? await host.findReceipt(run.childId, pending.id, command)
          : await host.enqueue({
            childId: run.childId,
            first: run.next === 0,
            attemptId: pending.id,
            parentId: run.parentId,
            parent: command.parent,
            signal: command.signal,
            output: step.output,
            message: pending.message,
          });
        if (!receipt) return { status: 'waiting', step: step.output, reason: 'submission-unknown' };
        if (receipt.childId !== run.childId) throw new Error('receipt belongs to another child');
        pending.receipt = receipt;
        store.save(run);
      }

      // 等待该消息对应的轮次结束，取得可用于交付的持久记录。
      const observed = await host.readSettledEvents(pending.receipt, command);
      const outcome: SettledTurn = observed.discarded
        ? { status: 'stopped', reason: '消息已从 DSH 队列取消' }
        : readTurnResult(observed.events, { ...pending.receipt, claimedTurn: observed.claimedTurn });
      if (outcome.status === 'waiting') return { ...outcome, step: step.output };
      if (outcome.status === 'stopped') {
        run.result = { ...outcome, step: step.output };
        store.save(run);
        return run.result;
      }

      values.set(step.output, outcome.value);
      run.outputs.push([step.output, outcome.value]);
      run.next += 1;
      run.pending = null;
      if (run.next === run.steps.length) {
        run.result = { status: 'completed', output: step.output, ...outcome.value };
      }
      store.save(run);
    }

    if (!run.result) throw new Error('missing final Carry result');
    return run.result;
  }

  return function runCarry(command) {
    const id = JSON.stringify([command.sessionId, command.commandId]);
    const current = inFlight.get(id);
    if (current) {
      if (current.rawInput !== command.rawInput || current.commandSeq !== command.commandSeq) {
        return Promise.reject(new Error('concurrent /carry identity mismatch'));
      }
      return current.promise;
    }
    const promise = execute(command, id).finally(async () => {
      try {
        const run = store.load(id);
        // 退出本次运行时让宿主释放子会话句柄。
        if (run) await host.release?.(run.childId);
      } finally {
        inFlight.delete(id);
      }
    });
    inFlight.set(id, { rawInput: command.rawInput, commandSeq: command.commandSeq, promise });
    return promise;
  };
}
