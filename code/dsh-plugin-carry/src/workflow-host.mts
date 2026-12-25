import type { MessageId } from '@deepseek-ai/dsh-llm';
import type { SessionId } from '@deepseek-ai/dsh-session';
import type {} from '@deepseek-ai/dsh-sandbox-policy';
import type {} from '@deepseek-ai/dsh-user-questions';
import { runWorkflow } from './workflow.mts';
import { DecisionWait } from './questions.mts';
import type { createDshHost } from './dsh-host.mts';
import type { CarryCommand, CarryResult, RunCarry, TextBlock } from './types.mts';
import type { Artifact, Host, ModelOutput } from './workflow-ports.mts';
import { captureRequest } from './context.mts';
import { bindCarryCommand, type openJournal } from './run-control.mts';
import { readTurnResult } from './runtime.mts';
import { publishCarryView, taskTitle, type CarryLogWriter } from './carry-view.mts';

// 旧快照按原来的消息格式恢复。
function formatCall(key: string, prompt: string) {
  const format = ['最终只返回一个标为 carry-result 的 Markdown 代码块，块内是一个 JSON 对象。首项 text 写给用户看，evidence 为证据引用字符串数组。'];
  if (key === 'work.plan') {
    format.push('requestedScope 必须为 read-only 或 workspace-write。所有写操作都请在 text 中列明范围与依据。');
  }
  if (key.startsWith('goal.review') || key.startsWith('work.review')) {
    format.push('review 必须为 pass、revise 或 blocked。text 说明结论依据、遗漏和需要采取的动作。');
  }
  return [prompt, ...format].join('\n\n');
}

function decodeOutput(text: string): ModelOutput {
  const trimmed = text.trim();
  const fence = String.fromCharCode(96).repeat(3);
  const body = trimmed.startsWith(fence) && trimmed.endsWith(fence)
    ? trimmed.slice(trimmed.indexOf('\n') + 1, -fence.length).trim() : trimmed;
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch {
    return { text, evidence: [] };
  }
  if (!value || typeof value !== 'object' || !('text' in value) || typeof value.text !== 'string' || !value.text.trim()) {
    return { text, evidence: [] };
  }
  const evidence = 'evidence' in value && Array.isArray(value.evidence)
    ? value.evidence.filter((item): item is string => typeof item === 'string' && item.trim().length > 0) : [];
  const requestedScope = 'requestedScope' in value ? value.requestedScope : undefined;
  const review = 'review' in value ? value.review : undefined;
  return {
    text: value.text,
    evidence,
    ...(requestedScope === 'read-only' || requestedScope === 'workspace-write' ? { requestedScope } : {}),
    ...(review === 'pass' || review === 'revise' || review === 'blocked' ? { review } : {}),
  };
}

const callProgress: Readonly<Record<string, string>> = {
  'goal.investigate': '正在理解和查证委托',
  'goal.check': '正在检查目标与依据',
  'goal.review': '正在检查目标与依据',
  'goal.correct': '正在补查遗漏',
  'goal.review-correction': '正在复核补查结果',
  'goal.formulate': '正在补查并整理目标和要求',
  'goal.review-handoff': '正在核对交给执行会话的目标',
  'work.method': '正在查找专业方法',
  'work.plan': '正在制定执行与验收计划',
  'work.execute': '正在执行委托',
  'work.check': '正在核验成果',
  'work.finalize': '正在补做、复验并整理成果',
  'work.review': '正在核验成果',
  'work.repair': '正在修正发现的问题',
  'work.review-repair': '正在复验修正后的成果',
  'carry.deliver': '正在整理交付结果',
};

function createTransport(dsh: ReturnType<typeof createDshHost>, command: CarryCommand, writeRecord: CarryLogWriter): Host {
  return {
    // 用运行时分配的会话 ID 在 DSH 建会话或续接已有会话，此处不提交提示词。
    openCarry: session => dsh.openCarry(session.id as SessionId, command),
    async submit(session, call, first) {
      const phase = callProgress[call.key] ?? (session.role === 'cognition' ? '正在理解和查证委托'
        : session.role === 'execution' ? '正在执行和核验' : '正在汇报结果');
      command.onProgress?.(phase);
      const message: TextBlock[] = [{ type: 'text', text: formatCall(call.key, call.promptText) }];
      for (const [name, value] of Object.entries(call.input)) {
        message.push({ type: 'text', text: '[' + name + ']\n' + JSON.stringify(value, null, 2) });
    }
      message.push({ type: 'text', text: '[carry-attempt]\n' + call.attempt });
      // 将本轮提示词和输入块送入目标 DSH 会话，返回用于跟踪的消息 ID。
      const receipt = await dsh.enqueue({
        parent: command.parent, parentId: command.sessionId, childId: session.id as SessionId, first,
        attemptId: call.attempt, output: call.key, message, signal: command.signal,
        workflow: { ...session, scope: call.scope },
      });
      // DSH 已受理这一轮后，把可打开的原生会话地址交给助手和工作台。
      publishCarryView(command, { kind: 'task', task: {
        id: session.id, parentId: session.parentId, role: session.role, title: taskTitle(session.role), phase,
      } }, writeRecord);
      return { sessionId: receipt.childId, messageId: receipt.messageId };
    },
    async findReceipt(sessionId, attempt) {
      // 按尝试 ID 找原受理消息，避免在恢复时重复提交。
      const receipt = await dsh.findReceipt(sessionId as SessionId, attempt, command);
      return receipt && { sessionId: receipt.childId, messageId: receipt.messageId };
    },
    async readSettled(receipt) {
      const dshReceipt = { childId: receipt.sessionId as SessionId, messageId: receipt.messageId as MessageId };
      // 用受理消息 ID 等待对应轮次，取得已落盘的事件。
      const observed = await dsh.readSettledEvents(dshReceipt, command);
      if (observed.discarded) throw new Error('DSH 已取消本轮消息');
      // 从这条消息对应的轮次提取公开终稿和来源序号。
      const outcome = readTurnResult(observed.events, { ...dshReceipt, claimedTurn: observed.claimedTurn });
      if (outcome.status === 'waiting') return undefined;
      if (outcome.status === 'stopped') throw new Error('DSH 本轮未完成：' + outcome.reason);
      const { turn, assistantEventSeq } = outcome.value.source;
      return { ...decodeOutput(outcome.value.text), turn, assistantEventSeq };
    },
  };
}

async function approveWork(command: CarryCommand, plan: Artifact) {
  const owner = command.parent;
  // 从原聊天取得 DSH 的交互提问服务，审批也在原聊天显示。
  const questions = owner.ctx.get('userQuestions');
  // 读取原聊天的有效沙箱模式和工作区，先判断是否能请求写入。
  const policy = owner.ctx.get('sandboxPolicy')?.resolve({ session: owner.session });
  if (!policy?.workspaceRoot || policy.mode === 'read-only') {
    throw new Error('原聊天的 DSH 权限目前是只读。Carry 暂停，未发起写操作。');
  }
  if (!questions) throw new Error('当前 DSH 没有用户确认接口，Carry 已暂停写操作');
  const questionId = 'carry-plan-' + plan.source.messageId;
  const approve = '批准这份计划';
  const reject = '拒绝';
  // 发出 DSH 原生审批并等待回答，问题 ID 绑定当前计划消息。
  command.onProgress?.('等待你确认写入范围');
  const reply = await questions.ask({
    agent: owner,
    signal: command.signal,
    questions: [{
      id: questionId,
      header: 'Carry 执行授权',
      question: '允许 Carry 按这份计划写入工作区吗？',
      detail: '写入范围：' + policy.workspaceRoot + '\n\n' + plan.text,
      options: [{ label: approve }, { label: reject }],
      intent: { kind: 'approval', approve, reject },
    }],
  });
  const answer = reply.answers.find(item => item.id === questionId);
  if (answer?.selected.length !== 1 || answer.selected[0] !== approve || answer.custom !== undefined) return undefined;
  return { scope: 'workspace-write' as const, approvalId: questionId, planMessageId: plan.source.messageId };
}

export function resumeSavedWorkflow(
  dsh: ReturnType<typeof createDshHost>, journal: ReturnType<typeof openJournal>, writeRecord: CarryLogWriter,
): RunCarry {
  // 已保存的委托沿用各自的代码和提示词快照。
  const run = bindCarryCommand({ journal });
  return async (command): Promise<CarryResult> => {
    const id = JSON.stringify([command.sessionId, command.commandId]);
    // 续接时使用原请求快照，首次执行才从原聊天提取原话和前文。
    const request = journal.read(id)?.request ?? (() => {
      const original = captureRequest(command, command.origin);
      return {
        sessionId: command.sessionId, commandId: command.commandId, messageSeq: command.commandSeq,
        rawInput: command.rawInput,
        recent: original.history.map(item => ({ role: item.role, seq: item.source.seq, text: item.text })),
        workspace: original.workspace,
      };
    })();
    if (request.rawInput !== command.rawInput || request.messageSeq !== command.commandSeq) {
      throw new Error('保存的委托与原命令不符');
    }
    // 运行流程，将本次原命令对应的宿主、审批和清理回调交给运行时。
    const result = await run(request, undefined, {
      host: createTransport(dsh, command, writeRecord), authorize: plan => approveWork(command, plan),
      // 委托本次运行退出后，释放由插件持有的 DSH 子会话句柄。
      release: member => dsh.release(member.id as SessionId),
    });
    if (result.status === 'delivered') {
      const { sessionId: childSessionId, turn, assistantEventSeq } = result.artifact.source;
      return { status: 'completed', output: 'delivery', text: result.artifact.text,
          source: { childSessionId, turn, assistantEventSeq } };
    }
    if (result.status === 'waiting-call') {
      return { status: 'waiting', step: result.call, reason: result.reason === 'receipt'
          ? '尚未确认 DSH 是否受理，已保留记录' : 'DSH 结果尚未落盘' };
    }
    return { status: 'waiting', step: result.stage === 'cognition' ? '认知' : '执行',
        reason: (result.reason === 'authorization-declined' ? '未获写入授权。' : '') + result.artifact.text };

  };
}

export function createWorkflowCommand(dsh: ReturnType<typeof createDshHost>): RunCarry {
  return async command => {
    const tasks: Array<Awaited<ReturnType<typeof dsh.openTask>>> = [];
    try {
      const result = await runWorkflow(command.rawInput, async role => {
        const task = await dsh.openTask(command, role);
        tasks.push(task);
        return task;
      }, command.attachments, [command.instruction,command.relatedTo?'关联委托：'+command.relatedTo+'。通过 carry_tasks 取得实际任务记录及既有交付，结合用户新要求继续。':undefined].filter(Boolean).join('\n\n'));
      // 原助手直接使用工作流返回的终稿正文和会话位置。
      if (!result) throw new Error('工作流已结束，DSH 未返回正文');
      return { status: 'completed', output: 'delivery', ...result };
    } catch(error){
      if(error instanceof DecisionWait)return {status:'waiting',step:error.phase,reason:error.message,questionIds:error.questionIds,partial:error.partial};
      throw error;
    } finally {
      // 在 DSH 收尾并释放两项任务。两项均尝试释放，单项错误由后台任务报告。
      const closed = await Promise.allSettled(tasks.map(task => task.close()));
      const errors = closed.flatMap(item => item.status === 'rejected' ? [item.reason] : []);
      if (errors.length) throw new AggregateError(errors, 'Carry 暂未释放全部 DSH 任务');
    }
  };
}
