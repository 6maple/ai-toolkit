import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { Session, SessionEvent } from '@deepseek-ai/dsh-session';
import type { CarryLogWriter } from './carry-view.mts';
import { COMPACTION_EVENT_TYPES, isCompactionEndEvent } from './context-state.mts';

type Fields = Record<string, unknown>;
export type CarryTrace = (event: string, fields?: Fields) => void;
const object = (value: unknown): Fields => value !== null && typeof value === 'object' ? value as Fields : {};
const pick = (value: unknown, keys: readonly string[]): Fields => Object.fromEntries(keys.filter(key => object(value)[key] !== undefined).map(key => [key, object(value)[key]]));
const summaryKeys = ['kind','commandId','jobId','status','role','phase','step','owner','id','sessionId','parentId','originId','messageId','throughSeq','seq','target','questionId','waitingFor','reason','remaining','maintenanceSession','finishedAt'];

interface SessionMetrics {
  model?: string;
  reasoningEffort?: string;
  step: number;
  toolCount: number;
  compactionCount: number;
}

const sessionMetrics = new Map<string, SessionMetrics>();

function getMetrics(sessionId: string): SessionMetrics {
  let metrics = sessionMetrics.get(sessionId);
  if (!metrics) {
    metrics = { step: 0, toolCount: 0, compactionCount: 0 };
    sessionMetrics.set(sessionId, metrics);
  }
  return metrics;
}

export function recordAgentOptions(sessionId: string, options: unknown) {
  const opts = object(options);
  const metrics = getMetrics(sessionId);
  if (typeof opts.model === 'string' && opts.model) metrics.model = opts.model;
  const effort = opts.reasoningEffort ?? object(opts.reasoning).effort ?? opts.thinkingEffort;
  if (typeof effort === 'string' && effort) metrics.reasoningEffort = effort;
}

export function clearSessionMetrics(sessionId: string) {
  sessionMetrics.delete(sessionId);
}

export function readSessionMetrics(sessionId: string): Readonly<SessionMetrics> | undefined {
  return sessionMetrics.get(sessionId);
}

export function errorDetails(error: unknown): Fields {
  return error instanceof Error ? { name:error.name, message:error.message, stack:error.stack, code:object(error).code } : { message:String(error) };
}
export function createDiagnostics(file: string, warn: (message:string)=>void): CarryTrace {
  const run = randomUUID();
  let seq=0, failed=false;
  return (event, fields={}) => {
    try {
      mkdirSync(dirname(file),{recursive:true});
      appendFileSync(file,JSON.stringify({time:new Date().toISOString(),pid:process.pid,run,seq:++seq,event,...fields},(_key,value)=>typeof value==='bigint'?String(value):value)+'\n','utf8');
    } catch(error) {
      if(!failed){failed=true;try{warn('Carry 诊断日志写入失败 '+file+'：'+String(error));}catch{}}
    }
  };
}
export function sessionFields(session: Session): Fields {
  return {sessionId:session.id,parentSession:session.header.parentSession,preset:session.header.agentPreset,cwd:session.header.cwd,origin:session.header.origin};
}
/** The native session journal owns full prompt/response/tool bodies. This trace records identities, transitions and sizes for correlation. */
export function traceWriter(write:CarryLogWriter,trace:CarryTrace):CarryLogWriter {
  return (session,type,data)=>{
    let recordSeq:ReturnType<CarryLogWriter>;
    try{recordSeq=write(session,type,data);}
    catch(error){trace('record.failed',{...sessionFields(session),type,...errorDetails(error)});throw error;}
    const d=object(data);
    trace('record.appended',{...sessionFields(session),type,...pick(d,summaryKeys),recordSeq,recordKind:d.kind,task:pick(d.task,summaryKeys),request:pick(d.request,['seq','taskIds','relatedTo','sourceCallId']),textChars:typeof d.text==='string'?d.text.length:undefined,reportChars:typeof d.report==='string'?d.report.length:undefined});
    return recordSeq;
  };
}
export function traceSessionEvent(trace:CarryTrace,session:Session,event:SessionEvent) {
  const data=object(event.data),message=object(data.message);
  const eventType = event.type as string;
  const isTracked = ['user/message','turn/start','turn/end','assistant/message','assistant/attempt','tool/call','tool/result','command/run','command/done'].includes(eventType)
    || COMPACTION_EVENT_TYPES.has(eventType);
  if (!isTracked) return;
  const metrics = getMetrics(session.id);
  const model = (typeof data.model === 'string' && data.model)
    || (typeof object(data.modelSelection).model === 'string' && String(object(data.modelSelection).model))
    || metrics.model;
  if (model) metrics.model = model;
  const reasoningEffort = (typeof data.reasoningEffort === 'string' && data.reasoningEffort)
    || (typeof object(data.modelSelection).reasoningEffort === 'string' && String(object(data.modelSelection).reasoningEffort))
    || metrics.reasoningEffort;
  if (reasoningEffort) metrics.reasoningEffort = reasoningEffort;
  if (eventType === 'turn/start') metrics.step = 0;
  if (typeof data.step === 'number' && data.step > metrics.step) metrics.step = data.step;
  if (eventType === 'tool/call') metrics.toolCount += 1;
  if (isCompactionEndEvent(event)) metrics.compactionCount += 1;
  const content=Array.isArray(data.content)?data.content:Array.isArray(message.content)?message.content:[];
  trace('session.event',{
    ...sessionFields(session),
    type:eventType,
    eventSeq:event.seq,
    eventTime:event.time,
    ...(metrics.model ? { model: metrics.model } : {}),
    ...(metrics.reasoningEffort ? { reasoningEffort: metrics.reasoningEffort } : {}),
    step: typeof data.step === 'number' ? data.step : metrics.step,
    toolCount: metrics.toolCount,
    compactionCount: metrics.compactionCount,
    ...pick(data,['turn','id','callId','name','reason','commandId']),
    source:pick(data.source,['kind','step','seq','plugin']),
    toolCallId:message.toolCallId,
    isError:message.isError,
    error:pick(data.error,['name','code','message']),
    blocks:content.map(block=>({type:object(block).type,chars:typeof object(block).text==='string'?String(object(block).text).length:undefined})),
    argumentChars:typeof data.arguments==='string'?data.arguments.length:undefined,
  });
}
