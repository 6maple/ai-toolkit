import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, open, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseClaudeRow, readClaudePage } from '../src/sources/claude.mjs';

function row(record, start = 0) {
  const raw = JSON.stringify(record);
  return { raw, start, end: start + Buffer.byteLength(raw) + 1 };
}
const user = (uuid, content, extra = {}) => ({
  type: 'user', uuid, sessionId: 'fixture-session', parentUuid: 'previous',
  cwd: '/fixture', timestamp: '2026-12-09T00:00:00Z',
  message: { role: 'user', content }, ...extra,
});
test('Claude keeps original user candidate, identity, time, and content', () => {
  const original = user('u1', [{ type: 'text', text: '以后只使用这个方案' }]);
  const r = parseClaudeRow(row(original, 123));
  assert.equal(r.origin, 'user-candidate');
  assert.equal(r.sessionId, 'fixture-session');
  assert.equal(r.id, 'u1');
  assert.equal(r.parentId, 'previous');
  assert.equal(r.range.start, 123);
  assert.deepEqual(r.record, original);
  assert.equal(r.contentHash, parseClaudeRow(row(original, 999)).contentHash);
  assert.notEqual(r.contentHash, parseClaudeRow(row(user('u2', '以后只使用这个方案'))).contentHash);
});
test('Claude distinguishes compact summaries, injected context, sidechain and tool-result envelope', () => {
  const records = [
    user('a', 'summary', { isCompactSummary: true }),
    user('b', 'context', { isMeta: true }),
    user('c', 'agent prompt', { isSidechain: true }),
    user('d', [{ type: 'text', text: 'mixed' }, { type: 'tool_result', content: 'evidence' }]),
    { type: 'system', subtype: 'compact_boundary', preservedMessages: [user('old', 'keep')] },
    { type: 'future-record', body: 'unknown format' },
  ];
  const parsed = records.map(r => parseClaudeRow(row(r)));
  assert.deepEqual(parsed.map(r => r.origin), [
    'compaction', 'metadata-context', 'sidechain',
    'user-envelope-with-tool-result', 'compaction', 'other-record',
  ]);
  assert.deepEqual(parsed.map(r => r.record), records);
  assert.equal(parsed[5].id, null);
});
test('Claude page preserves early correction and later summary, in source order', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'carry-claude-fixture-'));
  const path = join(dir, 'session.jsonl');
  const records = [
    user('early', '长期要求：保留原始依据'),
    { type: 'assistant', uuid: 'a', message: { role: 'assistant', content: 'ack' } },
    user('compact', 'ordinary work summary', { isCompactSummary: true }),
    user('last', '可以'),
  ];
  const lines = records.map(r => JSON.stringify(r) + '\n');
  await writeFile(path, lines.join(''));
  const file = await open(path, 'r');
  t.after(async () => { await file.close(); await rm(dir, { recursive: true, force: true }); });
  const end = Buffer.byteLength(lines.join(''));
  const first = await readClaudePage(file, { end, maxBytes: Buffer.byteLength(lines[0]) });
  const rest = await readClaudePage(file, { start: first.next, end, maxBytes: end });
  assert.equal(first.status, 'more');
  assert.equal(rest.status, 'complete');
  assert.deepEqual([...first.records, ...rest.records].map(r => r.record), records);
  assert.deepEqual([...first.records, ...rest.records].map(r => r.origin), [
    'user-candidate', 'assistant', 'compaction', 'user-candidate',
  ]);
});
test('Claude malformed JSON is visible as an error, not skipped', () => {
  assert.throws(() => parseClaudeRow({ raw: '{bad}', start: 19, end: 24 }), /byte 19/);
});
