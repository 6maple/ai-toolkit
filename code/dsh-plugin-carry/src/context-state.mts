import { createHash } from 'node:crypto';
import type { Session, SessionEvent, SessionId } from '@deepseek-ai/dsh-session';
import type { CoreRead } from './memory-store.mts';

export interface SessionContextState {
  cwd: string;
  fileHashes: Record<string, string>;
  lastCompactionSeq: number;
  memoryInjected: boolean;
  communicationInjected: boolean;
}

export const COMPACTION_EVENT_TYPES = new Set([
  'compaction/start',
  'compaction/prune',
  'compaction/summary',
  'compaction/end',
]);

export function hashText(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 16);
}

export function hashMemoryCores(cores: readonly CoreRead[]): Record<string, string> {
  const result: Record<string, string> = {};
  for (const core of cores) {
    if (core.status === 'present') result[core.path] = hashText(core.text);
    else if (core.status === 'absent') result[core.path] = 'absent';
    else result[core.path] = 'unavailable:' + hashText(core.reason);
  }
  return result;
}

export function isCompactionEndEvent(event: Pick<SessionEvent, 'type'>): boolean {
  return (event.type as string) === 'compaction/end';
}

export function latestCompactionSeq(events: readonly SessionEvent[]): number {
  let latest = -1;
  for (const event of events) {
    if (isCompactionEndEvent(event) && event.seq > latest) latest = event.seq;
  }
  return latest;
}

function hashesEqual(a: Record<string, string>, b: Record<string, string>, keys?: readonly string[]): boolean {
  const checkKeys = keys ?? [...new Set([...Object.keys(a), ...Object.keys(b)])];
  return checkKeys.every(key => a[key] === b[key]);
}

/**
 * Tracks { cwd, fileHashes, lastCompactionSeq } per work session (CC-07).
 * Only re-injects memory or communication.md on first run, post-compaction,
 * project cwd switch, or file hash change.
 */
export function createSessionContextTracker() {
  const states = new Map<SessionId, SessionContextState>();
  const compactionSeqs = new Map<SessionId, number>();

  function currentCompactionSeq(session: Pick<Session, 'id' | 'snapshotEvents'>): number {
    const tracked = compactionSeqs.get(session.id) ?? -1;
    const scanned = latestCompactionSeq(session.snapshotEvents());
    const seq = Math.max(tracked, scanned);
    if (seq >= 0) compactionSeqs.set(session.id, seq);
    return seq;
  }

  function observeEvent(session: Pick<Session, 'id'>, event: Pick<SessionEvent, 'type' | 'seq'>) {
    if (isCompactionEndEvent(event)) {
      const prev = compactionSeqs.get(session.id) ?? -1;
      if (event.seq > prev) compactionSeqs.set(session.id, event.seq);
    }
  }

  function getState(sessionId: SessionId): SessionContextState | undefined {
    return states.get(sessionId);
  }

  function ensureState(sessionId: SessionId, cwd: string): SessionContextState {
    let state = states.get(sessionId);
    if (!state) {
      state = {
        cwd,
        fileHashes: {},
        lastCompactionSeq: -1,
        memoryInjected: false,
        communicationInjected: false,
      };
      states.set(sessionId, state);
    }
    return state;
  }

  function checkAndRecordMemory(
    session: Pick<Session, 'id' | 'snapshotEvents'>,
    cwd: string | null | undefined,
    memoryHashes: Record<string, string>,
  ): { refresh: boolean; reason?: 'first' | 'compaction' | 'cwd' | 'hash'; state: SessionContextState } {
    const normalizedCwd = cwd ?? '';
    const state = ensureState(session.id, normalizedCwd);
    const compactionSeq = currentCompactionSeq(session);
    const keys = Object.keys(memoryHashes);
    let reason: 'first' | 'compaction' | 'cwd' | 'hash' | undefined;
    if (!state.memoryInjected) reason = 'first';
    else if (compactionSeq > state.lastCompactionSeq) reason = 'compaction';
    else if (normalizedCwd !== state.cwd) reason = 'cwd';
    else if (!hashesEqual(state.fileHashes, memoryHashes, keys)) reason = 'hash';

    if (reason) {
      state.cwd = normalizedCwd;
      Object.assign(state.fileHashes, memoryHashes);
      state.lastCompactionSeq = compactionSeq;
      state.memoryInjected = true;
      if (reason === 'compaction' || reason === 'cwd') {
        state.communicationInjected = false;
      }
      return { refresh: true, reason, state };
    }
    return { refresh: false, state };
  }

  function checkAndRecordCommunication(
    session: Pick<Session, 'id' | 'snapshotEvents'>,
    cwd: string | null | undefined,
    communicationText: string,
  ): { inject: boolean; reason?: 'first' | 'compaction' | 'cwd' | 'hash'; state: SessionContextState } {
    const normalizedCwd = cwd ?? '';
    const state = ensureState(session.id, normalizedCwd);
    const compactionSeq = currentCompactionSeq(session);
    const commKey = '__communication__';
    const commHash = hashText(communicationText);
    let reason: 'first' | 'compaction' | 'cwd' | 'hash' | undefined;
    if (!state.communicationInjected) reason = 'first';
    else if (compactionSeq > state.lastCompactionSeq) reason = 'compaction';
    else if (normalizedCwd !== state.cwd) reason = 'cwd';
    else if (state.fileHashes[commKey] !== commHash) reason = 'hash';

    if (reason) {
      state.cwd = normalizedCwd;
      state.fileHashes[commKey] = commHash;
      state.lastCompactionSeq = compactionSeq;
      state.communicationInjected = true;
      return { inject: true, reason, state };
    }
    return { inject: false, state };
  }

  function clear(sessionId: SessionId) {
    states.delete(sessionId);
    compactionSeqs.delete(sessionId);
  }

  return {
    observeEvent,
    getState,
    currentCompactionSeq,
    checkAndRecordMemory,
    checkAndRecordCommunication,
    clear,
  };
}
