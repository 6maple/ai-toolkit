import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, mkdir, readFile, writeFile, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCli } from '../../carry-memory-cli/src/cli.mjs';
import { openService } from '../src/service.mjs';
import { resolveMemoryScope } from '../../dsh-plugin-carry/src/memory-store.mts';

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'carry-service-test-'));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 }));
  const memory = join(root, 'memory'), workspace = join(root, 'project');
  await mkdir(workspace);
  async function submit(kind, text, noProject = false) {
    let out = '', err = '';
    const code = await runCli([kind, text, '--brain-root', memory, '--host', 'fixture', ...(noProject ? ['--no-project'] : ['--workspace', workspace])], { stdout: {write: v => out += v}, stderr: {write: v => err += v}, cwd: workspace });
    assert.equal(code, 0, err);
    return out.match(/[0-9a-f]{8}-[0-9a-f-]{27}/)[0];
  }
  async function status(id) {
    let out = '', err = '';
    const code = await runCli(['status', id, '--brain-root', memory, '--json'], { stdout: {write: v => out += v}, stderr: {write: v => err += v}, cwd: workspace });
    assert.equal(code, 0, err);
    return JSON.parse(out);
  }
  return { root, memory, workspace, submit, status };
}
test('external submissions are consumed serially, isolated, published, and visible through CLI status', async t => {
  const f = await fixture(t);
  const globalId = await f.submit('explicit', 'global fixture', true);
  const projectId = await f.submit('note', 'project fixture');
  assert.equal((await f.status(globalId)).state, 'queued');
  const calls = [];
  const service = await openService(f.memory, { async run({scope, record, materialsPath}) {
    calls.push(record.id);
    const material = JSON.parse(await readFile(materialsPath, 'utf8'));
    assert.equal(material.text, record.text);
    assert.equal(material.kind, record.kind);
    if (record.id === globalId) {
      assert.equal(scope.project, undefined);
      await writeFile(join(scope.globalDir, 'USER.md'), 'global fixture');
    } else {
      assert.ok(scope.project);
      await writeFile(join(scope.project.directory, 'MEMORY.md'), 'project fixture');
    }
    return { session: 'fixture-' + record.id, report: 'verified' };
  }});
  try { assert.equal((await service.cycle()).completed, 2); }
  finally { service.close(); }
  assert.equal(calls.length, 2);
  const scope = await resolveMemoryScope(f.workspace, f.memory);
  assert.equal(await readFile(join(scope.globalDir, 'USER.md'), 'utf8'), 'global fixture');
  assert.equal(await readFile(join(scope.project.directory, 'MEMORY.md'), 'utf8'), 'project fixture');
  for (const id of [globalId, projectId]) assert.equal((await f.status(id)).state, 'completed');
  assert.deepEqual(await readdir(join(f.memory, 'submissions')), []);
  assert.deepEqual(await readdir(join(f.memory, 'maintenance-runs')), []);
});
test('failed staged maintenance cannot publish, and the same request can retry', async t => {
  const f = await fixture(t), id = await f.submit('explicit', 'retry fixture', true);
  const service = await openService(f.memory, { async run({scope}) {
    await writeFile(join(scope.globalDir, 'USER.md'), 'partial');
    throw Error('test failure');
  }});
  try { assert.equal((await service.cycle()).failed, 1); }
  finally { service.close(); }
  assert.equal((await f.status(id)).state, 'failed');
  await assert.rejects(readFile(join(f.memory, 'global', 'USER.md')), /ENOENT/);
  const next = await openService(f.memory, { async run({scope, record}) {
    assert.equal(record.id, id);
    await writeFile(join(scope.globalDir, 'USER.md'), 'complete');
    return {session: 'retry-session', report: 'verified'};
  }});
  try { assert.equal((await next.cycle({retry:id})).completed, 1); }
  finally { next.close(); }
  assert.equal(await readFile(join(f.memory, 'global', 'USER.md'), 'utf8'), 'complete');
  assert.equal((await f.status(id)).state, 'completed');
});
test('interrupted publication resumes before another model invocation', async t => {
  const f = await fixture(t), id = await f.submit('explicit', 'two files', true);
  const first = await openService(f.memory, { async run({scope}) {
    await writeFile(join(scope.globalDir, 'USER.md'), 'core');
    await writeFile(join(scope.globalDir, 'topics','topic.md'), 'topic');
    return { session:'fixture', report:'verified two files' };
  }, async afterFile() { throw Error('interruption'); } });
  try { await assert.rejects(first.cycle(), /interruption/); }
  finally { first.close(); }
  const second = await openService(f.memory, { async run() { throw Error('must not invoke model during prepared recovery'); } });
  try { assert.equal((await second.cycle()).completed, 1); }
  finally { second.close(); }
  assert.equal(await readFile(join(f.memory,'global','USER.md'),'utf8'), 'core');
  assert.equal(await readFile(join(f.memory,'global','topics','topic.md'),'utf8'), 'topic');
  assert.equal((await f.status(id)).state, 'completed');
  assert.deepEqual(await readdir(join(f.memory,'publications')), []);
});
