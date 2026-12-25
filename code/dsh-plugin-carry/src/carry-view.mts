import { pluginRecordOf } from '@deepseek-ai/dsh-session-store';
import type { appendPluginRecord } from '@deepseek-ai/dsh-session-store';
import type { SessionEvent } from '@deepseek-ai/dsh-session';
import type {} from '@deepseek-ai/dsh-commands';
import type {} from '@deepseek-ai/dsh-jobs';
import type { Context } from '@deepseek-ai/cordis';
import type { SessionProjectionSummaryExcluded } from '@deepseek-ai/dsh-session-projection/types';
import type { Session as WorkflowSession } from './workflow-ports.mts';
import type { CarryCommand } from './types.mts';
import { z } from 'zod';
import { questionSchema,questionViewSchema } from './questions.mts';

const task = z.object({
  id: z.string(), parentId: z.string(), role: z.enum(['carry', 'worker', 'reviewer', 'cognition', 'execution']),
  title: z.string(), phase: z.string(), modern: z.boolean().optional(),
});
const terminalStatus = z.enum(['completed', 'failed', 'killed']);
const taskIds = z.union([
  z.object({ worker: z.string(), reviewer: z.string() }),
  z.object({ cognition: z.string(), execution: z.string() }),
]);
export function taskIdFor(ids: z.infer<typeof taskIds> | undefined, role: string): string | undefined {
  if (!ids) return undefined;
  return (ids as Record<string, string | undefined>)[role];
}
const request = z.object({ seq: z.number(), taskIds, instruction:z.string().optional(), relatedTo:z.string().optional(), sourceCallId:z.string().optional(), reusedWorker:z.boolean().optional() });
const carryStatus = terminalStatus.or(z.literal('interrupted')).or(z.literal('stopped')).or(z.literal('waiting'));
const deliverySource=z.object({childSessionId:z.string(),turn:z.number(),assistantEventSeq:z.number(),correctionSeq:z.number().optional()});
const resultSnapshot=z.object({text:z.string(),source:deliverySource});
const cancelSource=z.object({seq:z.number(),callId:z.string().optional()});
const correctionView=z.object({seq:z.number(),sourceSeq:z.number(),target:z.enum(['all','worker','reviewer','cognition','execution']),questionId:z.string().optional()});
const entry = z.object({
  commandId: z.string(), title: z.string(), rawInput: z.string(), updatedAt: z.number(),
  phase: z.string(), status: z.union([z.literal('running'), carryStatus]),
  tasks: z.array(task), text: z.string(), content: z.array(z.unknown()),
  request: request.optional(),
  deliverySource:deliverySource.optional(),previousDelivery:resultSnapshot.optional(),workResult:resultSnapshot.optional(),statusDetail:z.string().optional(),waitingFor:z.array(z.string()).optional(),corrections:z.array(correctionView).optional(),questions:z.array(questionViewSchema).optional(),cancelSource:cancelSource.optional(),
  hasView: z.boolean(), jobId: z.string().optional(), receipt: z.string().optional(),
});
const entriesSchema = z.record(z.string(), entry);
const settlementSchema = z.object({ owner: z.string(), status: terminalStatus, detail: z.string().optional(), finishedAt: z.number() });
const stateSchema = z.object({ entries: entriesSchema, settlements: z.record(z.string(), settlementSchema) });
type CarryView = z.infer<typeof entriesSchema>;
export type Entry = z.infer<typeof entry>;
type State = z.infer<typeof stateSchema>;
type Settlement = z.infer<typeof settlementSchema>;
export interface ArchivedCarry {
  readonly sessions: readonly WorkflowSession[];
  readonly text?: string;
}
const originSchema = z.object({ originId: z.string(), title: z.string() });
const viewEventSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('input'), rawInput:z.string().optional(), content: z.array(z.unknown()), request: request.optional() }),
  z.object({ kind: z.literal('job'), jobId: z.string() }),
  z.object({ kind: z.literal('phase'), phase: z.string() }),
  z.object({ kind: z.literal('task'), task }),
  z.object({kind:z.literal('work-result'),result:resultSnapshot}),
  z.object({ kind: z.literal('settled'), status: carryStatus, text: z.string(),source:deliverySource.optional(),cancelSource:cancelSource.optional(),detail:z.string().optional(),waitingFor:z.array(z.string()).optional() }),
]);
const identitySchema = z.object({ commandId: z.string(), title: z.string() });
export type CarryViewEvent = z.infer<typeof viewEventSchema>;
export type CarryLogWriter = typeof appendPluginRecord;

declare module '@deepseek-ai/dsh-session' {
  interface PluginRecordMap {
    'plugin:carry/view': CarryViewEvent & z.infer<typeof identitySchema>;
    'plugin:carry/task-origin': z.infer<typeof originSchema>;
  }
}
declare module '@deepseek-ai/dsh-session-projection' {
  interface SessionProjectionMap {
    carryView: SessionProjectionSummaryExcluded<CarryView>;
    carryTaskOrigin: SessionProjectionSummaryExcluded<{ originId: string; title: string }> | null;
    carryMemoryStatus: SessionProjectionSummaryExcluded<{ remaining: boolean; report: string; finishedAt: number }> | null;
  }
}

function titleOf(rawInput: string) {
  return rawInput.trim().replace(/\s+/gu, ' ').slice(0, 100) || 'Carry 委托';
}

function startEntry(commandId: string, rawInput: string, updatedAt: number): Entry {
  return {
    commandId, title: titleOf(rawInput), rawInput, updatedAt,
    phase: '正在受理', status: 'running', tasks: [], text: '', content: [], hasView: false,
  };
}

function finishFromJob(current: Entry, job: Settlement, archive: ReadonlyMap<string, ArchivedCarry>): Entry {
  if (current.status !== 'running') return current;
  // 旧版先把任务和成果写进工作流日志，原会话只收到后台任务回执。
  const saved = current.hasView ? undefined : archive.get(JSON.stringify([job.owner, current.commandId]));
  return {
    ...current, status: job.status, updatedAt: job.finishedAt,
    tasks: saved?.sessions.map(session => ({ ...session, title: taskTitle(session.role), phase: '会话记录' })) ?? current.tasks,
    text: saved?.text ?? job.detail ?? '',
  };
}

export function foldCarryView(state: State, event: SessionEvent, archive: ReadonlyMap<string, ArchivedCarry>): State {
  const { entries, settlements } = state;
  const save = (next: Entry): State => ({ ...state, entries: { ...entries, [next.commandId]: next } });
  if (event.type === 'command/run' && event.data.name === 'carry') {
    return save(startEntry(event.data.commandId, event.data.args ?? '', event.time));
  }
  if (event.type === 'command/done') {
    const { commandId, kind, text } = event.data;
    if (!Object.hasOwn(entries, commandId)) return state;
    const current = entries[commandId];
    const jobId = /^(?:Carry 已受理。|这件委托正在处理。).*?(carry-[\w-]+)$/u.exec(text ?? '')?.[1];
    const next = { ...current, receipt: text };
    if (jobId) {
      const settled = Object.hasOwn(settlements, jobId) ? settlements[jobId] : undefined;
      return save(settled ? finishFromJob({ ...next, jobId }, settled, archive) : { ...next, jobId });
    }
    return save(current.status !== 'running' ? next : {
      ...next, status: kind === 'success' ? 'completed' : 'failed', updatedAt: event.time, text: text ?? '',
    });
  }
  if (event.type === 'job/settled' && event.data.kind === 'carry') {
    const job = event.data;
    const settled = { owner: job.owner, status: job.status, detail: job.detail, finishedAt: job.finishedAt };
    const matches = Object.values(entries).filter(item => !item.request && item.jobId === job.jobId && item.status === 'running');
    return {
      entries: matches.length ? { ...entries, ...Object.fromEntries(matches.map(item => [
        item.commandId, finishFromJob(item, settled, archive),
      ])) } : entries,
      settlements: { ...settlements, [job.jobId]: settled },
    };
  }
  const record = pluginRecordOf(event);
  if(record?.type==='plugin:carry/question'){
    const parsed=questionSchema.safeParse(record.data);
    if(!parsed.success||!Object.hasOwn(entries,parsed.data.commandId))return state;
    const current=entries[parsed.data.commandId],q=parsed.data;
    if(taskIdFor(current.request?.taskIds,q.role)!==q.childId||current.questions?.some(item=>item.id===q.id))return state;
    return save({...current,updatedAt:event.time,questions:[...(current.questions??[]),{...q,seq:event.seq}]});
  }
  if(record?.type==='plugin:carry/correction'){
    const parsed=z.object({commandId:z.string(),sourceSeq:z.number(),target:z.enum(['all','worker','reviewer','cognition','execution']),questionId:z.string().optional()}).safeParse(record.data);
    if(!parsed.success||!Object.hasOwn(entries,parsed.data.commandId))return state;
    const current=entries[parsed.data.commandId];
    const {sourceSeq,target,questionId}=parsed.data;
    const questions=questionId?current.questions?.map(q=>q.id===questionId&&q.role===target&&q.answerRecordSeq===undefined?{...q,answerSourceSeq:sourceSeq,answerRecordSeq:event.seq}:q):current.questions;
    return save({...current,updatedAt:event.time,questions,corrections:[...(current.corrections??[]),{seq:event.seq,sourceSeq,target,...(questionId?{questionId}:{})}]});
  }
  if (record?.type !== 'plugin:carry/view') return state;
  const update = viewEventSchema.safeParse(record.data);
  const identity = identitySchema.safeParse(record.data);
  if (!update.success || !identity.success) return state;
  const data = { ...update.data, ...identity.data };
  const current = Object.hasOwn(entries, data.commandId) ? entries[data.commandId]
    : startEntry(data.commandId, data.title, event.time);
  const next = { ...current, title: data.title, hasView: true, updatedAt: event.time };
  if (data.kind === 'input') {
    if(data.rawInput!==undefined)next.rawInput=data.rawInput;
    next.content = data.content;
    next.request = data.request;
  }
  if (data.kind === 'job') {
    next.jobId = data.jobId;
    next.status = 'running';
    if(current.deliverySource&&current.text.trim())next.previousDelivery={text:current.text,source:current.deliverySource};
    next.text = '';
    next.statusDetail=undefined;
    next.waitingFor=undefined;
    next.deliverySource=undefined;
    next.cancelSource=undefined;
  }
  if (data.kind === 'phase') next.phase = data.phase;
  if (data.kind === 'task') {
    next.tasks = current.tasks.some(item => item.id === data.task.id)
      ? current.tasks.map(item => item.id === data.task.id ? data.task : item)
      : [...current.tasks, data.task];
    next.phase = data.task.phase;
  }
  if(data.kind==='work-result'){
    if(taskIdFor(current.request?.taskIds,'execution')!==data.result.source.childSessionId)return state;
    next.workResult=data.result;
  }
  if (data.kind === 'settled') {
    next.status = data.status;
    if(data.status==='waiting')next.phase='等待用户决定';
    if(data.status==='stopped')next.phase='已停止';
    if(data.cancelSource)next.phase='已取消';
    next.text = data.text;
    next.statusDetail=data.detail;
    next.waitingFor=data.waitingFor;
    next.deliverySource=data.source;
    if(data.source&&data.status==='completed')next.workResult=undefined;
    next.cancelSource=data.cancelSource;
  }
  return save(next);
}

export function readCarryEntries(events: readonly SessionEvent[], archive: ReadonlyMap<string, ArchivedCarry> = new Map()) {
  return events.reduce<State>((state, event) => foldCarryView(state, event, archive), { entries: {}, settlements: {} }).entries;
}

export async function registerCarryView(ctx: Context, archive: ReadonlyMap<string, ArchivedCarry>) {
  // DSH 折叠完整会话日志。历史查找不受客户端当前加载的消息页限制。
  const view = await ctx.sessionProjections.register({
    key: 'carryView', stateVersion: 10, stateSchema,
    init: (): State => ({ entries: {}, settlements: {} }),
    apply: (state, event) => foldCarryView(state, event, archive),
    wire: { viewSchema: entriesSchema, view: state => state.entries, summary: false },
  });
  const originViewSchema = originSchema.nullable();
  await ctx.sessionProjections.register({
    key: 'carryTaskOrigin', stateVersion: 1, stateSchema: originViewSchema,
    init: () => null,
    apply(state, event) {
      const record = pluginRecordOf(event);
      if (record?.type !== 'plugin:carry/task-origin') return state;
      const origin = originSchema.safeParse(record.data);
      return origin.success ? origin.data : state;
    },
    wire: { viewSchema: originViewSchema, view: state => state, summary: false },
  });
  const memorySchema = z.object({ remaining: z.boolean(), report: z.string(), finishedAt: z.number() }).nullable();
  await ctx.sessionProjections.register({
    key: 'carryMemoryStatus', stateVersion: 1, stateSchema: memorySchema,
    init: () => null,
    apply(state, event) {
      const record = pluginRecordOf(event);
      if (record?.type !== 'plugin:carry/memory-batch') return state;
      const value = memorySchema.safeParse(record.data);
      return value.success ? value.data : state;
    },
    wire: { viewSchema: memorySchema, view: state => state, summary: false },
  });
  return view;
}

export function publishCarryView(command: CarryCommand, event: CarryViewEvent, write: CarryLogWriter) {
  // 将公开状态锚定到已存在的原命令。这类日志事件不会进入模型消息。
  write(command.parent.session, 'plugin:carry/view', {
    commandId: command.commandId,
    title: titleOf(command.rawInput),
    ...event,
  });
}

export function taskTitle(role: WorkflowSession['role'] | 'worker' | 'reviewer') {
  if (role === 'worker') return 'Carry 工作会话';
  if (role === 'reviewer') return 'Carry 检视会话';
  if (role === 'cognition') return '理解和查证委托';
  if (role === 'execution') return '执行和核验成果';
  return '汇报委托结果';
}
