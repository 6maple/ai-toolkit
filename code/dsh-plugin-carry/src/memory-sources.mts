import type { Context } from '@deepseek-ai/cordis';
import type {} from '@deepseek-ai/dsh-session-persistence';
import type { SessionHeader, SessionId } from '@deepseek-ai/dsh-session';
import { pluginRecordOf } from '@deepseek-ai/dsh-session-store';
import { readCarryEntries } from './carry-view.mts';
import { hasCarryWorkMarker } from './work-role.mts';
import type { MemorySource, Positions } from './memory-materials.mts';

export async function collectMemorySources(
  ctx: Context, rootId: SessionId, enabled: boolean, previous: Positions, signal: AbortSignal,
): Promise<MemorySource[]> {
  if (!enabled) throw new Error('当前助手未启用长期记忆维护');
  signal.throwIfAborted();
  // Read metadata once; do not open unrelated session bodies.
  const headers = new Map<SessionId, SessionHeader>();
  for (const stored of await ctx.sessionPersistence.list({ signal })) headers.set(stored.header.id, stored.header);
  for (const live of ctx.sessions.list()) headers.set(live.id, live.header);
  const root = headers.get(rootId);
  if (!root || root.parentSession || root.origin === 'subagent') throw new Error('找不到启用维护的原助手');
  const children = new Map<SessionId, SessionHeader[]>();
  for (const header of headers.values()) {
    if (!header.parentSession) continue;
    const list = children.get(header.parentSession) ?? [];
    list.push(header);
    children.set(header.parentSession, list);
  }
  const sources: MemorySource[] = [];
  const excluded = new Set<string>();
  const visited = new Set<string>();

  async function read(header: SessionHeader): Promise<MemorySource> {
    signal.throwIfAborted();
    const live = ctx.sessions.get(header.id);
    if (live) {
      // Snapshot before flush; later arrivals belong to a later observation.
      const events = live.snapshotEvents();
      if (!await ctx.sessions.flush(live)) throw new Error('原始会话未确认保存：' + header.id);
      if (live.header.id!==header.id||live.header.cwd!==header.cwd||live.header.parentSession !== header.parentSession) throw new Error('原始会话归属变化：' + header.id);
      return { id: header.id,cwd:header.cwd, origin: header.id === rootId, events, inheritedEventCount: live.inheritedEventCount };
    }
    const handle = await ctx.sessionPersistence.open(header.id, 'read', { signal });
    try {
      if (handle.header.id!==header.id||handle.header.cwd!==header.cwd||handle.header.parentSession !== header.parentSession) throw new Error('原始会话归属变化：' + header.id);
      return { id: header.id,cwd:header.cwd, origin: header.id === rootId, inheritedEventCount: handle.inheritedEventCount,
        events: (await handle.read(undefined, undefined, { signal })).events };
    } finally { await handle.close(); }
  }

  const origin = await read(root);
  if(hasCarryWorkMarker(origin.events))throw new Error('记忆来源不是原助手');
  const linked = new Set(Object.values(readCarryEntries(origin.events)).flatMap(entry => entry.tasks.map(task => task.id)));
  // Old successful maintenance is explicitly linked by its report. New
  // maintenance sessions must carry the marker below before their first work.
  for (const event of origin.events) {
    const record = pluginRecordOf(event);
    if (record?.type === 'plugin:carry/memory-batch' && typeof record.data === 'object' &&
        record.data !== null && 'maintenanceSession' in record.data && typeof record.data.maintenanceSession === 'string') {
      excluded.add(record.data.maintenanceSession);
    }
  }
  const linkedPath = new Set<string>();
  for (const id of linked) {
    let current: string | undefined = id;
    const path = new Set<string>();
    while (current !== rootId) {
      if (!current || path.has(current)) throw new Error('已记录任务归属不匹配：' + id);
      path.add(current);
      const header = headers.get(current as SessionId);
      if (!header) throw new Error('已记录任务的原始会话不可取得：' + current);
      current = header.parentSession;
    }
    for (const ancestor of path) linkedPath.add(ancestor);
  }
  async function visit(header: SessionHeader, source?: MemorySource) {
    if (visited.has(header.id)) throw new Error('会话归属循环：' + header.id);
    visited.add(header.id);
    if (excluded.has(header.id)) return;
    const body = source ?? await read(header);
    if (body.events.some(event => String(pluginRecordOf(event)?.type) === 'plugin:carry/memory-run')) return;
    sources.push(body);
    for (const child of children.get(header.id) ?? []) {
      if (child.origin === 'subagent' || linkedPath.has(child.id)) await visit(child);
    }
  }
  await visit(root, origin);
  const present = new Set(sources.map(source => source.id));
  for (const id of linked) if (!present.has(id)) throw new Error('已记录任务的材料未纳入：' + id);
  for (const id of Object.keys(previous)) {
    if (!present.has(id)) throw new Error('已处理来源目前不可取得：' + id);
  }
  return sources;
}
