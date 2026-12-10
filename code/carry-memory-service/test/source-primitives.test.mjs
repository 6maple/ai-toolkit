import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, open, writeFile, appendFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { zstdCompressSync, zstdDecompressSync, constants } from 'node:zlib';
import { readJsonlPage, readJsonlFragment } from '../src/sources/jsonl.mjs';
import { scanZstdFrame, readZstdPage } from '../src/sources/zstd.mjs';

async function fixture(t, data) {
  const root = await mkdtemp(join(tmpdir(), 'carry-source-primitives-'));
  const path = join(root, 'session');
  await writeFile(path, data);
  const file = await open(path, 'r');
  t.after(async () => { await file.close(); await rm(root, { recursive: true, force: true }); });
  return { file, path, end: Buffer.byteLength(data) };
}
test('JSONL pages resume at complete UTF-8 record boundaries', async t => {
  const first = '{"text":"中文"}\r\n', second = '{"text":"last"}\n';
  const { file, end } = await fixture(t, first + second);
  const a = await readJsonlPage(file, { end, maxBytes: Buffer.byteLength(first) + 3 });
  assert.equal(a.status, 'more');
  assert.deepEqual(a.records.map(r => JSON.parse(r.raw).text), ['中文']);
  assert.equal(a.next, Buffer.byteLength(first));
  const b = await readJsonlPage(file, { start: a.next, end, maxBytes: 64 });
  assert.equal(b.status, 'complete');
  assert.deepEqual(b.records.map(r => JSON.parse(r.raw).text), ['last']);
});
test('JSONL frozen end excludes later append, incomplete tail remains uncommitted', async t => {
  const { file, path, end } = await fixture(t, '{}\n{"a":');
  await appendFile(path, '1}\n');
  const a = await readJsonlPage(file, { end, maxBytes: 64 });
  assert.equal(a.status, 'incomplete-tail');
  assert.equal(a.next, 3);
  const b = await readJsonlPage(file, { start: a.next, end: (await file.stat()).size, maxBytes: 64 });
  assert.equal(b.status, 'complete');
  assert.equal(b.records[0].raw, '{"a":1}');
});
test('JSONL over-page record is not silently discarded; misaligned positions rejected', async t => {
  const { file, end } = await fixture(t, '{"text":"long"}\n');
  const a = await readJsonlPage(file, { end, maxBytes: 5 });
  assert.equal(a.status, 'record-exceeds-page');
  assert.equal(a.next, 0);
  assert.deepEqual(a.records, []);
  await assert.rejects(readJsonlPage(file, { start: 1, end, maxBytes: 64 }), /boundary/);
});
test('Zstandard complete frames locate both records, including checksum', async t => {
  const options = { params: { [constants.ZSTD_c_checksumFlag]: 1 } };
  const a = zstdCompressSync(Buffer.from('first\n'), options);
  const b = zstdCompressSync(Buffer.from('second\n'), options);
  const { file, end } = await fixture(t, Buffer.concat([a, b]));
  assert.deepEqual(await scanZstdFrame(file, { end }), { status: 'frame', start: 0, next: a.length });
  const range = await scanZstdFrame(file, { start: a.length, end });
  assert.deepEqual(range, { status: 'frame', start: a.length, next: end });
  const bytes = Buffer.alloc(range.next - range.start);
  await file.read(bytes, 0, bytes.length, range.start);
  assert.equal(zstdDecompressSync(bytes).toString(), 'second\n');
  assert.deepEqual(await scanZstdFrame(file, { start: end, end }), { status: 'end', next: end });
});
test('Zstandard truncated frame retains the next safe position', async t => {
  const a = zstdCompressSync(Buffer.from('first\n'));
  const b = zstdCompressSync(Buffer.from('second\n'));
  const { file, path, end } = await fixture(t, Buffer.concat([a, b.subarray(0, -3)]));
  assert.deepEqual(await scanZstdFrame(file, { start: a.length, end }), {
    status: 'incomplete-frame', next: a.length,
  });
  await appendFile(path, b.subarray(-3));
  assert.deepEqual(await scanZstdFrame(file, { start: a.length, end: a.length + b.length }), {
    status: 'frame', start: a.length, next: a.length + b.length,
  });
});
test('Zstandard skips metadata frame and rejects invalid magic', async t => {
  const skip = Buffer.alloc(11);
  skip.writeUInt32LE(0x184D2A50);
  skip.writeUInt32LE(3, 4);
  const data = Buffer.concat([skip, Buffer.alloc(4)]);
  const { file, end } = await fixture(t, data);
  assert.deepEqual(await scanZstdFrame(file, { end }), { status: 'skippable', start: 0, next: 11 });
  await assert.rejects(scanZstdFrame(file, { start: 11, end }), /magic/);
});

test('oversized JSONL fragments preserve bytes, including split UTF-8', async t => {
  const text = '{"text":"中文😀long"}\n';
  const { file, end } = await fixture(t, text);
  let start = 0;
  const parts = [];
  while (start < end) {
    const page = await readJsonlFragment(file, { start, end, maxBytes: 2 });
    assert.ok(page.next > start);
    parts.push(page.data);
    start = page.next;
    assert.equal(page.status, start === end ? 'record-end' : 'more');
  }
  assert.equal(Buffer.concat(parts).toString(), text);
});
test('oversized JSONL incomplete tail does not claim record-end', async t => {
  const { file, path, end } = await fixture(t, '{"x":');
  const a = await readJsonlFragment(file, { start: 0, end, maxBytes: 64 });
  assert.equal(a.status, 'incomplete-tail');
  await appendFile(path, '1}\n');
  const b = await readJsonlFragment(file, { start: a.next, end: (await file.stat()).size, maxBytes: 64 });
  assert.equal(b.status, 'record-end');
  assert.equal(Buffer.concat([a.data,b.data]).toString(), '{"x":1}\n');
});
test('Zstandard pages traverse multiple frames and preserve split JSONL and UTF-8', async t => {
  const raw = Buffer.from('{"text":"中文😀"}\n{"text":"next"}\n');
  const split = raw.indexOf(Buffer.from('中')) + 1;
  const a = zstdCompressSync(raw.subarray(0, split));
  const b = zstdCompressSync(raw.subarray(split));
  const { file, end } = await fixture(t, Buffer.concat([a,b]));
  let cursor = { start: 0, decodedOffset: 0 };
  const pages = [];
  for (;;) {
    const p = await readZstdPage(file, { ...cursor, end, maxBytes: 7 });
    assert.ok(p.data.length <= 7);
    pages.push(p.data);
    cursor = p.next;
    if (p.status === 'complete') break;
    assert.equal(p.status, 'more');
    assert.ok(p.data.length);
  }
  assert.deepEqual(Buffer.concat(pages), raw);
});
test('Zstandard truncated second frame returns only verified first frame and cursor', async t => {
  const a = zstdCompressSync(Buffer.from('first\n'));
  const b = zstdCompressSync(Buffer.from('second\n'));
  const { file, path, end } = await fixture(t, Buffer.concat([a,b.subarray(0,-3)]));
  const p = await readZstdPage(file, { end, maxBytes: 64 });
  assert.equal(p.status, 'incomplete-frame');
  assert.deepEqual(p.next, { start: a.length, decodedOffset: 0 });
  assert.equal(p.data.toString(), 'first\n');
  await appendFile(path, b.subarray(-3));
  const q = await readZstdPage(file, { ...p.next, end: a.length+b.length, maxBytes: 64 });
  assert.equal(q.status, 'complete');
  assert.equal(q.data.toString(), 'second\n');
});
test('Zstandard 32 MiB single frame resumes with bounded returned pages', async t => {
  const MiB = 1024*1024;
  const raw = Buffer.alloc(32*MiB, 65);
  raw[20*MiB] = 66;
  raw[raw.length-1] = 67;
  const { file, end } = await fixture(t, zstdCompressSync(raw));
  const a = await readZstdPage(file, { end, maxBytes: 20*MiB });
  assert.equal(a.status, 'more');
  assert.equal(a.data.length, 20*MiB);
  assert.deepEqual(a.next, { start: 0, decodedOffset: 20*MiB });
  assert.equal(a.decodedBytes, raw.length);
  const b = await readZstdPage(file, { ...a.next, end, maxBytes: 20*MiB });
  assert.equal(b.status, 'complete');
  assert.equal(b.data.length, 12*MiB);
  assert.equal(b.data[0], 66);
  assert.equal(b.data.at(-1), 67);
  assert.equal(b.decodedBytes, raw.length);
  assert.deepEqual(Buffer.concat([a.data,b.data]), raw);
});
test('Zstandard checksum failure rejects even when requested page ends before failure', async t => {
  const raw = Buffer.alloc(1024*1024, 65);
  const bad = zstdCompressSync(raw, { params: { [constants.ZSTD_c_checksumFlag]: 1 } });
  bad[bad.length-1] ^= 1;
  const { file, end } = await fixture(t, bad);
  await assert.rejects(readZstdPage(file, { end, maxBytes: 10 }));
});
test('Zstandard skips metadata frame while decoding page', async t => {
  const skip = Buffer.alloc(11);
  skip.writeUInt32LE(0x184D2A50);
  skip.writeUInt32LE(3,4);
  const a = zstdCompressSync(Buffer.from('first\n'));
  const { file, end } = await fixture(t, Buffer.concat([skip,a]));
  const p = await readZstdPage(file, { end, maxBytes: 64 });
  assert.equal(p.status, 'complete');
  assert.equal(p.data.toString(), 'first\n');
});
