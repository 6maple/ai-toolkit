import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { Session, SessionId, SessionSeq } from '@deepseek-ai/dsh-session';
import type { CommandInvocation } from '@deepseek-ai/dsh-commands';
import type { ContentBlock } from '@deepseek-ai/dsh-llm';
import type {} from '@deepseek-ai/dsh-jobs';
import { randomUUID } from 'node:crypto';
import { clearSessionMetrics, createDiagnostics, errorDetails, readSessionMetrics, recordAgentOptions, sessionFields, traceSessionEvent, traceWriter } from './diagnostics.mts';
import { mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createUserMessage } from '@deepseek-ai/dsh-llm';
import { bindCommand, makeCommandIngress } from './command.mts';
import { createCarryJobs } from './background.mts';
import { createDshHost, restrictWorkflowScope } from './dsh-host.mts';
import { createCarry } from './runtime.mts';
import { openJournal } from './run-control.mts';
import { createWorkflowCommand, resumeSavedWorkflow } from './workflow-host.mts';
import { registerCarryContext } from './shared-context.mts';
import { openRunStore } from './store.mts';
import { CarryMemoryService } from './memory-maintenance.mts';
import { createExternalMemoryRuntime } from './memory-external.mts';
import { createAssistantIngress } from './assistant-ingress.mts';
import { isCarryWorkSession,isOriginalAssistant } from './work-role.mts';
import { admitCorrection,correctionBlocks,readCorrections } from './corrections.mts';
import { parseAnswerInput,pendingQuestions,readQuestions,questionsBlockingWait } from './questions.mts';
import type { CarryCommand } from './types.mts';
import { publishCarryView, readCarryEntries, registerCarryView, taskIdFor, type CarryLogWriter, type Entry } from './carry-view.mts';

export const name = 'dsh-plugin-carry';
export const inject = ['agents', 'commands', 'sessions', 'sessionPersistence', 'subagents', 'tools', 'jobs', 'sessionProjections'];

interface CarryConfig { diagnosticsFile?:string; stateFile?: string; memoryRoot?: string; workflowPath?: string; memoryMaintenanceIntervalMs?: number; memoryMaintenanceMaxChars?: number; memoryMaintenanceAutomatic?: boolean; memoryMaintenancePreset?: string; memoryMaintenanceProvider?: string; memoryMaintenanceModel?: string; memoryMaintenancePermissionPreset?:string }

const PLUGIN_RECORD_HOST_PACKAGES = [
  '@deepseek-ai/dsh-session-store',
  '@deepseek-ai/dsh-session',
] as const;

export async function resolveHostPluginRecordWriter(
  resolveSpec: (specifier: string) => string,
  loadModule: (url: string) => Promise<Record<string, unknown>> = url => import(url),
): Promise<CarryLogWriter> {
  const checked: string[] = [];
  for (const specifier of PLUGIN_RECORD_HOST_PACKAGES) {
    let resolvedPath: string;
    try {
      resolvedPath = resolveSpec(specifier);
    } catch {
      checked.push(`${specifier}(未找到)`);
      continue;
    }
    const mod = await loadModule(pathToFileURL(resolvedPath).href);
    if (typeof mod.appendPluginRecord === 'function') return mod.appendPluginRecord as CarryLogWriter;
    checked.push(`${specifier}(缺少 appendPluginRecord)`);
  }
  throw new Error(`Carry 插件启动失败：无法从宿主解析 appendPluginRecord（已检查: ${checked.join(', ')}）`);
}

/** 严格遵循 SKILL.md“全程复用同一个子代理”：从同一父会话的已完成委托中找到最近可复用的空闲 worker。 */
export function findReusableWorkerId(entries: Record<string, Entry>, currentCommandId: string): SessionId | undefined {
  const busyWorkers = new Set<string>();
  for (const entry of Object.values(entries)) {
    if (entry.commandId === currentCommandId) continue;
    if (entry.status === 'running' || entry.status === 'waiting') {
      const workerId = taskIdFor(entry.request?.taskIds, 'worker');
      if (workerId) busyWorkers.add(workerId);
    }
  }
  let best: { workerId: string; seq: number; updatedAt: number } | undefined;
  for (const entry of Object.values(entries)) {
    if (entry.commandId === currentCommandId || entry.status !== 'completed') continue;
    const workerId = taskIdFor(entry.request?.taskIds, 'worker');
    if (!workerId || busyWorkers.has(workerId)) continue;
    const seq = entry.request?.seq ?? -1;
    const updatedAt = entry.updatedAt ?? 0;
    if (!best || seq > best.seq || (seq === best.seq && updatedAt > best.updatedAt)) {
      best = { workerId, seq, updatedAt };
    }
  }
  return best?.workerId as SessionId | undefined;
}

export async function apply(ctx: Context, config: CarryConfig = {}) {
  // 从宿主启动入口定位会话写入函数：DSH >= 0.3.0-rc.1 位于 @deepseek-ai/dsh-session-store，旧版位于 @deepseek-ai/dsh-session。
  const requireHost = createRequire(process.argv[1] ? resolve(process.argv[1]) : import.meta.url);
  const appendPluginRecord = await resolveHostPluginRecordWriter(specifier => requireHost.resolve(specifier));
  return installCarry(ctx, config, appendPluginRecord);
}

export async function installCarry(ctx: Context, config: CarryConfig, appendRecord: CarryLogWriter) {
  if (typeof appendRecord !== 'function') {
    throw new TypeError('Carry 插件启动失败：宿主未提供可用的 appendPluginRecord 函数');
  }
  const home = resolve(process.env.DSH_HOME?.trim() || join(homedir(), '.dsh'));
  config={...config,memoryRoot:resolve(config.memoryRoot ?? process.env.CARRY_BRAIN_ROOT ?? join(homedir(),'.carry-brain'))};
  const database = resolve(config.stateFile ?? join(home, 'storages', name, 'runs.sqlite'));
  // 先创建 SQLite 文件所在目录，首次加载插件时也能打开数据库。
  await mkdir(dirname(database), { recursive: true });
  const diagnosticsFile=resolve(config.diagnosticsFile??join(dirname(database),'diagnostics.jsonl'));
  const trace=createDiagnostics(diagnosticsFile,message=>ctx.logger?.warn(message));
  const writeRecord=traceWriter(appendRecord,trace);
  const traceSessions=new Set<string>();
  function traceAgent(session:Session){return traceSessions.has(session.id)||!!(session.header.parentSession&&traceSessions.has(session.header.parentSession));}
  function tracePublishedAgent(agent:Agent){return traceAgent(agent.session)||(config.workflowPath===undefined&&isOriginalAssistant(agent.session))||isCarryWorkSession(agent.session);}
  trace('carry.start',{database,diagnosticsFile,memoryRoot:config.memoryRoot??join(homedir(),'.carry-brain'),assistantIngress:config.workflowPath===undefined,maintenanceOwner:'independent-service'});
  // 单会话旧流程与当前流程各用自己的表，保存在同一个 SQLite 文件中。
  const store = openRunStore(database);
  const journal = openJournal(database);
  let projection: Awaited<ReturnType<typeof registerCarryView>> | undefined;
  const readEntries = (session: Session) => projection?.stateOf(session).entries ?? readCarryEntries(session.snapshotEvents(), journal.historyArchive());
  // 把 DSH 服务和消息构造函数交给适配层，用来管理会话、发送消息和读回执。
  const host = createDshHost(ctx, { store, createUserMessage, journal, writeRecord, readEntries, memoryRoot: config.memoryRoot,memoryActions:()=>maintenance,trace });
  // 新委托走 worker 与独立只读 reviewer 双会话；旧快照保留原引擎。
  const legacy = createCarry({ host, store, configPath: config.workflowPath });
  const saved = resumeSavedWorkflow(host, journal, writeRecord);
  const sequence = createWorkflowCommand(host);
  const runCarry: typeof sequence = command => {
    const id = JSON.stringify([command.sessionId, command.commandId]);
    if (journal.read(id)) return saved(command);
    return config.workflowPath !== undefined || store.load(id) ? legacy(command) : sequence(command);
  };
  const lifetime = new AbortController();
  // 原生命令只负责提交；工作与输出由 DSH 的后台任务承接。
  const jobs = createCarryJobs(ctx.jobs, runCarry, lifetime.signal, writeRecord,command=>ctx.sessions.flush(command.parent.session));
  const memoryRoot=resolve(config.memoryRoot ?? process.env.CARRY_BRAIN_ROOT ?? join(homedir(), '.carry-brain'));
  const maintenance=createExternalMemoryRuntime({ctx,root:memoryRoot,signal:lifetime.signal,writeRecord,
    async readImage(ref){const attachments=(ctx.get as unknown as (key:string)=>{readImage(ref:unknown):Promise<{data:Uint8Array;ref:{mediaType:string}}> }|undefined)?.call(ctx,'attachments');
      if(!attachments)throw Error('Original attachment service unavailable');return attachments.readImage(ref);}});
  if(ctx.reflect) new CarryMemoryService(ctx,maintenance);
  async function persist(command:CarryCommand){
    traceSessions.add(command.parent.id);
    trace('delegation.persist.begin',{sessionId:command.parent.id,commandId:command.commandId,sourceSeq:command.commandSeq,rawChars:command.rawInput.length,attachments:command.attachments?.length??0});
    if (config.workflowPath !== undefined) {
      if (command.attachments?.length) throw new Error('旧流程暂不支持附件，请使用默认流程');
      return;
    }
    command.signal.throwIfAborted();
    const entries = readEntries(command.parent.session);
    const existing = entries[command.commandId]?.request;
    if (existing) {
      command.taskIds = existing.taskIds as NonNullable<typeof command.taskIds>;
      if (existing.reusedWorker) command.reusedWorker = true;
    } else {
      const reusableCandidate = findReusableWorkerId(entries, command.commandId);
      const reusableStored = reusableCandidate
        ? await ctx.sessionPersistence.stat(reusableCandidate, { signal: command.signal }).catch(() => undefined)
        : undefined;
      const reusableWorker = reusableStored?.header.parentSession === command.parent.id ? reusableCandidate : undefined;
      command.taskIds = { worker: reusableWorker ?? randomUUID() as SessionId, reviewer: randomUUID() as SessionId };
      if (reusableWorker) command.reusedWorker = true;
      // DSH 会话同时保留原命令、附件引用及任务身份，刷新后才返回受理回执。
      publishCarryView(command, { kind: 'input', content: [...(command.attachments ?? [])],
        rawInput:command.rawInput, request: { seq: command.commandSeq, taskIds: command.taskIds, ...(command.reusedWorker?{reusedWorker:true}:{}), ...(command.instruction!==undefined?{instruction:command.instruction}:{}), ...(command.relatedTo!==undefined?{relatedTo:command.relatedTo}:{}), ...(command.sourceCallId!==undefined?{sourceCallId:command.sourceCallId}:{}) } }, writeRecord);
    }
    if (!await ctx.sessions.flush(command.parent.session)) {trace('delegation.persist.failed',{sessionId:command.parent.id,commandId:command.commandId});throw new Error('DSH 未确认 Carry 委托已保存');}
    trace('delegation.persist.confirmed',{sessionId:command.parent.id,commandId:command.commandId,taskIds:command.taskIds});
  }
  const ingress=makeCommandIngress(jobs.submit,persist);
  const assistant=createAssistantIngress({ctx,enabled:config.workflowPath===undefined,memoryRoot:config.memoryRoot,signal:lifetime.signal,
    readEntries:agent=>readEntries(agent.session),persist,submit:jobs.submit,
    remember:maintenance.submitExplicit,writeRecord,
    notifyCorrection,cancelInactive});
  async function notifyCorrection(agent:Agent,entry:Entry,row:ReturnType<typeof readCorrections>[number],signal:AbortSignal){
    if(!entry.request)return;
    for(const role of ['worker','reviewer'] as const){
      if((role==='worker'&&row.target==='reviewer')||(role==='reviewer'&&row.target==='worker'))continue;
      const id=taskIdFor(entry.request.taskIds,role);
      if(!id)continue;
      const target=ctx.agents.get(id as SessionId);
      if(target?.status==='running'&&target.session.header.parentSession===agent.id){
        target.inject(createUserMessage({source:{kind:'carry-correction',seq:row.seq},content:correctionBlocks([row])}));
      }
    }
    const current=readEntries(agent.session)[entry.commandId];
    if(current?.status==='waiting'){
      if(questionsBlockingWait(agent.session.snapshotEvents(),entry.commandId,current.waitingFor).length)return '仍有影响下一阶段的待答复问题。';
      const result=await jobs.resumeWaiting(recoverCommand(agent,current,signal),()=>{
        const latest=readEntries(agent.session)[entry.commandId];
        return latest?.status==='waiting'&&!questionsBlockingWait(agent.session.snapshotEvents(),entry.commandId,latest.waitingFor).length;
      });
      if(result.kind!=='success')throw new Error(result.text);
      return result.text;
    }
  }

  function recoverCommand(parent: Agent, entry: Entry, signal: AbortSignal) {
    const request = entry.request!;
    return bindCommand(parent, signal, {
      commandSeq: request.seq as SessionSeq, commandId: entry.commandId as CommandInvocation['commandId'],
      rawInput: entry.rawInput, attachments: entry.content as ContentBlock[],instruction:request.instruction,relatedTo:request.relatedTo,sourceCallId:request.sourceCallId,
      taskIds: request.taskIds as NonNullable<ReturnType<typeof bindCommand>['taskIds']>,
      ...(request.reusedWorker ? { reusedWorker: true } : {}),
    });
  }
  async function cancelInactive(agent:Agent,commandId:string,sourceSeq:number,signal:AbortSignal,callId?:string){
    signal.throwIfAborted();lifetime.signal.throwIfAborted();
    if(ctx.agents.get(agent.id)!==agent||!isOriginalAssistant(agent.session))throw new Error('只能由委托所属原助手取消');
    const event=agent.session.eventAt(sourceSeq as SessionSeq);
    if(!event||event.seq<agent.session.inheritedEventCount||
      !(event.type==='user/message'&&event.data.source.kind==='user'||
        event.type==='command/run'&&event.data.name==='carry-cancel'&&event.data.source.kind==='user'&&event.data.args?.trim()===commandId))
      throw new Error('未取得实际用户取消要求');
    const entries=readEntries(agent.session);
    const entry=Object.hasOwn(entries,commandId)?entries[commandId]:undefined;
    if(!entry?.request)throw new Error('未找到本助手对应委托');
    if(entry.status==='killed'&&entry.cancelSource?.seq===sourceSeq){
      if(!await ctx.sessions.flush(agent.session))throw new Error('取消记录未确认保存');
      return '该委托的取消已保存，实际已有成果保留。';
    }
    if(entry.status!=='waiting'&&entry.status!=='interrupted'&&entry.status!=='stopped')throw new Error('当前委托不处于可直接取消的等待或中断状态；运行中的任务使用原生停止能力');
    publishCarryView(recoverCommand(agent,entry,signal),{kind:'settled',status:'killed',text:entry.text,source:entry.deliverySource,cancelSource:{seq:sourceSeq,...(callId?{callId}:{})}},writeRecord);
    if(!await ctx.sessions.flush(agent.session))throw new Error('取消记录未确认保存');
    return '已取消该委托，保留实际已有成果；后续答复不会自动恢复它。';
  }
  function showInterruptions(agent: Agent) {
    if (!isOriginalAssistant(agent.session)) return;
    for (const entry of Object.values(readEntries(agent.session))) {
      if (entry.request && entry.status === 'running' && !jobs.isActive(agent.id, entry.commandId)) {
        publishCarryView(recoverCommand(agent, entry, lifetime.signal), {
          kind: 'settled', status: 'interrupted', text: 'Carry 委托已中断，可以继续',
        }, writeRecord);
      }
    }
  }
  const scoped = new Map<Agent, () => void>();
  const disposers: Array<() => void> = [];
  const add = (dispose: () => void) => disposers.push(dispose);
  function attachContext(agent: Agent) {
    if (scoped.has(agent)) return;
    const member = journal.byChild(agent.id)?.member;
    const parentId = member?.parentId ?? store.loadByChild(agent.id)?.parentId;
    if (parentId === undefined || agent.session.header.parentSession !== parentId) return;
    // 为旧委托恢复当时使用的只读设置与共享上下文工具。
    if (member) restrictWorkflowScope(agent);
    scoped.set(agent, registerCarryContext(agent, store, journal));
  }
  const close = async () => {
    trace('carry.stop.begin');
    lifetime.abort(new Error('Carry 插件已停止'));
    for (const dispose of disposers.reverse()) dispose();
    assistant.close();
    await jobs.drain();
    await maintenance.stop();
    for (const dispose of scoped.values()) dispose();
    // 运行中的委托收尾后关闭数据库连接。
    journal.close();
    store.close();
    trace('carry.stop.complete');
  };

  try {
    // 注册客户端可读取的任务与交付视图。
    projection = await registerCarryView(ctx, journal.historyArchive());
    // 从 DSH 会话事件记录 /carry 对应的原话位置。
    add(ctx.on('session/event', ingress.observe));
    add(ctx.on('session/event',assistant.observe));
    add(ctx.on('session/event',(session,event)=>{
      host.observeSessionEvent(session,event);
      if(traceAgent(session)){traceSessions.add(session.id);traceSessionEvent(trace,session,event);}
    }));
    add(ctx.on('agent/error',({agent,turn,step,error})=>{
      if(traceAgent(agent.session))trace('agent.error',{...sessionFields(agent.session),turn,step,...errorDetails(error)});
    }));
    add(ctx.on('agent/inbox/claimed',assistant.claim));
    // 记录目标消息被哪一轮消费，用于定位应交回的结果。
    add(ctx.on('agent/inbox/claimed', host.observeClaim));
    // 记录入队消息被丢弃，等待结果时会据此结束本轮。
    add(ctx.on('agent/inbox/discarded', host.observeDiscard));
    // 创建或恢复子会话时，挂载属于该委托的共享工具。
    add(ctx.on('agent/created', async ({ agent }) => {
      recordAgentOptions(agent.id, agent.options);
      if(tracePublishedAgent(agent)){
        traceSessions.add(agent.id);
        const reasoningEffort = readSessionMetrics(agent.id)?.reasoningEffort;
        trace('agent.created',{...sessionFields(agent.session),provider:agent.options?.provider,model:agent.options?.model,...(reasoningEffort?{reasoningEffort}:{})});
      }
      await assistant.attach(agent);
      attachContext(agent);
      showInterruptions(agent);
      maintenance.kick();
      return undefined;
    }));
    // 子会话被宿主释放时，撤销它的工具和守卫。
    add(ctx.on('agent/disposed', ({ agent }) => {
      if(traceAgent(agent.session))trace('agent.disposed',sessionFields(agent.session));
      traceSessions.delete(agent.id);
      clearSessionMetrics(agent.id);
      assistant.detach(agent);
      scoped.get(agent)?.();
      scoped.delete(agent);
    }));
    // 插件热加载时，也给已经存在的 Carry 子会话补上工具。
    for (const agent of ctx.agents.list()) {
      recordAgentOptions(agent.id, agent.options);
      if(tracePublishedAgent(agent))traceSessions.add(agent.id);
      await assistant.attach(agent);
      attachContext(agent);
      showInterruptions(agent);
    }
    maintenance.kick();
    // 向 DSH 注册原生 /carry 命令，处理函数的返回值由宿主交回原聊天。
    add(ctx.commands.register({
      name: 'carry',
      description: '把委托交给 Carry Agent',
      input: { hint: '<要委托的工作>', attachments: true },
      handler(invocation){
        if(isCarryWorkSession(invocation.agent.session))return {kind:'error',text:'请在原助手提交委托'};
        return ingress.handle(invocation);
      },
    }));
    add(ctx.commands.register({
      name: 'carry-continue', description: '继续本会话的中断、未完成或已取得全部答复的委托', input: { hint: '<委托编号或 all>' },
      handler({ agent, rawInput, signal }) {
        if(isCarryWorkSession(agent.session))return {kind:'error',text:'请在原助手继续委托'};
        const target = rawInput.trim();
        const candidates = Object.values(readEntries(agent.session))
          .filter(entry => entry.request && (entry.status === 'interrupted' || entry.status==='stopped' || entry.status==='failed' || (entry.status==='waiting'&&!questionsBlockingWait(agent.session.snapshotEvents(),entry.commandId,entry.waitingFor).length)) && (target === 'all' || target === entry.commandId));
        if (!candidates.length) return { kind: 'error', text: '没有可继续的委托' };
        const failed: string[] = [];
        for (const entry of candidates) {
          try { jobs.submit(recoverCommand(agent, entry, signal)); }
          catch (error) { failed.push(`${entry.title}：${error instanceof Error ? error.message : String(error)}`); }
        }
        const count = candidates.length - failed.length;
        const text = `已继续 ${count} 件 Carry 委托` + (failed.length ? '\n' + failed.join('\n') : '');
        return { kind: count ? 'success' : 'error', text };
      },
    }));
    add(ctx.commands.register({
      name:'carry-stop',description:'停止本助手当前正在运行的委托，保留成果以便继续',
      input:{hint:'<委托编号>'},
      handler({agent,rawInput}){
        if(ctx.agents.get(agent.id)!==agent||!isOriginalAssistant(agent.session))return {kind:'error',text:'请在原助手停止委托'};
        const commandId=rawInput.trim(),entry=readEntries(agent.session)[commandId];
        if(!entry?.request||entry.status!=='running')return {kind:'error',text:'没有可停止的运行中委托'};
        const result=jobs.stop(agent.id,commandId);
        trace('delegation.stop.requested',{sessionId:agent.id,commandId,kind:result.kind});
        return result;
      },
    }));
    add(ctx.commands.register({
      name:'carry-answer',description:'向本助手已有待决定问题提交真实答复',
      input:{hint:'<问题编号> <答复>'},
      async handler({agent,rawInput,commandId,signal,attachments}){
        try{
          if(ctx.agents.get(agent.id)!==agent||!isOriginalAssistant(agent.session))throw new Error('只能由问题所属原助手提交答复');
          if(attachments.length)throw new Error('本命令只接受文字答复；附件请通过原助手自然交流提交');
          const input=parseAnswerInput(rawInput);
          const events=agent.session.snapshotEvents();
          const original=events.findLast(e=>e.type==='command/run'&&e.data.name==='carry-answer'&&e.data.commandId===commandId&&e.data.source.kind==='user'&&e.data.args===rawInput);
          if(!original||original.seq<agent.session.inheritedEventCount)throw new Error('找不到真实 /carry-answer 原始消息');
          const entry=Object.values(readEntries(agent.session)).find(e=>e.request&&readQuestions(events,e.commandId).some(q=>q.id===input.questionId));
          if(!entry)throw new Error('未找到本助手对应的实际问题');
          const row=await admitCorrection({agent,entry,sourceSeq:original.seq,questionId:input.questionId,writeRecord,flush:()=>ctx.sessions.flush(agent.session)});
          let next='';
          try{next=await notifyCorrection(agent,entry,row,signal)??'';}
          catch(error){ctx.logger?.warn('答复已保存，恢复未成功：'+String(error));next='答复已保存，恢复未成功，可继续该委托。';}
          return {kind:'success',text:'实际答复已保存。'+next};
        }catch(error){return {kind:'error',text:String(error)};}
      },
    }));
    add(ctx.commands.register({
      name:'carry-cancel',description:'取消本助手已等待决定或已中断的委托',
      input:{hint:'<委托编号>'},
      async handler({agent,rawInput,commandId,signal}){
        try{
          const event=agent.session.snapshotEvents().findLast(e=>e.type==='command/run'&&e.data.name==='carry-cancel'&&e.data.commandId===commandId&&e.data.source.kind==='user'&&e.data.args===rawInput);
          if(!event)throw new Error('找不到真实 /carry-cancel 原始消息');
          return {kind:'success',text:await cancelInactive(agent,rawInput.trim(),event.seq,signal)};
        }catch(error){return {kind:'error',text:String(error)};}
      },
    }));
    add(ctx.commands.register({
      name: 'carry-memory', description: '提交一次手动会话扫描',
      async handler({ agent }) {
        try { return { kind: 'success', text: await maintenance.maintain(agent) }; }
        catch (error) { return { kind: 'error', text: String(error) }; }
      },
    }));
    add(ctx.commands.register({
      name:'carry-memory-status',description:'查看统一记忆服务近期请求回执',
      async handler({agent}){
        if(ctx.agents.get(agent.id)!==agent||!isOriginalAssistant(agent.session))return {kind:'error',text:'请在原助手查看全局维护状态'};
        const rows=await maintenance.status();
        return {kind:'success',text:['全局记忆维护请求（最近10项；回执不代表服务当前在线）',
          ...rows.map(r=>[r.id,r.kind,r.state,r.updatedAt,r.report??''].filter(Boolean).join(' · ')),
          '手动扫描：/carry-memory；指定请求可用 carry-memory status 查询'].join('\n')};
      },
    }));
    // 将清理函数交给 Cordis，卸载或热重载时调用。
    ctx.effect(() => close, 'Carry runtime');
    trace('carry.ready',{diagnosticsFile});
  } catch (error) {
    trace('carry.install.failed',errorDetails(error));
    await close();
    throw error;
  }
}
