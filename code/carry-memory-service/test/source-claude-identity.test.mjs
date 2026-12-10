import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, appendFile, rename, rm, symlink, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createClaudeSource } from '../src/sources/claude-source.mjs';

const idA = '11111111-1111-4111-8111-111111111111';
const idB = '22222222-2222-4222-8222-222222222222';
const row = (id, text, sessionId = idA) => JSON.stringify({
  type: 'user', uuid: id, sessionId, cwd: '/workspace',
  timestamp: '2026-12-09T00:00:00Z', message: { role: 'user', content: text },
}) + '\n';
async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'carry-claude-identity-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = await createClaudeSource({ root, instanceId: 'fixture' });
  async function put(locator, data) {
    const p = join(root, locator);
    await mkdir(dirname(p), { recursive: true });
    await writeFile(p, data);
    return p;
  }
  return { root, source, put };
}
test('Claude discovers main, nested branch and unknown transcript locations without reading bodies', async t => {
  const { source, put } = await fixture(t);
  await put('project/'+idA+'.jsonl', 'not even JSON');
  await put('project/'+idA+'/subagents/agent-abc.jsonl', 'also not JSON');
  await put('project/'+idA+'/subagents/nested/other/agent-xyz.jsonl', 'bad');
  await put('project/'+idA+'/subagents/nested/other/unknown.jsonl', 'bad');
  const result = await source.discover();
  assert.equal(result.sessions.length, 3);
  assert.deepEqual(result.sessions.map(s => s.branchId).sort(), ['abc','xyz',null].sort());
  assert.equal(result.issues[0].reason, 'unrecognized-jsonl-location');
  assert.ok(result.sessions.every(s => s.sessionId === idA));
});
test('Claude append preserves frozen end, continuation and exact reference', async t => {
  const { source, put } = await fixture(t);
  const first = row('one','original'), second = row('two','later');
  const path = await put('project/'+idA+'.jsonl', first);
  const { sessions: [session] } = await source.discover();
  await appendFile(path, second);
  const a = await source.read(session, { maxBytes: 4096 });
  assert.equal(a.status, 'complete');
  assert.deepEqual(a.records.map(r => r.id), ['one']);
  const { sessions: [updated] } = await source.discover();
  const b = await source.read(updated, { position: a.next, maxBytes: 4096 });
  assert.deepEqual(b.records.map(r => r.id), ['two']);
  assert.equal(b.bytesRead, Buffer.byteLength(second));
  assert.equal((await source.resolve(a.records[0].ref, { maxBytes: 4096 })).record.id, 'one');
});
test('Claude same-size modification requires rescan and exact reference is checked', async t => {
  const { source, put } = await fixture(t);
  const path = await put('project/'+idA+'.jsonl', row('one','alpha'));
  const { sessions: [session] } = await source.discover();
  const a = await source.read(session, { maxBytes: 4096 });
  await writeFile(path, row('one','omega'));
  await utimes(path, new Date(), new Date(session.mtimeMs + 10000));
  const { sessions: [changed] } = await source.discover();
  await assert.rejects(source.read(changed, { position: a.next, maxBytes: 4096 }), /source changed/);
  await assert.rejects(source.resolve(a.records[0].ref, { maxBytes: 4096 }), /no longer matches/);
});
test('Claude reference resolves after file moves within authorized root and inventory changes', async t => {
  const { root, source, put } = await fixture(t);
  const path = await put('z-project/'+idA+'.jsonl', row('one','original'));
  const { sessions: [session] } = await source.discover();
  const a = await source.read(session, { maxBytes: 4096 });
  await mkdir(join(root,'moved'));
  await rename(path, join(root,'moved',idA+'.jsonl'));
  await put('a-project/'+idB+'.jsonl', row('other','other',idB));
  const b = await source.resolve(a.records[0].ref, { maxBytes: 4096 });
  assert.equal(b.record.id, 'one');
  assert.equal(b.record.ref.locator, 'moved/'+idA+'.jsonl');
});
test('Claude fork candidates retain distinct identities and original session attribution', async t => {
  const { source, put } = await fixture(t);
  const copied = row('one','same text');
  await put('project/'+idA+'.jsonl', copied);
  await put('project/'+idB+'.jsonl', copied + row('two','new instruction',idB));
  const { sessions } = await source.discover();
  const a = await source.read(sessions.find(s => s.sessionId === idA), { maxBytes: 4096 });
  const b = await source.read(sessions.find(s => s.sessionId === idB), { maxBytes: 4096 });
  assert.equal(b.records[0].sessionMatch, false);
  assert.equal(b.records[1].sessionMatch, true);
  assert.notEqual(a.records[0].ref.sessionId, b.records[0].ref.sessionId);
  assert.equal(a.records[0].contentHash,b.records[0].contentHash);
  await assert.rejects(source.read(sessions.find(s => s.sessionId === idB), {
    position: a.next, maxBytes: 4096,
  }), /continuation/);
});
test('Claude refuses wrong instance, path traversal and insufficient reference limit', async t => {
  const { source, put } = await fixture(t);
  await put('project/'+idA+'.jsonl', row('one','original'));
  const { sessions: [session] } = await source.discover();
  const a = await source.read(session, { maxBytes: 4096 });
  const ref = a.records[0].ref;
  assert.deepEqual(await source.resolve(ref, { maxBytes: 1 }), { status: 'limit' });
  await assert.rejects(source.resolve({ ...ref, instanceId: 'other' }, { maxBytes: 4096 }), /source identity/);
  await assert.rejects(source.resolve({ ...ref, locator: '../'+idA+'.jsonl' }, { maxBytes: 4096 }), /locator/);
});
test('Claude refuses ambiguous fallback and preserves missing reference as error', async t => {
  const { source, put } = await fixture(t);
  const path = await put('project/'+idA+'.jsonl', row('one','original'));
  const { sessions: [session] } = await source.discover();
  const a = await source.read(session, { maxBytes: 4096 });
  await rm(path);
  await assert.rejects(source.resolve(a.records[0].ref, { maxBytes: 4096 }), /missing/);
  await put('one/'+idA+'.jsonl', row('one','original'));
  await put('two/'+idA+'.jsonl', row('one','original'));
  await assert.rejects(source.resolve(a.records[0].ref, { maxBytes: 4096 }), /Ambiguous/);
  assert.equal((await source.discover()).issues.filter(i => i.reason === 'duplicate-native-identity').length, 2);
});

test('Claude does not follow a linked directory outside the authorized root', async t => {
  const { root, source, put } = await fixture(t);
  const other = await mkdtemp(join(tmpdir(), 'carry-claude-outside-'));
  t.after(() => rm(other, { recursive: true, force: true }));
  await writeFile(join(other,idA+'.jsonl'), row('outside','outside'));
  await symlink(other,join(root,'external'),process.platform === 'win32' ? 'junction' : 'dir');
  const { sessions, issues } = await source.discover();
  assert.equal(sessions.length, 0);
  assert.ok(issues.some(i => i.locator === 'external' && i.reason === 'link-not-followed'));
  await assert.rejects(source.read({
    instanceId: 'fixture', sessionId: idA, branchId: null,
    locator: 'external/'+idA+'.jsonl', bytes: Buffer.byteLength(row('outside','outside')), mtimeMs: 0,
  }, { maxBytes: 4096 }), /link or root escape/);
});
test('Claude preserves partial JSONL as pending and resumes after completion', async t => {
  const { source, put } = await fixture(t);
  const a = row('one','original'), b = row('two','next');
  const path = await put('project/'+idA+'.jsonl', a+b.slice(0,-2));
  const { sessions: [session] } = await source.discover();
  const p = await source.read(session, { maxBytes: 4096 });
  assert.equal(p.status, 'incomplete-tail');
  assert.deepEqual(p.records.map(r => r.id), ['one']);
  await appendFile(path,b.slice(-2));
  const { sessions: [updated] } = await source.discover();
  const q = await source.read(updated,{ position:p.next,maxBytes:4096 });
  assert.equal(q.status,'complete');
  assert.deepEqual(q.records.map(r=>r.id),['two']);
});

test('Claude truncated file cannot advance an old position', async t => {
  const { source, put } = await fixture(t);
  const a = row('one','original'), b = row('two','later');
  const path = await put('project/'+idA+'.jsonl', a+b);
  const { sessions: [session] } = await source.discover();
  const first = await source.read(session,{maxBytes:Buffer.byteLength(a)});
  await writeFile(path,a);
  const {sessions:[changed]} = await source.discover();
  await assert.rejects(source.read(changed,{position:first.next,maxBytes:4096}),/source changed/);
});
test('Claude unchanged partial session resumes without reading the old prefix', async t => {
  const { source, put } = await fixture(t);
  const a = row('one','original'), b = row('two','later');
  await put('project/'+idA+'.jsonl', a+b);
  const { sessions: [session] } = await source.discover();
  const first = await source.read(session,{maxBytes:Buffer.byteLength(a)});
  const second = await source.read(session,{position:first.next,maxBytes:4096});
  assert.equal(second.status,'complete');
  assert.equal(second.bytesRead,Buffer.byteLength(b));
  assert.deepEqual(second.records.map(r=>r.id),['two']);
});
