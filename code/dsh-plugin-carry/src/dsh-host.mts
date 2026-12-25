import { randomUUID } from 'node:crypto';
import type { Context } from '@deepseek-ai/cordis';
import type { Agent, AgentHandle } from '@deepseek-ai/dsh-agent';
import type { ContentBlock, createUserMessage as createDshUserMessage } from '@deepseek-ai/dsh-llm';
import { buildForkSeed, SessionLogOffset, type Session, type SessionEvent, type SessionId } from '@deepseek-ai/dsh-session';
import type {} from '@deepseek-ai/dsh-session-persistence';
import { isAbsolute, relative, sep, join } from 'node:path';
import type {} from '@deepseek-ai/dsh-sandbox-policy';
import {
  appendDelegatedPolicyOverrides, applyChildComposition, captureDelegatedPolicyOverrides,
  resolveChildAgentOptions, resolveChildDepth, SUBAGENT_DESCRIPTOR_VERSION,
} from '@deepseek-ai/dsh-subagent';
import type { openRunStore } from './store.mts';
import type { openJournal } from './run-control.mts';
import type { CarryCommand, EnqueueStep, ObservedTurn, Receipt, StepValue } from './types.mts';
import type { TaskRole } from './workflow.mts';
import { isCarryWorkSession } from './work-role.mts';
import type { CarryTrace } from './diagnostics.mts';
import { registerCarryTasks } from './carry-tasks.mts';
import { currentCorrections,correctionBlocks } from './corrections.mts';
import { registerTaskRemember,type MemoryActions } from './task-memory.mts';
import { registerTaskQuestion } from './task-questions.mts';
import { DecisionWait,handoffQuestions } from './questions.mts';
import { bindCommand } from './command.mts';
import { loadCarryMemory, memoryContext, readMemoryCores, resolveMemoryScope } from './memory-store.mts';
import { registerWorkMethods, userFacingExpression } from './work-methods.mts';
import { createSessionContextTracker, hashMemoryCores } from './context-state.mts';
import type { CommandId } from '@deepseek-ai/dsh-commands';
import type { SessionSeq } from '@deepseek-ai/dsh-session';
import { publishCarryView, readCarryEntries, taskTitle, type CarryLogWriter, type Entry } from './carry-view.mts';
import { findRecordedReceipt, readTurnResult } from './runtime.mts';
import { isOrdinaryWorkInput,monitorStageTree,ownSessionEvents,readSavedStage,readStageResult,settleStage } from './stage-settlement.mts';

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'carry-step': { kind: 'carry-step'; step?: number; commandId?: string; correctionSeq?: number };
  }
}

export function restrictWorkflowScope(agent: Agent) {
  // 从子会话取得沙箱服务，检查是否已经覆盖为只读。
  const policy = agent.ctx.get('sandboxPolicy');
  if (policy && policy.overrideOf(agent.session) !== 'read-only') {
    // 把只读限制写入当前会话，清除可能继承的权限预设。
    appendDelegatedPolicyOverrides(agent.session, {
      permissionPreset: undefined, approvalPolicy: undefined, sandboxMode: 'read-only',
    });
  }
}

/** CC-05: 在 worker 自身 scope 内以不可调用同名条目屏蔽已被插件接管的磁盘 Skill（含已由 userFacingExpression 注入的 carry-presentation）。 */
export const SHADOWED_WORKER_SKILLS = ['carry-cognition', 'carry-remember', 'carry-presentation'] as const;

type ScopedSkillRegistry = {
  register(skill: {
    name: string;
    description: string;
    content: string;
    source: 'bundled';
    invocation: { modelInvocable: false; userInvocable: false };
  }): () => void;
};

export function shadowWorkerSkills(childCtx: Context, names: readonly string[] = SHADOWED_WORKER_SKILLS) {
  const registry = childCtx.get('skills') as ScopedSkillRegistry | undefined;
  if (!registry) return;
  for (const name of names) {
    registry.register({
      name,
      description: 'Disabled inside Carry worker sessions.',
      content: '',
      source: 'bundled',
      invocation: { modelInvocable: false, userInvocable: false },
    });
  }
}

/** CC-05: 屏蔽 worker 递归调用 carry-cognition Skill，保留普通文件只读与其他 Skill。 */
export function guardWorkerSkill(execution: { name: string; arguments?: unknown }): string | undefined {
  if (execution.name !== 'skill') return undefined;
  const raw = typeof execution.arguments === 'string'
    ? execution.arguments
    : JSON.stringify(execution.arguments ?? '');
  if (/\bcarry-cognition\b/i.test(raw)) {
    return '当前已在 Carry 认知工作流中，禁止在 worker 会话内递归调用 carry-cognition。请直接继续本阶段工作，或按需使用普通文件只读工具与其他专业方法。';
  }
  return undefined;
}

/** 直接按 CreateAgentOptions.meta 公开契约构造子会话头，不依赖 dsh-subagent 内部 childSessionMeta。 */
export function buildChildSessionMeta({
  parentHeader,
  composedPreset,
  delegationDepth,
  isSeeded,
  omitOrigin,
}: {
  parentHeader: { readonly id: SessionId; readonly cwd?: string; readonly agentPreset?: unknown };
  composedPreset?: unknown;
  delegationDepth: number;
  isSeeded: boolean;
  omitOrigin: boolean;
}) {
  let agentPreset: string | undefined;
  for (const candidate of [composedPreset, parentHeader.agentPreset]) {
    if (typeof candidate === 'string' && candidate.length > 0) {
      agentPreset = candidate;
      break;
    }
    if (candidate !== null && typeof candidate === 'object') {
      const record = candidate as { id?: unknown; name?: unknown };
      if (typeof record.id === 'string' && record.id.length > 0) { agentPreset = record.id; break; }
      if (typeof record.name === 'string' && record.name.length > 0) { agentPreset = record.name; break; }
    }
  }
  return {
    ...(parentHeader.cwd !== undefined ? { cwd: parentHeader.cwd } : {}),
    parentSession: parentHeader.id,
    isSeeded,
    delegationDepth,
    ...(agentPreset !== undefined ? { agentPreset } : {}),
    ...(!omitOrigin ? { origin: 'subagent' as const } : {}),
  };
}

/** 为 worker 与 reviewer 构造对称的 DSH 原生 fork seed（继承 commandSeq 之前的完整父会话前缀）。 */
export function buildChildForkSeed(events: readonly SessionEvent[], commandSeq: number) {
  const boundary = commandSeq - 1;
  if (boundary < 0 || boundary >= events.length) return undefined;
  const boundaryEvent = events[boundary];
  if (events[0]?.seq !== 0 || !boundaryEvent || boundaryEvent.seq !== boundary) return undefined;
  try {
    const seed = buildForkSeed(events, boundaryEvent.seq);
    return { seed, inheritedEventCount: SessionLogOffset(boundary + 1) };
  } catch {
    return undefined;
  }
}

export const buildWorkerForkSeed = buildChildForkSeed;

export function createDshHost(ctx: Context, { store, createUserMessage, journal, writeRecord, readEntries, memoryRoot, memoryActions, trace }: {
  store: ReturnType<typeof openRunStore>;
  createUserMessage: typeof createDshUserMessage;
  journal?: ReturnType<typeof openJournal>;
  writeRecord?: CarryLogWriter;
  readEntries?: (session: Session) => Record<string, Entry>;
  memoryRoot?: string;
  memoryActions?:()=>MemoryActions|undefined;
  trace?:CarryTrace;
}) {
  const initial = new Map<SessionId, Awaited<ReturnType<Context['subagents']['startActivation']>>>();
  const resumed = new Map<SessionId, AgentHandle>();
  const claims = new Map<string, number>();
  const discarded = new Set<string>();
  const stageRoots = new Set<SessionId>();
  const contextState = createSessionContextTracker();
  const keyOf = (childId: SessionId, messageId: Receipt['messageId']) => JSON.stringify([childId, messageId]);
  const effectiveCwdOf = (agent: Agent, fallback: string | null | undefined) =>
    agent.ctx.get('workingDirectory')?.get(agent.session) ?? fallback ?? '';

  function observeSessionEvent(session: Session, event: SessionEvent) {
    contextState.observeEvent(session, event);
  }

  function observeClaim({ agent, message, turn }: { agent: Agent; message: { id: Receipt['messageId'] }; turn: number }) {
    if (!stageRoots.has(agent.id)&&(resumed.has(agent.id) || journal?.byChild(agent.id) || store.loadByChild(agent.id))) claims.set(keyOf(agent.id, message.id), turn);
  }

  function observeDiscard({ agent, message }: { agent: Agent; message: { id: Receipt['messageId'] } }) {
    if (!stageRoots.has(agent.id)&&(resumed.has(agent.id) || journal?.byChild(agent.id) || store.loadByChild(agent.id))) discarded.add(keyOf(agent.id, message.id));
  }

  function assertParent(parent: Agent) {
    // 按 ID 查询宿主当前登记的 Agent，确认原聊天仍是发起命令的实例。
    if (ctx.agents.get(parent.id) !== parent) throw new Error('原 DSH 会话已经关闭');
  }

  function assertChild(session: { header: Pick<Session['header'], 'parentSession'> }, parentId: string) {
    if (session.header.parentSession !== parentId) throw new Error('Carry 子会话归属不匹配');
  }

  const parentOf = (childId: SessionId, command: CarryCommand) =>
    journal?.byChild(childId)?.member.parentId ?? command.parent.id;

  async function readStored(childId: SessionId, command: CarryCommand) {
    // 先读磁盘上的会话头，确认存在且属于这件委托。
    const snapshot = await ctx.sessionPersistence.stat(childId);
    if (!snapshot) return [];
    assertChild(snapshot, parentOf(childId, command));
    // 用只读句柄打开已保存的会话日志，随原命令取消读操作。
    const handle = await ctx.sessionPersistence.open(childId, 'read', { signal: command.signal });
    try {
      // 省略起止位置，读取日志中的全部事件以定位回执或结果。
      const { events } = await handle.read(undefined, undefined, { signal: command.signal });
      return events;
    } finally {
      // 释放会话日志的只读句柄。
      await handle.close();
    }
  }

  async function resumeOwned(childId: SessionId, parentId: string, parent: Agent, signal: AbortSignal) {
    let handle = resumed.get(childId);
    if (!handle) {
      const activation = initial.get(childId);
      // 等原生激活释放日志写入权，再续接同一个会话。
      if (activation) {
        await activation.result;
        initial.delete(childId);
      }
      signal.throwIfAborted();
      assertParent(parent);
      // 恢复前先读取会话头，核对父会话归属和已保存的预设。
      const stored = await ctx.sessionPersistence.stat(childId, { signal });
      if (!stored) throw new Error('找不到 Carry 已保存的子会话');
      assertChild(stored, parentId);
      // 让 DSH 从磁盘恢复同一会话 ID，接着使用原日志。
      handle = await ctx.agents.resume({
        resumeSessionId: childId, signal,
        ...(journal?.byChild(childId) && {
          // 恢复当前工作流的子会话时，重新挂载日志记录的 Agent 预设。
          setup: childCtx => applyChildComposition(childCtx, undefined, { agentPreset: stored.header.agentPreset }),
        }),
      });
      resumed.set(childId, handle);
    }
    assertChild(handle.agent.session, parentId);
    return handle;
  }

  async function createOwned(
    childId: SessionId, creator: Agent, owner: Agent, signal: AbortSignal,
    task?: { role: TaskRole; command: CarryCommand; memorySources:()=>readonly number[]; stageAvailable:()=>boolean; stagePhase:()=>number; monitor:(agent:Agent)=>void },
  ) {
    // 根据直接父会话计算子会话深度，本流程只用两层。
    const depth = task ? 0 : resolveChildDepth(creator, 2);
    // 读取 DSH 的原生委派权限，旧工作流仍沿用已保存的权限规则。
    const policy = captureDelegatedPolicyOverrides(owner);
    const cwd = task && owner.ctx.get('workingDirectory')?.get(owner.session);
    // worker 与 reviewer 均通过 DSH 原生 fork seed 继承父会话完整历史，保持视野对称、避免手工截断。
    const childFork = task
      ? buildChildForkSeed(creator.session.snapshotEvents(), task.command.commandSeq)
      : undefined;
    // 调用 DSH 工厂建立独立会话。这一步创建 Agent 和日志，未提交模型消息。
    const handle = await ctx.agents.create({
      sessionId: childId,
      // 按公开字段显式构造子会话头，避免受 dsh-subagent 内部 childSessionMeta 跨版本签名漂移影响。
      meta: buildChildSessionMeta({
        parentHeader: creator.session.header,
        composedPreset: task?.role === 'reviewer' ? undefined : creator.ctx.get('agentPresets')?.composedPreset(creator.ctx),
        delegationDepth: depth,
        isSeeded: Boolean(childFork),
        omitOrigin: Boolean(task),
      }),
      // 按 DSH 的继承规则取得子会话使用的模型和其他 Agent 选项。
      agentOptions: resolveChildAgentOptions(creator, undefined, depth),
      ...(childFork ? { seed: childFork.seed, inheritedEventCount: childFork.inheritedEventCount } : {}),
      signal,
      async setup(childCtx, agent) {
        // worker 挂载父 Agent 的预设和工具；reviewer 为纯文本只读，跳过 composeFrom 以免注入工具/技能噪声。
        if (task) {
          if (task.role !== 'reviewer') await childCtx.get('agentPresets')?.composeFrom(childCtx, creator.ctx);
        } else {
          await applyChildComposition(childCtx, creator, {});
        }
        // worker 继承原聊天常规读写权限（不设只读→可写动态切换）；reviewer 与旧流程强制只读（CC-08）。
        appendDelegatedPolicyOverrides(
          agent.session,
          task && task.role === 'worker'
            ? policy
            : { ...policy, permissionPreset: undefined, approvalPolicy: undefined, sandboxMode: 'read-only' },
        );
        // 使用 DSH 的当前工作目录，原始工作区仍来自会话头。
        if (cwd !== undefined) await childCtx.get('workingDirectory')?.set(agent, cwd, signal);
        if (task) {
          task.monitor(agent);
          registerTaskTools(childCtx,agent,task.command,task.role,task.memorySources,task.stageAvailable,task.stagePhase);
          const trackedCwd = effectiveCwdOf(agent, task.command.origin.cwd);
          const scope = await resolveMemoryScope(trackedCwd || null, memoryRoot);
          const cores = await loadCarryMemory(agent, scope, signal, task.role === 'reviewer' ? 'reviewer' : false);
          contextState.checkAndRecordMemory(agent.session, trackedCwd, hashMemoryCores(cores));
        }
        // 用 DSH 子会话记录和原会话地址接入工作台的实时会话视图。
        const owned = journal?.byChild(childId);
        const role = task?.role ?? owned?.member.role;
        const originId = task?.command.sessionId ?? owned?.run.request.sessionId;
        if (role && originId) {
          const title = taskTitle(role);
          if (!task) agent.session.append('subagent/descriptor', {
            version: SUBAGENT_DESCRIPTOR_VERSION, mode: 'one-shot', provider: 'carry', label: title,
          });
          writeRecord?.(agent.session, 'plugin:carry/task-origin', { originId, title });
        }
      },
    });
    resumed.set(childId, handle);
    assertChild(handle.agent.session, creator.id);
    return handle;
  }

  async function openTask(command: CarryCommand, role: TaskRole) {
    const { parent, signal } = command;
    signal.throwIfAborted();
    assertParent(parent);
    const id = command.taskIds?.[role] ?? randomUUID() as SessionId;
    let offeredSources:number[]=[];
    let stageNumber=0;
    const stageAvailable=()=>stageNumber>=1;
    const stagePhase=()=>stageNumber;
    const memorySources=()=>offeredSources;
    const stored = command.taskIds && await ctx.sessionPersistence.stat(id, { signal });
    if (stored) assertChild(stored, parent.id);
    // 已开始的任务由 DSH 从同一会话恢复，沿用原有工具结果和已完成轮次。
    const modern=stored?.header.origin!=='subagent';
    let monitor:ReturnType<typeof monitorStageTree>|undefined;
    const installMonitor=(agent:Agent)=>{
      if(modern){monitor=monitorStageTree(ctx,agent);stageRoots.add(agent.id);}
    };
    let handle:AgentHandle;
    try{
    const visible=modern&&stored?ctx.agents.get(id):undefined;
    if(visible){
      // Opening an ordinary native DSH session may promote its persisted history.
      // Adopt the exact idle writer for this phase instead of opening a second writer.
      assertChild(visible.session,parent.id);
      if(!isCarryWorkSession(visible.session)||visible.status!=='idle'||resumed.has(id)||stageRoots.has(id))throw new Error('任务会话正在被其他工作占用，请等待后继续');
      if(ownSessionEvents(visible.session.snapshotEvents()).some(e=>e.type==='user/message'&&isOrdinaryWorkInput(e.data.source))||
        [...visible.inbox.nextTurn,...visible.inbox.nextStep].some(m=>isOrdinaryWorkInput(m.source)))throw new Error('任务会话包含普通会话输入，需先核对');
      const expected=resolveChildAgentOptions(parent,undefined,0);
      if(visible.options.provider!==expected.provider||visible.options.model!==expected.model)throw new Error('原生查看会话的模型与委托模型不一致，请重启桌面端后从助手继续');
      installMonitor(visible);
      if (role === 'reviewer') restrictWorkflowScope(visible);
      const registration=visible.ctx.plugin(async scoped=>{
        registerTaskTools(scoped,visible,command,role,memorySources,stageAvailable,stagePhase);
        const trackedCwd = effectiveCwdOf(visible, command.origin.cwd);
        const scope = await resolveMemoryScope(trackedCwd || null, memoryRoot);
        const cores = await loadCarryMemory(visible, scope, signal, role === 'reviewer' ? 'reviewer' : false, scoped);
        contextState.checkAndRecordMemory(visible.session, trackedCwd, hashMemoryCores(cores));
      });
      try{await registration;}catch(error){await registration.dispose();throw error;}
      trace?.('task.native-view.reused',{sessionId:id,owner:parent.id,commandId:command.commandId,role});
      handle={agent:visible,async dispose(){await registration.dispose();}};
    }else handle = stored ? await ctx.agents.resume({
      resumeSessionId: id, signal, agentOptions: resolveChildAgentOptions(parent, undefined, stored.header.origin === 'subagent' ? stored.header.delegationDepth ?? resolveChildDepth(parent, 2) : 0),
      async setup(childCtx, agent) {
        if(stored.header.origin==='subagent')await applyChildComposition(childCtx,undefined,{agentPreset:stored.header.agentPreset});
        else if(role!=='reviewer'&&stored.header.agentPreset!==undefined){
          const presets=childCtx.get('agentPresets');
          if(!presets)throw new Error('Carry 工作 Agent 缺少 DSH 预设服务');
          await presets.mount(childCtx,stored.header.agentPreset);
        }
        installMonitor(agent);
        if (role === 'reviewer') restrictWorkflowScope(agent);
        registerTaskTools(childCtx,agent,command,role,memorySources,stageAvailable,stagePhase);
        const trackedCwd = effectiveCwdOf(agent, command.origin.cwd);
        const scope = await resolveMemoryScope(trackedCwd || null, memoryRoot);
        const cores = await loadCarryMemory(agent, scope, signal, role === 'reviewer' ? 'reviewer' : false);
        contextState.checkAndRecordMemory(agent.session, trackedCwd, hashMemoryCores(cores));
      },
    }) : await createOwned(id, parent, parent, signal, { role, command,memorySources,stageAvailable,stagePhase,monitor:installMonitor });
    }catch(error){stageRoots.delete(id);monitor?.dispose();throw error;}
    resumed.set(id, handle);
    const title = taskTitle(role);
    let step = 0;
    const matchesCommand = (src: { kind: string; commandId?: string }): src is { kind: 'carry-step'; step?: number; commandId?: string; correctionSeq?: number } =>
      src.kind === 'carry-step' && (src.commandId !== undefined ? src.commandId === command.commandId : !command.reusedWorker);
    return {
      reused: role === 'worker' && Boolean(command.reusedWorker),
      async send(phase: string, text: string, attachments: readonly ContentBlock[] = []) {
        signal.throwIfAborted();
        const order = ++step;
        stageNumber=order;
        try {
        const corrections=currentCorrections(command,role);
        const correctionSeq=corrections.at(-1)?.seq??-1;
        const checkDecision=(value:StepValue|undefined):StepValue|undefined=>{
          if(role!=='worker')return value;
          const questions=handoffQuestions(parent.session.snapshotEvents(),command.commandId,role,order,!value);
          const relevant=questions.filter(q=>q.answerRecordSeq===undefined||(value&&q.answerRecordSeq>(value.source.correctionSeq??-1)));
          if(relevant.length)throw new DecisionWait(phase,relevant.map(q=>q.id),value);
          return value;
        };
        // Keep original user input eligible across turns so carry_remember
        // is not dynamically removed between stages (preserving KV prefix cache).
        const originalVisible=order>=1;
        offeredSources=[...(originalVisible?[command.commandSeq]:[]),...corrections.map(row=>row.sourceSeq)];
        if(corrections.length&&!await ctx.sessions.flush(parent.session))throw new Error('用户纠正未确认保存');
        const withCorrections=(content:readonly ContentBlock[])=>[...content,...correctionBlocks(corrections)];
        const events = handle.agent.session.snapshotEvents();
        const ownEvents = ownSessionEvents(events);
        if(modern&&(ownEvents.some(e=>e.type==='user/message'&&isOrdinaryWorkInput(e.data.source))||
          [...handle.agent.inbox.nextTurn,...handle.agent.inbox.nextStep].some(m=>isOrdinaryWorkInput(m.source))))
          throw new Error('Carry 工作会话混入普通会话输入，请核对实际工作状态');
        const isPhaseMessage = (event: (typeof events)[number]) =>
          event.type === 'user/message' && matchesCommand(event.data.source) && event.data.source.step === order;
        const prior = ownEvents.findLast(isPhaseMessage);
        const queued = handle.agent.inbox?.nextTurn.find(message => matchesCommand(message.source) && message.source.step === order);
        let admitted: Receipt['messageId'] | undefined;
        let retryContent: readonly ContentBlock[] | undefined;
        if (prior?.type === 'user/message' && !queued) {
          const previous = modern?readSavedStage(events,{childId:id,messageId:prior.data.id}):
            readTurnResult(events, { childId: id, messageId: prior.data.id });
          if(modern&&!previous&&(ownEvents.some(e=>e.type==='user/message'&&matchesCommand(e.data.source)&&(e.data.source.step??0)>order)||handle.agent.inbox.nextTurn.some(m=>matchesCommand(m.source)&&(m.source.step??0)>order)))
            throw new Error('先前阶段缺少交接记录，不能重做已开始下游工作的阶段');
          const priorSource=prior.data.source;
          const priorCorrection=previous?.status==='completed'&&previous.value.source.correctionSeq!==undefined?
            previous.value.source.correctionSeq:priorSource.kind==='carry-step'?priorSource.correctionSeq??-1:-1;
          const reviewerDraftChanged = role === 'reviewer'
            && !prior.data.content.some(block => block.type === 'text' && block.text === text);
          const staleHandoff=(role==='worker'&&(
            ((phase==='二轮核准'||phase==='修订交付')&&correctionSeq>priorCorrection)||
            handoffQuestions(parent.session.snapshotEvents(),command.commandId,role,order)
              .some(q=>q.answerRecordSeq!==undefined&&q.answerRecordSeq>priorCorrection)
          ))||(role==='reviewer'&&phase==='交付检视'&&(correctionSeq>priorCorrection||reviewerDraftChanged));
          if(previous?.status==='completed'&&!staleHandoff)return checkDecision({...previous.value,source:{...previous.value.source,correctionSeq:priorCorrection}});
          if((previous?.status==='completed'||(previous?.status==='stopped'&&previous.reason==='missing-final-text'))&&staleHandoff){
            const reasonHint=role==='reviewer'&&correctionSeq<=priorCorrection
              ?'子代理草稿已更新，请重新审阅并给出当前有效检视结论。'
              :'已取得影响本阶段的新用户纠正或答复。核对已有认识，修订受影响部分后提供当前阶段有效成果。';
            retryContent=[{type:'text',text},...attachments,{type:'text',text:reasonHint}];
          } else if (previous?.status === 'stopped' && previous.reason === 'missing-final-text' && (phase === '讨论与查证' || phase === '首轮独立检视')) return undefined;
          if ((!modern&&previous?.status==='waiting')||(modern&&!previous&&handle.agent.status==='running')) admitted = prior.data.id;
          else if(!retryContent) {
            const original = ownEvents.find(isPhaseMessage);
            if (original?.type !== 'user/message') throw new Error('找不到中断阶段原始消息');
            // An absent handoff record does not prove that work never happened.
            // Retain actual earlier output as evidence, not as a settled result.
            const unconfirmed=modern&&!previous?readStageResult(events,{childId:id,messageId:prior.data.id}):undefined;
            retryContent = [...original.data.content, {
              type: 'text',
              text: '本阶段尚未确认完成交接。依据本阶段原始任务要求，读取当前有效工作记录，核对已有成果及已经发生的操作，继续完成尚未完成的工作。结果不明的外部操作先核查实际效果。'
                +(unconfirmed?.status==='completed'?'\n\n此前模型轮次已正常结束，以下是实际返回的正文（尚未确认阶段交接）：\n'+unconfirmed.value.text+'\n\n先核对这份成果及实际工作状态，再补齐仍需完成的部分并交付当前有效成果。':''),
            }];
          }
        }
        command.onProgress?.(phase);
        if (writeRecord) {
          publishCarryView(command, { kind: 'task', task: { id, parentId: parent.id, role, title, phase, modern } }, writeRecord);
        }
        // CC-07: 仅在首次、压缩后、切项目或文件 hash 变更时重注入记忆与 communication.md。
        const injectedBlocks: ContentBlock[] = [];
        const trailingBlocks: ContentBlock[] = [];
        if (!admitted && !queued) {
          const currentCwd = effectiveCwdOf(handle.agent, command.origin.cwd);
          const scope = await resolveMemoryScope(currentCwd || null, memoryRoot);
          const cores = await readMemoryCores(scope, signal);
          const memCheck = contextState.checkAndRecordMemory(handle.agent.session, currentCwd, hashMemoryCores(cores));
          if (memCheck.refresh) {
            injectedBlocks.push({ type: 'text', text: memoryContext(scope, cores, role === 'reviewer' ? 'reviewer' : false) });
            trace?.('context.memory.reinjected', { sessionId: id, role, phase, reason: memCheck.reason, cwd: currentCwd });
          }
          if (role === 'worker' && (phase === '二轮核准' || phase === '修订交付')) {
            const commCheck = contextState.checkAndRecordCommunication(handle.agent.session, currentCwd, userFacingExpression);
            if (commCheck.inject) {
              trailingBlocks.push({ type: 'text', text: userFacingExpression });
              trace?.('context.communication.injected', { sessionId: id, role, phase, reason: commCheck.reason, cwd: currentCwd });
            }
          }
        }
        // 用 DSH 消息 API 把本轮原样送入同一个 Agent 的收件箱。
        const baseContent = retryContent ?? [{ type: 'text', text }, ...attachments];
        const message = admitted || queued ? undefined : createUserMessage({
          content: withCorrections([...injectedBlocks, ...baseContent, ...trailingBlocks]), source: { kind: 'carry-step', step: order, commandId: command.commandId, ...(correctionSeq>=0?{correctionSeq}:{}) },
        });
        if (message) handle.agent.followup(message);
        else if(modern&&queued&&handle.agent.status==='idle'){
          // The host does not promise a wake for a cold, parked inbox. Re-admit
          // the same pending message only when it is the sole queued phase.
          const inbox=handle.agent.inbox;
          if(inbox.nextTurn.length!==1||inbox.nextStep.some(m=>m.source.kind!=='carry-correction'))
            throw new Error('恢复阶段时仍有其他待处理输入，请核对会话记录');
          if(!inbox.remove(queued.id))throw new Error('恢复阶段的待处理消息已变化');
          handle.agent.followup(queued);
        }
        const messageId = admitted ?? queued?.id ?? message?.id;
        if (!messageId) throw new Error('DSH 没有提供本轮消息的身份');
        const receipt = { childId: id, messageId };
        if(modern){
          if(!monitor||!writeRecord)throw new Error('缺少阶段交接记录或原生工作监听');
          const result=await settleStage(ctx,handle.agent,receipt,monitor,writeRecord,signal);
          if(result.status==='completed')return checkDecision(result.value);
          if(result.status==='stopped'&&result.reason==='missing-final-text')return checkDecision(undefined);
          throw new Error(phase+'：'+result.reason);
        }
        const observed = await readSettledEvents(receipt, command);
        if (observed.discarded) throw new Error('DSH 已取消本轮消息');
        // 只取这条消息对应的落盘轮次。正常结束但没有文本的轮次也可继续。
        const result = readTurnResult(observed.events, { ...receipt, claimedTurn: observed.claimedTurn });
        if (result.status === 'completed') {
          const delivered=observed.events.find(e=>e.type==='user/message'&&e.data.id===messageId);
          const applied=delivered?.type==='user/message'&&delivered.data.source.kind==='carry-step'?delivered.data.source.correctionSeq??-1:-1;
          return checkDecision({...result.value,source:{...result.value.source,correctionSeq:applied}});
        }
        if (result.status === 'stopped' && result.reason === 'missing-final-text') return checkDecision(undefined);
        throw new Error(phase + '：' + result.reason);
        } finally {stageNumber=0;offeredSources=[];}
      },
      async close(){
        try{
          if(modern)await ctx.subagents.drainDescendants([handle.agent]);
        }finally{
          try{await release(id);}finally{stageRoots.delete(id);monitor?.dispose();}
        }
      },
    };
  }

  function registerTaskTools(childCtx: Context,agent:Agent,command: CarryCommand, role: TaskRole,memorySources:()=>readonly number[],stageAvailable:()=>boolean,stagePhase:()=>number) {
    if (role === 'reviewer') {
      // CC-08: 收走 reviewer 全部调研与写工具，仅保留只读文本审阅；历史由原生 fork seed 对称继承。
      childCtx.tools.restrict?.({ allow: [] });
      childCtx.systemPrompt.section({
        name: 'carry-task-boundary',
        order: 81,
        interpolate: false,
        text: '## 独立只读检视边界\n\n仅对照用户原话、已继承的会话前文、适用记忆与历史决定审阅子代理交回的草稿，不另做调查、不修改文件，输出放行或具体疑点。',
      });
      return;
    }
    // CC-05: 先在 worker scope 屏蔽 carry-cognition / carry-remember（从目录与加载入口剔除），保留 guardWorkerSkill 作兜底。
    // worker 已通过原生 fork seed 继承完整父会话，不再注入原会话 ID、重复前文或额外历史翻查工具。
    shadowWorkerSkills(childCtx);
    childCtx.tools.guard?.(guardWorkerSkill);
    registerWorkMethods(childCtx,agent);
    const session = command.parent.session;
    const canAsk=!!(writeRecord&&command.taskIds);
    if(canAsk || command.relatedTo){
      registerCarryTasks(childCtx, command, () => readEntries?.(session) ?? readCarryEntries(session.snapshotEvents(), journal?.historyArchive()), caller => caller === agent && stageAvailable());
    }
    if(memoryActions)registerTaskRemember(childCtx,agent,command,memorySources,memoryActions);
    if(canAsk){
      registerTaskQuestion(childCtx,agent,command,role,stagePhase,stageAvailable,writeRecord,()=>ctx.sessions.flush(command.parent.session));
    }
    const taskGuides=[
      ...(canAsk?['- 需用户提供无法自行查明的信息、作出重要取舍或授权时，用 carry_ask_user 提交、carry_tasks 回查进展与答复。']:[]),
      ...(memoryActions?['- 按运行时上下文中的 Carry 长期记忆入口条件逐层读取适用要求；用户明确要求保存、修订或遗忘长期记忆时，用 carry_remember 提交对应原始消息；工作中确认未来会话有重要价值的认识时提交 note，说明依据和适用条件（新要求立即生效，不直接修改长期记忆文件）。']:[]),
    ];
    if(taskGuides.length){
      childCtx.systemPrompt.section({name:'carry-task-boundary',order:81,interpolate:false,text:'## Carry 工具边界\n\n'+taskGuides.join('\n')});
    }
  }

  // 兼容已保存的三会话工作流。
  async function openCarry(childId: SessionId, command: CarryCommand) {
    const { parent, signal } = command;
    signal.throwIfAborted();
    assertParent(parent);
    const entry = journal?.byChild(childId);
    if (!parent.ctx.get('sandboxPolicy') || entry?.member.role !== 'carry' ||
        entry.member.parentId !== parent.id || entry.run.id !== JSON.stringify([command.sessionId, command.commandId])) {
      throw new Error('Carry 会话不属于当前原聊天委托，或 DSH 沙箱不可用');
    }
    // 先查现有句柄和持久日志，恢复委托时复用相同 ID。
    if (resumed.has(childId) || await ctx.sessionPersistence.stat(childId, { signal })) {
      await resumeOwned(childId, parent.id, parent, signal);
      return;
    }
    const handle = await createOwned(childId, parent, parent, signal);
    // 等 Carry 会话通过宿主的落盘确认，再用它作为任务的父会话。
    if (!await ctx.sessions.flush(handle.agent.session)) throw new Error('Carry 会话尚未确认落盘');
  }

  async function enqueue({ parent, childId, first, message, signal, workflow }: EnqueueStep): Promise<Receipt> {
    signal.throwIfAborted();
    assertParent(parent);
    const parentId = workflow?.parentId ?? parent.id;
    if (first && (!workflow || workflow.role === 'carry')) {
      if (workflow && (!parent.ctx.get('sandboxPolicy') || parentId !== parent.id)) {
        throw new Error('原聊天没有可用的 DSH 沙箱策略或 Carry 父会话不符');
      }
      // 旧流程用 DSH 托管子代理入口，同时创建子代理并提交首轮消息，返回激活句柄和回执。
      const activation = await ctx.subagents.startActivation({
        provider: 'spawn', label: 'Carry Agent', childId, parent, delivery: 'caller', signal, prompt: message,
      });
      void activation.result.catch(() => {});
      initial.set(childId, activation);
      return { childId: activation.childId, messageId: activation.messageId };
    }

    let handle: AgentHandle;
    if (first && workflow) {
      const owner = journal?.byChild(parentId);
      if (!owner || owner.member.role !== 'carry' || owner.member.parentId !== parent.id ||
          owner.run.id !== journal?.byChild(childId)?.run.id) {
        throw new Error('专业 Agent 不属于当前 Carry 委托');
      }
      const carry = (await resumeOwned(parentId as SessionId, parent.id, parent, signal)).agent;
      handle = await createOwned(childId, carry, parent, signal);
    } else {
      handle = await resumeOwned(childId, parentId, parent, signal);
    }
    assertChild(handle.agent.session, parentId);
    if (workflow) {
      // 从原聊天取得沙箱服务，同时确认目标子会话也安装了该服务。
      const policy = parent.ctx.get('sandboxPolicy');
      if (!policy || !handle.agent.ctx.get('sandboxPolicy')) throw new Error('DSH 沙箱不可用');
      if (workflow.scope === 'workspace-write') {
        // 分别解析原聊天和执行会话的权限，核对执行会话的工作区与可写目录。
        const allowed = policy.resolve({ session: parent.session });
        const actual = policy.resolve({ session: handle.agent.session });
        const outsideWorkspace = actual.workspaceRoot && actual.additionalWritableRoots?.some(directory => {
          const path = relative(actual.workspaceRoot, directory);
          return isAbsolute(path) || path === '..' || path.startsWith('..' + sep);
        });
        if (workflow.role !== 'execution' || allowed.mode === 'read-only' || outsideWorkspace ||
            !allowed.workspaceRoot || allowed.workspaceRoot !== actual.workspaceRoot) {
          throw new Error('执行会话的写入范围超出原聊天当前授权');
        }
      }
      // 把本轮允许的范围写入目标会话，避免继承更宽的权限预设。
      appendDelegatedPolicyOverrides(handle.agent.session, {
        permissionPreset: undefined, approvalPolicy: undefined, sandboxMode: workflow.scope,
      });
    }
    // 用 DSH 的消息构造函数生成唯一消息 ID，并标记为 Carry 内部步骤。
    const prompt = createUserMessage({ content: message, source: { kind: 'carry-step' } });
    // 把消息放进目标 Agent 的收件箱，结果由日志和回执另行读取。
    handle.agent.followup(prompt);
    return { childId, messageId: prompt.id };
  }

  async function release(childId: SessionId) {
    const owned = resumed.get(childId);
    resumed.delete(childId);
    contextState.clear(childId);
    if (owned) {
      try {
        if (journal?.byChild(childId)) restrictWorkflowScope(owned.agent);
      } finally {
        // 释放插件持有的 Agent 句柄，由 DSH 收尾并关闭会话。
        await owned.dispose();
      }
    }
    const activation = initial.get(childId);
    initial.delete(childId);
    // 旧流程则释放 DSH 原生的子代理激活句柄。
    if (activation) await activation.dispose();
  }

  async function findReceipt(childId: SessionId, attemptId: string, command: CarryCommand) {
    // 先查 DSH 中的活动会话，已关闭时走持久日志。
    const live = ctx.sessions.get(childId);
    if (live) {
      assertChild(live, parentOf(childId, command));
      // 从活动会话的事件快照按尝试 ID 找对应的消息回执。
      const receipt = findRecordedReceipt(childId, attemptId, live.snapshotEvents());
      if (receipt) return receipt;
    }
    return findRecordedReceipt(childId, attemptId, await readStored(childId, command));
  }

  async function readSettledEvents(receipt: Receipt, command: CarryCommand): Promise<ObservedTurn> {
    const { childId, messageId } = receipt;
    const { parent, signal } = command;
    const key = keyOf(childId, messageId);
    let pending = Promise.withResolvers<void>();
    const wake = () => pending.resolve();
    // 目标会话出现轮次结束事件时，唤醒等待者检查结果。
    const offEvent = ctx.on('session/event', (session, event) => {
      if (session.id === childId && event.type === 'turn/end') wake();
    });
    // 目标会话关闭时唤醒等待者，让它改从持久日志读取。
    const offDisposed = ctx.on('session/disposed', session => {
      if (session.id === childId) wake();
    });
    // 监听该消息被丢弃的事件，避免继续等待不会产生的结果。
    const offDiscard = ctx.on('agent/inbox/discarded', event => {
      if (event.agent.id === childId && event.message.id === messageId) wake();
    });
    const abort = () => {
      try {
        const owned = resumed.get(childId);
        // 按句柄类型取消当前子会话：插件创建的 Agent 直接取消，旧托管子代理通过宿主中断。
        if (owned) owned.agent.cancel({ kind: 'user' });
        else ctx.subagents.interrupt(childId, { kind: 'ancestor', agent: parent });
      } catch (error) {
        ctx.logger?.warn('Carry 无法中断子会话：' + (error instanceof Error ? error.message : String(error)));
      } finally {
        wake();
      }
    };
    // 把原命令取消传给目标子会话，并立即处理已经取消的命令。
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
    try {
      while (true) {
        signal.throwIfAborted();
        const change = pending;
        const claimedTurn = claims.get(key);
        if (discarded.has(key)) return { discarded: true };
        // 先查 DSH 中的活动会话，已关闭时走持久日志。
        const live = ctx.sessions.get(childId);
        if (!live) return { events: await readStored(childId, command), claimedTurn };
        assertChild(live, parentOf(childId, command));
        // 读活动会话的事件快照，先确认这条消息对应轮次已结束。
        const events = live.snapshotEvents();
        if (readTurnResult(events, { ...receipt, claimedTurn }).status !== 'waiting') {
          try {
            // 等待 DSH 持久化这批事件，落盘后才把结果交给工作流。
            if (await ctx.sessions.flush(live)) return { events, claimedTurn };
            if (ctx.sessions.get(childId) === live) throw new Error('DSH 未确认本轮会话已落盘');
          } catch (error) {
            if (ctx.sessions.get(childId) === live) throw error;
          }
          // 子代理正常结束并脱离宿主时也会写入日志。
          // 如果内存中的会话句柄已失效，就从已保存的日志读取结果。
          const stored = await readStored(childId, command);
          return { events: stored, claimedTurn };
        }
        await change.promise;
        if (pending === change) pending = Promise.withResolvers<void>();
      }
    } finally {
      // 撤销宿主事件监听和取消监听，避免下次委托收到旧轮次的通知。
      offEvent();
      offDisposed();
      offDiscard();
      signal.removeEventListener('abort', abort);
      claims.delete(key);
      discarded.delete(key);
    }
  }

  return { observeClaim, observeDiscard, observeSessionEvent, contextState, openCarry, openTask, enqueue, findReceipt, readSettledEvents, release };
}
