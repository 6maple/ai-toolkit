import { lstat, open, readdir, realpath } from 'node:fs/promises';
import { join, relative, isAbsolute } from 'node:path';
import { readClaudePage } from './claude.mjs';
import { physicalTail, matchesPhysicalTail } from './source-tail.mjs';

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const agentFile = /^agent-([a-z0-9_-]+)\.jsonl$/i;
const keyOf = s => JSON.stringify([s.instanceId, s.sessionId, s.branchId]);
function identity(locator, instanceId) {
  const p = locator.split('/');
  if (p.length === 2 && p[1].endsWith('.jsonl') && uuid.test(p[1].slice(0, -6))) {
    return { instanceId, sessionId: p[1].slice(0, -6).toLowerCase(), branchId: null, locator };
  }
  const agent = agentFile.exec(p.at(-1));
  if (p.length >= 4 && uuid.test(p[1]) && p[2] === 'subagents' && agent) {
    return { instanceId, sessionId: p[1].toLowerCase(), branchId: agent[1], locator };
  }
  return null;
}

// The registered root and instance ID are supplied by the service, not the
// model. Discovery uses metadata; activity dates must be confirmed from rows.
export async function createClaudeSource({ root, instanceId }) {
  if (typeof instanceId !== 'string' || !instanceId.trim()) throw new Error('Missing source instance');
  const base = await realpath(root);
  if (!(await lstat(base)).isDirectory()) throw new Error('Claude source root is not a directory');

  async function discover() {
    const sessions = [], issues = [];
    async function walk(parts) {
      const location = join(base, ...parts);
      let entries;
      try { entries = await readdir(location, { withFileTypes: true }); }
      catch (error) { issues.push({ locator: parts.join('/'), reason: error.code ?? error.message }); return; }
      for (const entry of entries) {
        const next = [...parts, entry.name], locator = next.join('/');
        if (entry.isSymbolicLink()) { issues.push({ locator, reason: 'link-not-followed' }); continue; }
        if (entry.isDirectory()) { await walk(next); continue; }
        if (!entry.isFile() || !entry.name.endsWith('.jsonl')) continue;
        const id = identity(locator, instanceId);
        if (!id) { issues.push({ locator, reason: 'unrecognized-jsonl-location' }); continue; }
        try {
          const st = await lstat(join(base, ...next));
          if (!st.isFile() || st.isSymbolicLink()) throw new Error('Not a regular source file');
          sessions.push({ ...id, bytes: st.size, mtimeMs: st.mtimeMs });
        } catch (error) { issues.push({ locator, reason: error.code ?? error.message }); }
      }
    }
    await walk([]);
    const counts = new Map();
    for (const s of sessions) counts.set(keyOf(s), (counts.get(keyOf(s)) ?? 0) + 1);
    for (const s of sessions) if (counts.get(keyOf(s)) > 1) {
      issues.push({ locator: s.locator, reason: 'duplicate-native-identity' });
    }
    sessions.sort((a, b) => b.mtimeMs - a.mtimeMs || a.locator.localeCompare(b.locator));
    return { sessions, issues };
  }

  async function sourcePath(session) {
    if (session?.instanceId !== instanceId || !uuid.test(session.sessionId ?? '') ||
        !(session.branchId === null || typeof session.branchId === 'string')) {
      throw new Error('Wrong or invalid Claude source identity');
    }
    async function checked(locator) {
      if (typeof locator !== 'string' || locator.includes('\\') ||
          locator.split('/').some(p => !p || p === '.' || p === '..' || p.includes(':'))) {
        throw new Error('Invalid source locator');
      }
      const id = identity(locator, instanceId);
      if (!id || keyOf(id) !== keyOf(session)) throw new Error('Locator does not identify requested session');
      const path = join(base, ...locator.split('/'));
      const real = await realpath(path);
      const rel = relative(base, real);
      if (isAbsolute(rel) || rel === '..' || rel.startsWith('../') || rel.startsWith('..\\') ||
          relative(path, real) !== '') throw new Error('Source link or root escape');
      const st = await lstat(path);
      if (!st.isFile() || st.isSymbolicLink()) throw new Error('Not a regular source file');
      return { path, st, locator };
    }
    if (session.locator) {
      try { return await checked(session.locator); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
    const matches = (await discover()).sessions.filter(s => keyOf(s) === keyOf(session));
    if (matches.length !== 1) throw new Error(matches.length ? 'Ambiguous Claude source identity' : 'Claude source missing');
    return checked(matches[0].locator);
  }

  async function withSource(session, action) {
    const { path, st, locator } = await sourcePath(session);
    const file = await open(path, 'r');
    try {
      const before = await file.stat();
      if (before.dev !== st.dev || before.ino !== st.ino || !before.isFile()) {
        throw new Error('Claude source replaced during open');
      }
      const result = await action(file, before, locator);
      const after = await file.stat();
      if (before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs) {
        throw new Error('Claude source changed during read; retry');
      }
      return result;
    } finally { await file.close(); }
  }

  function attach(row, session, locator) {
    const source = { instanceId, sessionId: session.sessionId, branchId: session.branchId, locator };
    return {
      ...row,
      sessionMatch: row.sessionId === null ? null : row.sessionId.toLowerCase?.() === session.sessionId,
      ref: { ...source, range: row.range, id: row.id, contentHash: row.contentHash, recordSessionId: row.sessionId },
    };
  }

  async function read(session, { position, maxBytes }) {
    const key = keyOf(session);
    const start = position?.byte ?? 0;
    if (position && (position.key !== key || !Number.isSafeInteger(start) || start < 0 ||
        !Number.isSafeInteger(position.size) || position.size < start ||
        !Number.isFinite(position.mtimeMs))) throw new Error('Invalid Claude continuation');
    const end = session.bytes;
    if (!Number.isSafeInteger(end) || end < 0 || !Number.isFinite(session.mtimeMs)) {
      throw new Error('Invalid frozen Claude range');
    }
    // Normal session logs are append-only. Detect ordinary replacement or
    // truncation without re-reading all previously processed content.
    if (position && (end < position.size ||
        (end === position.size && session.mtimeMs !== position.mtimeMs))) {
      throw new Error('Claude source changed; rescan before resuming');
    }
    if (end < start) throw new Error('Claude source shrank; rescan before resuming');
    return withSource(session, async (file, st, locator) => {
      if (st.size < end || (st.size === end && st.mtimeMs !== session.mtimeMs)) {
        throw new Error('Claude source changed since discovery');
      }
      if(!await matchesPhysicalTail(file,position))throw Error('Source prefix changed; rescan required');
      const { records, next, status, bytesRead } = await readClaudePage(file, { start, end, maxBytes });
      return {
        records: records.map(row => attach(row, session, locator)),
        next: { key, byte: next, size: end, mtimeMs: session.mtimeMs,tail:await physicalTail(file,end) },
        status, bytesRead,
      };
    });
  }

  async function resolve(ref, { maxBytes }) {
    const { start, end } = ref?.range ?? {};
    if (![start, end, maxBytes].every(Number.isSafeInteger) || start < 0 || end <= start || maxBytes < 1) {
      throw new Error('Invalid Claude reference range');
    }
    if (end - start > maxBytes) return { status: 'limit' };
    return withSource(ref, async (file, st, locator) => {
      if (st.size < end) throw new Error('Claude reference range missing');
      const page = await readClaudePage(file, { start, end, maxBytes: end - start });
      const row = page.records[0];
      if (page.status !== 'complete' || page.records.length !== 1 || row.id !== ref.id ||
          row.sessionId !== ref.recordSessionId || row.contentHash !== ref.contentHash) {
        throw new Error('Claude reference no longer matches original record');
      }
      return { status: 'resolved', record: attach(row, ref, locator) };
    });
  }
  async function continuity(session,position){return withSource(session,async(file,st)=>{
    if(st.size<position.size||st.size<session.bytes||(st.size===session.bytes&&st.mtimeMs!==session.mtimeMs))return false;
    return matchesPhysicalTail(file,position);
  })}
  return { discover, read, resolve,continuity };
}
