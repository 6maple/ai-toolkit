import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  createAgentSession, createToolSearchExtension, DefaultResourceLoader, defineTool, getAgentDir, ModelRuntime, SessionManager,
  type ExtensionAPI, type ExtensionContext, type ExtensionToolContext, type SessionEntry, type ToolDefinition,
} from '@earendil-works/pi-coding-agent';
import { Type } from 'typebox';
import { resolveMemoryScope } from '../dsh-plugin-carry/src/memory-store.mts';
import type { Material } from './memory.ts';
import { submitPiNativeMemory } from './native-submission.ts';
import { createReceiptReader } from '../carry-memory-cli/src/receipts.mjs';
import { isFinalSuccessfulToolCall } from './finish-policy.ts';
import { memoryPrompt, runCognition, type Image, type Source } from './workflow.ts';

const modeEntry = 'carry-pi-mode';
const sourceEntry = 'carry-pi-source';
const resultEntry = 'carry-pi-result';
const questionEntry = 'carry-pi-answer';
const runToolName = 'carry_run';
const investigationTools = ['read', 'grep', 'find', 'ls'];
const coreToolNames = new Set([...investigationTools, 'bash', 'powershell', 'edit', 'write']);
const receipt = (text: string) => ({content: [{type: 'text' as const, text}], details: undefined});
type ChildSendOptions = {activeTools?: string[]; requireText?: boolean};
type PreparedCognition = {material: Material; sessionManager: SessionManager};
type CognitionRun = PreparedCognition & {started: boolean};
type ChildOptions = {
  toolSearch?: boolean;
  finishToolName?: string;
  cognitionSession?: SessionManager;
  signal?: AbortSignal;
};

function inheritedEntry(entry: SessionEntry): SessionEntry {
  if (entry.type !== 'custom') return entry;
  if (entry.customType === sourceEntry) {
    const source = entry.data as (Source & {native?: boolean}) | undefined;
    if (!source || source.native || typeof source.text !== 'string') return entry;
    const {id, parentId, timestamp} = entry;
    return {id, parentId, timestamp, type: 'message', message: {
      role: 'user', timestamp: Date.parse(timestamp),
      content: [{type: 'text', text: source.text}, ...(source.images ?? [])],
    }};
  }
  if (entry.customType === questionEntry) {
    const data = entry.data as {question?: string; answer?: string} | undefined;
    if (typeof data?.question !== 'string' || typeof data.answer !== 'string') return entry;
    const {id, parentId, timestamp} = entry;
    return {id, parentId, timestamp, type: 'custom_message', customType: questionEntry, display: false,
      content: `助手确认：${data.question}\n用户答复：${data.answer}`};
  }
  return entry;
}

function forkCognitionSession(ctx: ExtensionContext, previous: SessionEntry[]) {
  const parent = ctx.sessionManager;
  const options = {parentSession: parent.getSessionFile()};
  const blank = SessionManager.inMemory(ctx.cwd, options);
  const header = blank.getHeader();
  if (!header) throw new Error('Pi 未创建认知会话的头记录');
  const branch = structuredClone(previous).map(inheritedEntry);
  return SessionManager.inMemory(ctx.cwd, options, [header, ...branch]);
}

function messageText(content: string | readonly {type: string; text?: string}[]) {
  return typeof content === 'string' ? content : content.map(block => block.type === 'text' ? block.text : '').join('');
}

function precedingExchange(previous: SessionEntry[]) {
  const lines: string[] = [];
  for (const entry of previous.toReversed()) {
    if (entry.type === 'custom' && entry.data && typeof entry.data === 'object') {
      const data = entry.data as Record<string, unknown>;
      if (entry.customType === resultEntry && typeof data.text === 'string') lines.unshift(`Carry 委托：${data.text}`);
      if (entry.customType === questionEntry && typeof data.question === 'string' && typeof data.answer === 'string') {
        lines.unshift(`助手确认：${data.question}\n用户答复：${data.answer}`);
      }
      if (entry.customType === sourceEntry && !data.native && typeof data.text === 'string') {
        lines.unshift(`用户：${data.text}`);
        break;
      }
    }
    if (entry.type !== 'message') continue;
    const {message} = entry;
    if (message.role === 'user' || message.role === 'assistant') {
      const text = messageText(message.content);
      if (text) lines.unshift(`${message.role === 'user' ? '用户' : '助手'}：${text}`);
      if (message.role === 'user') break;
    }
  }
  return lines.join('\n\n');
}

function customData<T>(ctx: ExtensionContext, kind: string) {
  const entry = ctx.sessionManager.getBranch().findLast(item => item.type === 'custom' && item.customType === kind);
  return entry?.type === 'custom' ? entry.data as T : undefined;
}

function inheritedTools(pi: ExtensionAPI, parent: ExtensionToolContext) {
  const active = new Set(pi.getActiveTools());
  const callable = new Set(parent.tools.map(tool => tool.name));
  return pi.getAllTools().filter(tool => active.has(tool.name) && callable.has(tool.name) &&
    tool.name !== 'tool_search' && (tool.sourceInfo.source === 'builtin' || coreToolNames.has(tool.name))).map(tool =>
    defineTool({
      name: tool.name, label: tool.name, description: tool.description, parameters: tool.parameters,
      promptSnippet: tool.description.split('\n', 1)[0],
      promptGuidelines: tool.promptGuidelines,
      namespace: tool.namespace,
      annotations: tool.annotations,
      async execute(_id, args, signal, onUpdate) {
        const outcome = await parent.executeTool(tool.name, args, {signal, onUpdate});
        if (outcome.isError) throw new Error(messageText(outcome.result.content) || `Pi 工具执行失败：${tool.name}`);
        return outcome.result;
      },
    }));
}

function rememberTool(submit: (raw: string, ctx: ExtensionContext, note?:string) => Promise<string>) {
  return defineTool({
    name: 'carry_remember', label: '提交长期记忆',
    description: '提交长期记忆：明确要求保存、修订或遗忘时提交整条用户原话；主动确认长期有效认识时同时填写 note（对象、依据、结论与适用条件）。回执区分受理与实际保存。',
    exposure: 'deferred',
    parameters: Type.Object({rawInput: Type.String({description: '整条用户原话，保留原文。'}),note:Type.Optional(Type.String({minLength:1}))}),
    async execute(_id, args, _signal, _update, ctx) { return receipt(await submit(args.rawInput, ctx,args.note)); },
  });
}

export default function carry(pi: ExtensionAPI) {
  const root = resolve(process.env.CARRY_PI_MEMORY_ROOT || process.env.CARRY_BRAIN_ROOT || join(homedir(), '.carry-brain'));
  const readReceipts=createReceiptReader(root,'pi');
  let receiptTimer:ReturnType<typeof setInterval>|undefined,receiptPoll:Promise<void>|undefined;
  const lifetime = new AbortController();
  let active: ExtensionContext | undefined;
  let rememberDiscoveryAvailable = false;
  let work: Promise<string> | undefined;
  let current: CognitionRun | undefined;
  const pending: {material: Material; carry: boolean}[] = [];
  const observed = new Map<string, Material>();

  const owner = (ctx: ExtensionContext) => ctx.sessionManager.getSessionId();
  const enabled = (ctx: ExtensionContext) => customData<boolean>(ctx, modeEntry) ?? false;

  function enableRunTool(enable: boolean) {
    const activeNames = pi.getActiveTools();
    if (activeNames.includes(runToolName) === enable) return;
    pi.setActiveTools(enable ? [...activeNames, runToolName] : activeNames.filter(name => name !== runToolName));
  }

  function publish(target: string, text: string, kind: string) {
    if (active && owner(active) === target) {
      pi.sendMessage({customType: kind, content: text, display: true});
    }
  }

  async function openChild(
    ctx: ExtensionContext,
    cwd: string,
    systemPrompt: string,
    tools: ToolDefinition[],
    options: ChildOptions = {},
  ) {
    lifetime.signal.throwIfAborted();
    options.signal?.throwIfAborted();
    if (!ctx.model) throw new Error('请先在 Pi 选择模型');
    const agentDir = getAgentDir();
    // Pi 1.8.0's SDK requires ModelRuntime; ExtensionContext exposes ModelRegistry.
    // Reuse Pi's agent files and copy registered extension providers into the child runtime.
    const modelRuntime = await ModelRuntime.create({
      authPath: join(agentDir, 'auth.json'),
      modelsPath: join(agentDir, 'models.json'),
      refreshOnCreate: false,
    });
    for (const providerId of ctx.modelRegistry.getRegisteredProviderIds()) {
      const nativeProvider = ctx.modelRegistry.getRegisteredNativeProvider(providerId);
      if (nativeProvider) {
        modelRuntime.registerNativeProvider(nativeProvider);
      } else {
        const config = ctx.modelRegistry.getRegisteredProviderConfig(providerId);
        if (config) modelRuntime.registerProvider(providerId, config);
      }
    }
    const resourceLoader = new DefaultResourceLoader({
      cwd,
      agentDir,
      noExtensions: true,
      ...(options.toolSearch ? {extensionFactories: [createToolSearchExtension()]} : {}),
      ...(options.cognitionSession
        ? {appendSystemPromptOverride: (base: string[]) => [...base, systemPrompt]}
        : {systemPromptOverride: () => systemPrompt}),
    });
    await resourceLoader.reload();
    const sessionManager = options.cognitionSession ?? SessionManager.inMemory(cwd);
    const allowedTools = [
      ...(options.cognitionSession ? [] : investigationTools),
      ...(options.toolSearch ? ['tool_search'] : []),
      ...tools.map(tool => tool.name),
    ];
    const {session} = await createAgentSession({cwd, agentDir, model: ctx.model, modelRuntime,
      thinkingLevel: pi.getThinkingLevel(), resourceLoader, sessionManager,
      tools: allowedTools, customTools: tools});
    if (options.toolSearch) {
      // SDK child sessions need the inline discovery extension bound explicitly.
      try {
        await session.bindExtensions({});
      } catch (error) {
        session.dispose();
        throw error;
      }
      if (!session.getAllTools().some(tool => tool.name === 'tool_search')) {
        session.dispose();
        throw new Error('Pi SDK 未能加载 tool_search，认知会话无法按需发现工具');
      }
    }
    const customNames = new Set(tools.map(tool => tool.name));
    const baseActiveTools = options.cognitionSession
      ? tools.filter(tool => tool.exposure === undefined || tool.exposure === 'direct').map(tool => tool.name)
      : session.getActiveToolNames().filter(name => name !== 'tool_search' && !customNames.has(name));
    let finishCalled = false;
    let finishAccepted = false;
    const finishToolName = options.finishToolName;
    if (finishToolName) {
      // Preserve AgentSession's own boundary callback before adding the commit guard.
      const previousFinishTurn = session.agent.finishTurn;
      session.agent.finishTurn = async (turn, signal) => {
        const previousDecision = await previousFinishTurn?.(turn, signal);
        const toolCalls = turn.message.content.filter(block => block.type === 'toolCall');
        if (!toolCalls.some(block => block.name === finishToolName)) return previousDecision ?? undefined;
        finishCalled = true;
        finishAccepted = isFinalSuccessfulToolCall(toolCalls, turn.toolResults, finishToolName);
        return {action: 'end'};
      };
    }
    const abort = () => { void session.abort(); };
    lifetime.signal.addEventListener('abort', abort, {once: true});
    options.signal?.addEventListener('abort', abort, {once: true});
    return {
      sessionId: sessionManager.getSessionId(),
      async send(prompt: string, images?: Image[], sendOptions: ChildSendOptions = {}) {
        lifetime.signal.throwIfAborted();
        options.signal?.throwIfAborted();
        if (sendOptions.activeTools) {
          // Deferred tools remain registered but hidden unless this stage selects them.
          session.setActiveToolsByName([...baseActiveTools, ...sendOptions.activeTools]);
          const activeNames = new Set(session.getActiveToolNames());
          const missing = sendOptions.activeTools.filter(name => !activeNames.has(name));
          if (missing.length) throw new Error(`Pi SDK 未能提供阶段工具：${missing.join('、')}`);
        }
        finishCalled = false;
        finishAccepted = false;
        await session.prompt(prompt, {images, expandPromptTemplates: false});
        lifetime.signal.throwIfAborted();
        options.signal?.throwIfAborted();
        const final = session.messages.at(-1);
        if (options.finishToolName && finishCalled) {
          if (!finishAccepted || final?.role !== 'toolResult' ||
            final.toolName !== options.finishToolName || final.isError) {
            throw new Error('记忆提交工具不是本轮最后一个成功的工具操作，未接受提交');
          }
          return '';
        }
        if (final?.role !== 'assistant' || final.stopReason !== 'stop') {
          const reason = final?.role === 'assistant' ? final.errorMessage ?? final.stopReason : '缺少最终助手消息';
          throw new Error(reason);
        }
        const text = messageText(final.content).trim();
        if (!text && sendOptions.requireText !== false) throw new Error('模型未返回阶段正文');
        return text;
      },
      dispose() {
        lifetime.signal.removeEventListener('abort', abort);
        options.signal?.removeEventListener('abort', abort);
        session.dispose();
      },
    };
  }

  function pollExternalReceipts(){
    if(!active||!active.isIdle()||lifetime.signal.aborted)return Promise.resolve();
    if(receiptPoll)return receiptPoll;
    const ctx=active,target=owner(ctx);
    receiptPoll=(async()=>{
      const rows=await readReceipts();
      if(active!==ctx||owner(ctx)!==target||!ctx.isIdle()||lifetime.signal.aborted)return;
      const seen=new Set(ctx.sessionManager.getEntries().flatMap(entry=>{
        if(entry.type!=='custom_message'||!['carry-memory-result','carry-memory-error'].includes(entry.customType))return [];
        const data=entry.details as {receiptId?:string;receiptUpdatedAt?:string}|undefined;
        return data?.receiptId&&data.receiptUpdatedAt?[data.receiptId+':'+data.receiptUpdatedAt]:[];
      }));
      for(const r of rows){
        if(r.owner!==target||seen.has(r.id+':'+r.updatedAt))continue;
        if(active!==ctx||owner(ctx)!==target||!ctx.isIdle()||lifetime.signal.aborted)return;
        const failed=r.state!=='completed';
        pi.sendMessage({customType:failed?'carry-memory-error':'carry-memory-result',display:true,
          content:(failed?'记忆维护未完成：':'长期记忆维护已完成：')+(r.report??r.state),
          details:{receiptId:r.id,receiptUpdatedAt:r.updatedAt}},{triggerTurn:false});
      }
    })().catch(error=>{if(active===ctx)ctx.ui.notify(String(error),'warning')}).finally(()=>{receiptPoll=undefined});
    return receiptPoll;
  }

  async function remember(material: Material | undefined, raw: string,note?:string) {
    if (!material?.source.text.trim() || material.source.text !== raw) {
      throw new Error('与本轮实际用户原话不一致，请原样提交整条用户消息');
    }
    if(note!==undefined&&!note.trim())throw Error('主动记忆认识为空');
    const request=await submitPiNativeMemory(root,material,raw,note);
    if (request.state === 'completed') return request.report ?? '该请求已完成。';
    if (request.state === 'failed'||request.state==='rejected') return `此前维护未完成（${request.id}）。${request.report ?? ''}`;
    void pollExternalReceipts();
    return `已受理长期记忆请求（${request.id}），保存结果随后单独回执。`;
  }

  async function cognition(ctx: ExtensionToolContext, {material, sessionManager}: PreparedCognition, signal?: AbortSignal) {
    const {source} = material;
    let missingAnswer = false;
    const ask = defineTool({
      name: 'carry_ask_user', label: '向用户确认',
      description: '经过调查后，向原对话确认会影响委托且只有用户才能澄清或决定的问题。返回用户实际答复；无法取得答复时返回失败状态。',
      exposure: 'deferred',
      parameters: Type.Object({question: Type.String({description: '需要向原对话用户确认的具体问题。'})}),
      async execute(_id, args, signal) {
        if (!ctx.hasUI || !active || owner(active) !== source.owner) {
          missingAnswer = true;
          return {...receipt('此会话无法取得用户答复。'), isError: true};
        }
        const answer = await ctx.ui.input(args.question, undefined, {signal});
        if (!answer?.trim()) {
          missingAnswer = true;
          return {...receipt('用户未提交答复。'), isError: true};
        }
        const clarification = {question: args.question, answer};
        (material.answers ??= []).push(clarification);
        pi.appendEntry(questionEntry, {sourceId: source.id, ...clarification});
        return receipt(answer);
      },
    });
    const scope = await resolveMemoryScope(source.cwd, root);
    const tools = [...inheritedTools(pi, ctx), ask, rememberTool((raw,_ctx,note) => remember(material, raw,note))];
    const child = await openChild(ctx, source.cwd, await memoryPrompt(scope), tools, {
      toolSearch: true,
      cognitionSession: sessionManager,
      signal,
    });
    try {
      const text = await runCognition({source,
        async send(step, prompt, images) {
          ctx.ui.setStatus('carry', `Carry ${step.toUpperCase()}`);
          let text: string;
          try {
            // C1 only prepares; C2 enables discovery and later stages retain discovered tools.
            const stageTools = step === 'c1' ? [] : step === 'c2' ? ['tool_search'] : undefined;
            text = await child.send(prompt, images, {activeTools: stageTools});
          } catch (error) { throw new Error(step.toUpperCase() + '：' + String(error)); }
          if (missingAnswer) throw new Error('仍在等待用户澄清。');
          return text;
        },
      });
      if (active && owner(active) === source.owner) {
        pi.appendEntry(resultEntry, {sourceId: source.id, text});
      }
      return text;
    } finally { ctx.ui.setStatus('carry', undefined); child.dispose(); }
  }

  pi.registerTool(defineTool({
    name: runToolName, label: '启动 Carry 认知',
    description: '启动当前用户委托的 Carry 认知，完成后返回核实过的任务说明。',
    promptSnippet: '启动本轮 Carry 认知。',
    promptGuidelines: ['调用 carry_run 启动本轮认知。使用返回的任务说明回复用户。'],
    parameters: Type.Object({}),
    defaultActive: false,
    exposure: 'model-only',
    executionMode: 'sequential',
    prepareLoadout: ({declared}) => ({hiddenDeclarations: declared.filter(tool => tool.name !== runToolName).map(tool => tool.name)}),
    async execute(_id, _args, signal, _update, ctx) {
      const run = current;
      if (!run || run.material.source.owner !== owner(ctx)) throw new Error('当前会话没有待启动的 Carry 委托');
      if (run.started) throw new Error('本轮 Carry 已启动');
      run.started = true;
      work = cognition(ctx, run, signal);
      try {
        return receipt(await work);
      } finally {
        work = undefined;
      }
    },
  }));

  pi.registerCommand('carry', {
    description: '开启或退出本会话的 Carry 模式',
    async handler(args, ctx) {
      if (args.trim()) { ctx.ui.notify('请先单独发送 /carry，再发送委托。', 'info'); return; }
      const next = !enabled(ctx);
      pi.appendEntry(modeEntry, next);
      ctx.ui.notify(next ? 'Carry 已开启。' : 'Carry 已退出。', 'info');
    },
  });

  pi.on('session_start', (_event, ctx) => {
    active = ctx;
    current = undefined;
    pending.length = 0;
    observed.clear();
    // Keep the discovery entry available while removing the deferred memory tool on session start.
    const toolSearchRegistered = pi.getAllTools().some(tool => tool.name === 'tool_search');
    const activeTools = pi.getActiveTools().filter(name => name !== 'carry_remember' && name !== runToolName);
    if (toolSearchRegistered) pi.setActiveTools([...activeTools, 'tool_search']);
    else pi.setActiveTools(activeTools);
    rememberDiscoveryAvailable = pi.getActiveTools().includes('tool_search');
    if (!rememberDiscoveryAvailable) {
      ctx.ui.notify('Pi 的 tool_search 当前不可用，Carry 无法按需提供长期记忆保存工具。', 'warning');
    }
    if(!receiptTimer)receiptTimer=setInterval(()=>{void pollExternalReceipts()},3000).unref();
    void pollExternalReceipts();
  });
  pi.on('session_shutdown', async () => {
    lifetime.abort();
    await work?.catch(() => {});
    if(receiptTimer)clearInterval(receiptTimer);
    await receiptPoll;
  });

  pi.on('input', (event, ctx) => {
    if (event.source === 'extension') return;
    active = ctx;
    const material: Material = {
      source: {owner: owner(ctx), id: randomUUID(), cwd: ctx.cwd, text: event.text, images: event.images},
      preceding: '',
    };
    pending.push({material, carry: enabled(ctx)});
  });
  pi.on('message_end', (event, ctx) => {
    if (event.message.role !== 'user') return;
    const target = owner(ctx);
    observed.delete(target);
    const {content, timestamp} = event.message;
    const raw = messageText(content);
    const index = pending.findIndex(({material}) => material.source.owner === target && material.source.text === raw);
    if (index < 0) return;
    const [{material, carry}] = pending.splice(index, 1);
    const branch = ctx.sessionManager.getBranch();
    const userEntry = branch.findLastIndex(entry => entry.type === 'message' && entry.message.role === 'user' &&
      entry.message.timestamp === timestamp && messageText(entry.message.content) === raw);
    const previous = userEntry < 0 ? branch : branch.slice(0, userEntry);
    material.preceding = precedingExchange(previous);
    material.evidence=previous.flatMap((entry,seq)=>entry.type==='message'&&['user','assistant','toolResult'].includes(entry.message.role)?[{seq,text:JSON.stringify(entry,null,2)}]:[]);
    observed.set(target, material);
    pi.appendEntry(sourceEntry, {...material.source, native: true});
    if (current?.material.source.owner === target && !current.started) {
      publish(target, 'Carry 未启动（上一条委托未调用认知入口）。', 'carry-error');
    }
    current = carry ? {material, sessionManager: forkCognitionSession(ctx, previous), started: false} : undefined;
    enableRunTool(carry);
  });
  pi.on('before_agent_start', async (event, ctx) => {
    if (event.messageType === 'user' && pending.some(({material: {source}, carry}) =>
      carry && source.owner === owner(ctx) && source.text === event.prompt)) {
      enableRunTool(true);
      return;
    }
    const memoryInstructions = await memoryPrompt(await resolveMemoryScope(ctx.cwd, root));
    const unavailable = !rememberDiscoveryAvailable || !pi.getActiveTools().includes('tool_search')
      ? '\n\n当前会话未启用 Pi tool_search，carry_remember 不可发现。用户要求保存或修订记忆时，告知当前功能不可用，不要声称已受理或已保存。'
      : '';
    return {systemPrompt: `${event.systemPrompt}\n\n${memoryInstructions}${unavailable}`};
  });
  pi.on('agent_settled', (_event, ctx) => {
    const run = current;
    if (!run || run.material.source.owner !== owner(ctx)) return;
    current = undefined;
    enableRunTool(false);
    if (!run.started) publish(owner(ctx), 'Carry 未启动（本轮未调用认知入口）。', 'carry-error');
  });
  pi.on('tool_execution_end', event => {
    if (event.toolName === 'carry_remember' && !event.isError) {
      pi.setActiveTools(pi.getActiveTools().filter(name => name !== 'carry_remember'));
    }
  });
  pi.registerTool(rememberTool((raw, ctx,note) => remember(observed.get(owner(ctx)), raw,note)));
}
