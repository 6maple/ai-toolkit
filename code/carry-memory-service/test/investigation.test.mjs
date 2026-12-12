import assert from 'node:assert/strict';
import { test } from 'node:test';
import { collectReport, registerInvestigations } from '../src/investigation.mjs';
import { investigationPrompt } from '../src/investigation-prompts.mjs';
import { memoryPrompts } from '../../dsh-plugin-carry/src/memory-prompts.mts';
import { memoryContext } from '../../dsh-plugin-carry/src/memory-store.mts';

const completed = { stopReason: 'completed', output: [{ type: 'text', text: 'checked' }] };

test('reports require complete textual content and successful teardown', async () => {
  const reasoning = { type: 'reasoning', text: 'fixture metadata' };
  assert.equal(await collectReport({
    result: { ...completed, output: [reasoning, ...completed.output] }, dispose() {},
  }, new AbortController().signal), 'checked');
  await assert.rejects(collectReport({
    result: { ...completed, output: [reasoning] }, dispose() {},
  }, new AbortController().signal), /no report/u);
  for (const reason of ['refusal', 'error', 'max-tokens', 'aborted']) {
    let releases = 0;
    await assert.rejects(collectReport({
      result: Promise.resolve({ ...completed, stopReason: reason }),
      dispose() { releases++; },
    }, new AbortController().signal), new RegExp(reason));
    assert.equal(releases, 1);
  }
  for (const output of [[], [{ type: 'text', text: '  ' }], [...completed.output, { type: 'image' }]]) {
    await assert.rejects(collectReport({ result: { ...completed, output }, dispose() {} },
      new AbortController().signal), /no report|non-text/u);
  }
  await assert.rejects(collectReport({ result: completed, dispose() { throw Error('teardown'); } },
    new AbortController().signal), /teardown/u);
  let cleaned = false;
  await assert.rejects(collectReport({ result: Promise.reject(Error('capture')), dispose() { cleaned = true; } },
    new AbortController().signal), /capture/u);
  assert.ok(cleaned);
});

test('cancellation before the listener or while running releases exactly one activation', async () => {
  for (const race of [true, false]) {
    const controller = new AbortController();
    const { promise, resolve } = Promise.withResolvers();
    let releases = 0;
    if (race) controller.abort();
    const pending = collectReport({ result: promise, dispose() { releases++; resolve(completed); } }, controller.signal);
    if (!race) controller.abort();
    await assert.rejects(pending, { name: 'AbortError' });
    assert.equal(releases, 1);
  }
});

test('only active root can launch and a failed association flush blocks launch', async () => {
  let tool, when, turn, flush = false, starts = 0;
  const parent = { id: 'root', session: { append() {} }, ctx: { tools: {
    register(def, options) { tool = def; when = options.when; },
  } } };
  const ctx = { on() {}, sessions: { async flush() { return flush; } },
    subagents: { startActivation() { starts++; throw Error('capacity'); } } };
  const state = registerInvestigations(ctx, parent, { source: 'manual' }, () => turn);
  const args = { description: 'test', prompt: 'question' };
  const exec = { agent: parent, callId: 'test', signal: new AbortController().signal };
  assert.equal(when(exec), false);
  await assert.rejects(tool.execute(args, exec), /Invalid/u);
  turn = { phase: 1 };
  assert.equal(when(exec), true);
  const foreign = { ...exec, agent: { id: 'root' } };
  assert.equal(when(foreign), false);
  await assert.rejects(tool.execute(args, foreign), /Invalid/u);
  await assert.rejects(tool.execute(args, exec), /not durably saved/u);
  assert.equal(starts, 0);
  flush = true;
  await assert.rejects(tool.execute(args, exec), /capacity/u);
  assert.equal(starts, 1);
  assert.equal(state.count, 2);
  turn = undefined;
  assert.equal(when(exec), false);
});

test('opt-in stage instructions, source-specific task and read-only memory guidance', () => {
  for (const [name, original] of Object.entries(memoryPrompts())) {
    assert.ok(!original.includes('carry_memory_investigate'));
    assert.equal(memoryPrompts(true)[name].match(/carry_memory_investigate/gu).length, 1);
  }
  for (const [source, marker] of [['automatic', 'payload_path'], ['manual', '没有另行提供'], ['native', 'Original host evidence']]) {
    for (const phase of [1, 2, 3]) {
      const text = investigationPrompt(phase, source, 'check this');
      assert.ok(text.includes(marker));
      assert.ok(text.endsWith('## 本次任务\n\ncheck this'));
    }
  }
  assert.throws(() => investigationPrompt(0, 'manual', 'test'));
  const context = memoryContext({ globalDir: 'global', workspaceError: 'unresolved' },
    [{ path: 'global/USER.md', status: 'absent' }], 'investigation');
  assert.match(context, /unresolved/u);
  assert.match(context, /文件尚不存在/u);
  assert.doesNotMatch(context, /carry_remember|修订受影响部分|本批记忆维护/u);
});
