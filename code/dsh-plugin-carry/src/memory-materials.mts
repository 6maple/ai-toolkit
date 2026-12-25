import type { SessionEvent } from '@deepseek-ai/dsh-session';
import { pluginRecordOf } from '@deepseek-ai/dsh-session-store';

export type Position = { seq: number; offset: number };
export type Positions = Record<string, Position>;
export interface MemorySource {
  id: string;
  cwd?:string;
  events: readonly SessionEvent[];
  inheritedEventCount: number;
  origin: boolean;
}
export interface MemoryBatch {
  text: string;
  positions: Positions;
  remaining: boolean;
  ranges: { sessionId: string; fromSeq: number; beforeSeq: number }[];
}
type Row = { seq: number; data: unknown };
type Unit = { id: string; time: number; fromSeq: number; beforeSeq: number; rows: Row[] };

function contents(blocks: readonly { type: string }[]) {
  return blocks.flatMap<{ type: string; text?: unknown; reference?: string; blockIndex?: number }>((block, blockIndex) => {
    if (block.type === 'text' && 'text' in block) return [{ type: 'text', text: block.text }];
    if (block.type === 'image' || block.type === 'file' || block.type === 'audio') {
      // Do not copy encoded attachments or tool-private metadata into the text file.
      // The event and its original content block remain the source.
      return [{ type: block.type, blockIndex, reference: '按本事件的原始内容块读取附件' }];
    }
    return [];
  });
}

function rowOf(event: SessionEvent, origin: boolean) {
  const { type, data } = event;
  if (type === 'user/message' && data.source.kind === 'user') return { type, messageId: data.id, content: contents(data.content) };
  if (type === 'assistant/message') return {
    type, turn: data.turn, step: data.step,
    ...(origin ? { content: contents(data.message.content) } : { reference: '任务实际回复，按原事件读取正文' }),
  };
  if (type === 'turn/end') return { type, turn: data.turn, reason: data.reason };
  if (type === 'tool/call') return { type, turn: data.turn, step: data.step, callId: data.callId, name: data.name, reference: '按原事件读取调用参数' };
  if (type === 'tool/result') return {
    type, turn: data.turn, step: data.step, callId: data.message.toolCallId, isError: data.message.isError,
    ...(data.error ? { error: { name: data.error.name, code: data.error.code } } : {}),
    reference: '按原事件读取工具实际结果及错误详情',
  };
  if (type === 'assistant/attempt' || String(type) === 'tool/code-dispatch') return { type, reference: '按原事件核对实际尝试和结果' };
  if (origin && type === 'command/run' && (data.name === 'carry'||data.name==='carry-answer'||data.name==='carry-cancel') && data.source.kind === 'user') {
    return { type, name:data.name, commandId: data.commandId, content: data.args };
  }
  const record = pluginRecordOf(event);
  if(origin&&(record?.type==='plugin:carry/correction'||record?.type==='plugin:carry/question'))return {type:record.type,data:record.data};
  if (origin && record?.type === 'plugin:carry/view' && typeof record.data === 'object' && record.data !== null && 'kind' in record.data) {
    const value = record.data;
    if (value.kind === 'input' && 'content' in value && Array.isArray(value.content)) return {
      type: record.type, kind: value.kind, commandId: 'commandId' in value ? value.commandId : undefined,
      content: contents(value.content), request:'request' in value?value.request:undefined, reference: '原委托附件与请求身份',
    };
    if (value.kind === 'settled') return { type: record.type, data: value };
    if (value.kind === 'task') return { type: record.type, data: value };
  }
}

export function validateSource(source: MemorySource, cursor?: Position) {
  // The DSH logical log has contiguous sequence numbers from zero.
  for (let i = 0; i < source.events.length; i++) {
    if (source.events[i].seq !== i) throw new Error('记忆原始日志存在缺口：' + source.id);
  }
  if (!Number.isSafeInteger(source.inheritedEventCount) || source.inheritedEventCount < 0
      || source.inheritedEventCount > source.events.length) throw new Error('继承历史范围无效：' + source.id);
  if (cursor && (!Number.isSafeInteger(cursor.seq) || cursor.seq < 0 || cursor.seq > source.events.length
      || !Number.isSafeInteger(cursor.offset) || cursor.offset < 0)) throw new Error('记忆来源位置无效：' + source.id);
}

function unitsOf(source: MemorySource, cursor?: Position): Unit[] {
  validateSource(source, cursor);
  // A legacy cursor in the middle of an event rereads that complete event.
  const from = Math.max(source.inheritedEventCount, cursor?.seq ?? 0);
  const units: Unit[] = [];
  let rows: Row[] = [];
  let start = from, time = 0, last = from;
  function close(before: number) {
    if (rows.length) units.push({ id: source.id, time, fromSeq: start, beforeSeq: before, rows });
    rows = []; start = before;
  }
  for (const event of source.events.slice(from)) {
    time = Math.max(time, event.time);
    if (event.type === 'turn/start' || (event.type === 'command/run' && rows.length)) close(event.seq);
    const value = rowOf(event, source.origin);
    if (value !== undefined) rows.push({ seq: event.seq, data: value });
    last = event.seq + 1;
    if (event.type === 'turn/end') close(last);
  }
  close(last);
  return units;
}

function render(unit: Unit): string {
  return unit.rows.map(row => {
    const raw = JSON.stringify(row.data);
    // Keep exact JSON content, with bounded lines for native read tools. The
    // segments concatenate to the original row; the original event is authoritative.
    const pieces: string[] = [];
    let remaining = raw;
    while (remaining.length) {
      let n = Math.min(1000, remaining.length);
      if (n < remaining.length && /[\uD800-\uDBFF]/u.test(remaining[n-1])) n--;
      pieces.push(remaining.slice(0,n));
      remaining = remaining.slice(n);
    }
    return '会话 ' + unit.id + ' · 事件 ' + row.seq + ' · 正文分段 ' + pieces.length + '\n' + pieces.join('\n') + '\n';
  }).join('\n');
}

export function buildMemoryBatch(sources: readonly MemorySource[], previous: Positions, maxChars = 150_000): MemoryBatch {
  if (!Number.isSafeInteger(maxChars) || maxChars < 1024) throw new Error('记忆材料预算至少为1024字符');
  const ids = new Set(sources.map(source => source.id));
  if (ids.size !== sources.length) throw new Error('记忆来源重复');
  for (const id of Object.keys(previous)) if (!ids.has(id)) throw new Error('已处理来源目前不可取得：' + id);
  const units = sources.flatMap(source => unitsOf(source, previous[source.id]))
    .sort((a,b) => a.time - b.time || a.id.localeCompare(b.id) || a.fromSeq - b.fromSeq);
  const positions: Positions = { ...previous };
  const ranges: MemoryBatch['ranges'] = [];
  let text = '', remaining = false;
  for (const unit of units) {
    const body = render(unit);
    // Soft budget: first complete exchange can exceed it, then native read can
    // page through the material file. Never consume half of a user statement.
    if (text && text.length + body.length > maxChars) { remaining = true; break; }
    text += body;
    positions[unit.id] = { seq: unit.beforeSeq, offset: 0 };
    const range = ranges.find(item => item.sessionId === unit.id);
    if (range) range.beforeSeq = unit.beforeSeq;
    else ranges.push({ sessionId: unit.id, fromSeq: unit.fromSeq, beforeSeq: unit.beforeSeq });
  }
  return { text, positions, remaining, ranges };
}
