import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, mkdir, readFile, readdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCli } from '../../carry-memory-cli/src/cli.mjs';
import { openService } from '../src/service.mjs';
import { createRolloutSource } from '../src/sources/rollout-source.mjs';
import { classifyDshRange } from '../src/source-evidence.mjs';
import { createDshRunner } from '../src/acp.mjs';
import { investigationPrompt, investigationRole } from '../src/investigation-prompts.mjs';
import { maintenanceRole } from '../../dsh-plugin-carry/src/memory-prompts.mts';

const command = process.env.CARRY_TEST_DSH_COMMAND;

// Installed as a test-only adapter in the real ACP process. Each session
// progresses independently, including two identically labelled M1 calls.
function adapter(LlmAdapter, appendFileSync, log, join, dirname, scenario) {
  const turns = new Map();
  const text = text => ({ type: 'text', text });
  const call = (id, name, args) => ({ type: 'tool-call', id, name, arguments: JSON.stringify(args) });
  const ask = id => call(id, 'carry_memory_investigate', { description: 'same label here', prompt: 'check item ' + id });
  return new class extends LlmAdapter {
    async listModels(provider) { return [{ provider, id: 'fixed', name: 'fixed' }]; }
    async resolveModel(provider, id) { return { provider, id, name: id }; }
    async *stream(o) {
      const { sessionId, messages, system, tools, purpose } = o;
      const blocks = [];
      if (purpose === 'auto-review') {
        const deny = JSON.stringify(messages).includes('deny-test.txt');
        blocks.push(text(deny ? '{"risk":"high","decision":"deny"}' : '{"risk":"low","decision":"allow"}'));
      } else {
        const n = (turns.get(sessionId) ?? 0) + 1;
        turns.set(sessionId, n);
        const child = /check item (task-\w+)/u.exec(JSON.stringify(messages))?.[1];
        const root = tools.some(t => t.name === 'carry_memory_investigate');
        appendFileSync(log, JSON.stringify({ sessionId, n, root, messages, system, tools }) + '\n');
        const dir = dirname(process.env.DSH_HOME);
        if (!root) {
          if (scenario === 'cancel') await new Promise(resolve => setTimeout(resolve, 3000));
          if (n === 1) {
            const file_path = child === 'task-a' ? join(dir, 'work', 'missing.txt')
              : join(dir, 'work', child === 'task-c' ? 'deny-test.txt' : 'materials.txt');
            if (child === 'task-b') blocks.push(call('glob-denied', 'glob', {
              path: dir, pattern: '*.json', file_path: join(dir, 'work', 'materials.txt'),
            }));
            else blocks.push(call('read-' + child, 'read', { file_path }));
          } else if (scenario === 'spill' && child === 'task-a') {
            blocks.push(text('a'.repeat(60000) + 'MIDPOINT' + 'b'.repeat(60000) + 'ENDPOINT'));
          } else blocks.push(text('checked ' + child));
        } else if (scenario === 'spill') {
          const answer = messages.find(m => m.toolCallId === 'task-a')?.content?.[0]?.text ?? '';
          if (n === 1) blocks.push(ask('task-a'));
          else if (n === 2 || n === 3) {
            const start = answer.indexOf(join(dir, 'work', 'spill'));
            const end = answer.indexOf('.txt', start);
            if (start < 0 || end < 0) throw Error('Missing spill path: ' + answer.slice(-500));
            blocks.push(call('page-' + n, 'read', { file_path: answer.slice(start, end + 4),
              offset: n === 2 ? 60 : 120, limit: 4 }));
          } else if (n === 6) blocks.push(call('finish', 'carry_memory_finish', { status: 'incomplete', report: 'test incomplete' }));
          else blocks.push(text('end of round'));
        } else if (n === 1 && scenario === 'cancel') blocks.push(ask('task-a'));
        else if (n === 1) blocks.push(ask('task-a'), ask('task-b'));
        else if (n === 2) blocks.push(text('M1 private result'));
        else if (n === 3) blocks.push(ask('task-c'));
        else if (n === 4) blocks.push(text('M2 private result'));
        else if (n === 5) blocks.push(ask('task-d'));
        else if (n === 6) blocks.push(call('finish', 'carry_memory_finish', { status: 'completed', report: 'checked' }));
        else blocks.push(text('done'));
      }
      for (const [index, block] of blocks.entries()) {
        yield { type: 'block-start', index, blockType: block.type };
        if (block.type === 'text') yield { type: 'text-delta', index, text: block.text };
        else yield { type: 'tool-call-delta', index, id: block.id, name: block.name, argumentsDelta: block.arguments };
        yield { type: 'block-end', index, block };
      }
      yield { type: 'usage', usage: { inputTokens: 1, outputTokens: 1 } };
      yield { type: 'finish', reason: { kind: blocks[0].type === 'text' ? 'stop' : 'tool-calls' } };
    }
  }();
}

for (const scenario of ['normal', 'spill', 'cancel']) test('real DSH ACP: independent investigations and durable catalog ' + scenario,
  { skip: !command, timeout: 90000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'carry-investigate-'));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 }));
  const memory = join(root, 'memory'), workspace = join(root, 'workspace');
  const fixture = join(root, 'fixture.mjs'), log = join(root, 'input.jsonl');
  await mkdir(workspace);
  const llm = new URL('../../dsh-plugin-carry/node_modules/@deepseek-ai/dsh-llm/lib/index.js', import.meta.url).href;
  await writeFile(fixture, `import { LlmAdapter } from ${JSON.stringify(llm)};
    import { appendFileSync } from 'node:fs';
    import { join, dirname } from 'node:path';
    export const inject = ['llm'];
    export function apply(ctx) {
      ctx.llm.registerAdapter(['carry-fixture'], (${adapter})(LlmAdapter, appendFileSync, ${JSON.stringify(log)}, join, dirname, ${JSON.stringify(scenario)}));
    }`);
  assert.equal(await runCli(['explicit', 'test evidence', '--no-project', '--brain-root', memory],
    { cwd: workspace, stdout: { write() {} } }), 0);
  const run = createDshRunner({ command, provider: 'carry-fixture', model: 'fixed', permission: 'auto',
    timeoutMs: 30000, patches: [], env: process.env }, { fixturePatch: [{ insert: [{ id: 'fixture', name: fixture }] }] });
  const controller = new AbortController();
  const service = await openService(memory, { run, signal: controller.signal });
  try {
    if (scenario === 'cancel') {
      const timer = setInterval(async () => {
        const rows = await readFile(log, 'utf8').catch(() => '');
        if (rows.includes('"root":false')) controller.abort(Error('test cancellation'));
      }, 50);
      try { assert.equal((await service.cycle()).failed, 1); }
      finally { clearInterval(timer); }
      assert.ok(controller.signal.aborted);
      assert.deepEqual(await readdir(join(memory, 'maintenance-runs')), []);
      const files = await readdir(join(memory, 'maintenance-sessions'), { recursive: true });
      assert.equal(files.filter(file => /\.jsonl(\.zstd)?$/u.test(file)).length, 2);
      return;
    }
    const counts = await service.cycle();
    if (scenario === 'spill') {
      assert.equal(counts.failed, 1);
      const [name] = await readdir(join(memory, 'receipts'));
      const receipt = JSON.parse(await readFile(join(memory, 'receipts', name), 'utf8'));
      assert.match(receipt.report, /test incomplete/u);
      const retry = await service.cycle({ retry: receipt.id });
      assert.equal(retry.failed, 1);
      const runs = await readdir(join(memory, 'maintenance-sessions', receipt.requestId));
      assert.equal(runs.length, 2);
      for (const id of runs) {
        const logs = await readdir(join(memory, 'maintenance-sessions', receipt.requestId, id), { recursive: true });
        assert.equal(logs.filter(path => /\.jsonl(\.zstd)?$/u.test(path)).length, 2);
      }
    } else assert.equal(counts.completed, 1);
  } finally { service.close(); }
  const rows = (await readFile(log, 'utf8')).trim().split('\n').map(JSON.parse);
  const parents = rows.filter(row => row.root);
  const children = rows.filter(row => !row.root && row.n === 1);
  const results = JSON.stringify(parents.at(-1).messages);
  if (scenario === 'spill') {
    assert.deepEqual(await readdir(join(memory, 'maintenance-runs')), []);
    const pages = parents.filter(r => r.n === 4);
    assert.equal(pages.length, 2);
    for (const { messages } of pages) {
      const page = id => messages.find(m => m.toolCallId === id).content[0].text;
      assert.ok(!page('task-a').includes('MIDPOINT'));
      assert.match(page('page-2'), /MIDPOINT/u);
      assert.match(page('page-3'), /ENDPOINT.*toolFailures.*file-not-found/su);
    }
    return;
  }
  assert.equal(children.length, 4, results.slice(-2300));
  assert.equal(new Set(children.map(row => row.sessionId)).size, 4);
  for (const [index, id] of ['task-a','task-b','task-c','task-d'].entries()) {
    const row = children.find(row => JSON.stringify(row.messages).includes('check item ' + id));
    const input = JSON.stringify(row);
    assert.deepEqual(row.tools.map(t => t.name).sort(), ['glob','read']);
    assert.ok(input.includes(investigationRole));
    assert.ok(input.includes('发现新依据改变旧认识时，指出受影响的内容和依据'));
    assert.ok(!input.includes(maintenanceRole));
    assert.ok(!/M[12] private result|carry_remember/u.test(input));
    const prompt = investigationPrompt([1,1,2,3][index], 'manual', 'check item ' + id);
    assert.ok(input.includes(JSON.stringify(prompt).slice(1,-1)));
    assert.ok(results.includes('checked ' + id), results.slice(-2300));
  }
  assert.ok(results.includes('file-not-found'));
  assert.ok(results.includes('maintenance-scope'));
  assert.deepEqual(await readdir(join(memory, 'maintenance-runs')), []);
  const source = await createRolloutSource({ host: 'dsh', root: join(memory, 'maintenance-sessions'), instanceId: 'test' });
  const { sessions } = await source.discover();
  assert.equal(sessions.length, 5);
  const saved = new Map();
  for (const session of sessions) {
    const { header, records, next } = await source.read(session, { maxBytes: 2 ** 21 });
    assert.equal(classifyDshRange(records, undefined, next).excludedMaintenance, true);
    const events = records.map(row => row.record);
    assert.ok(events.some(e => e.type === 'turn/end'));
    assert.equal(events.findLast(e => e.type === 'permission/preset').data.preset, 'auto');
    saved.set(header.id, { header, events, locator: session.locator });
  }
  const { events, locator } = saved.get(parents[0].sessionId);
  const links = events.filter(e => e.type === 'plugin:carry/investigation').map(e => e.data);
  assert.equal(links.length, 4);
  for (const { requestId, runId, parentId, childId, phase, callId } of links) {
    assert.ok(locator.startsWith(requestId + '/' + runId + '/'));
    assert.equal(parentId, parents[0].sessionId);
    const child = saved.get(childId);
    assert.equal(child.header.parentSession, parentId);
    assert.equal(child.header.origin, 'subagent');
    assert.equal(child.events.findLast(e => e.type === 'approval/policy').data.policy, 'never');
    assert.ok(events.some(e => e.type === 'subagent/catalog' && e.data.childId === childId && e.data.label === 'same label here'));
    const row = children.find(entry => entry.sessionId === childId);
    assert.ok(JSON.stringify(row.messages).includes('check item ' + callId));
    assert.equal(phase, { 'task-a': 1, 'task-b': 1, 'task-c': 2, 'task-d': 3 }[callId]);
    const result = events.find(e => e.type === 'tool/result' && e.data.message.toolCallId === callId);
    const value = JSON.parse(result.data.message.content[0].text);
    assert.equal(value.report, 'checked ' + callId);
    const expected = {
      'task-a': [['read', 'file-not-found']], 'task-b': [['glob', 'maintenance-scope']],
      'task-c': [['read', 'auto-review-denied']],
    };
    assert.deepEqual(value.toolFailures.map(f => [f.tool, f.failure]), expected[callId] ?? []);
  }
});
