import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rmdir, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { captureRequest } from '../src/context.mts';
import { makeCommandIngress } from '../src/command.mts';
import { appendCommand, makeHost, makeOrigin } from './host-stub.mjs';
import { createCarry, findRecordedReceipt, loadWorkflow } from '../src/runtime.mts';
import { openRunStore } from '../src/store.mts';

const base = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const sourceConfig = join(base, 'src', 'legacy-workflow.mts');
const flowFile = steps => 'export default ' + JSON.stringify({ steps }, null, 2);
const text = value => ({ type: 'text', text: value });
const original = '  导出又慢了，能不能加缓存？\n';

function appendConversation(session, number, userText, assistantText, reason = 'completed') {
  session.add('turn/start', { turn: number });
  session.add('step/start', { turn: number, step: 1 });
  const user = session.add('user/message', { source: { kind: 'user' }, content: [text(userText)] });
  session.add('user/message', { source: { kind: 'plugin' }, content: [text('private injection')] });
  session.add('tool/result', { secret: 'private tool output' });
  const assistant = session.add('assistant/message', { turn: number, step: 1, message: {
    content: [{ type: 'reasoning', text: 'private reasoning' }, text(assistantText)],
  } });
  session.add('step/end', { turn: number, step: 1 });
  session.add('turn/end', { turn: number, reason: { kind: reason } });
  return { user, assistant };
}

function normalResult(call) {
  const outputs = {
    draft_goal: '初步判断：优先缓存',
    goal: '只调查导出耗时， 保留数据时效要求',
    method: '分别记录查询和文件生成耗时',
    work: '已经完成，当前只有总耗时',
    delivery: '补充分段记录后定位到查询阶段',
  };
  return { content: [text(outputs[call.output])] };
}

function makeFixture() {
  const origin = makeOrigin();
  const older = appendConversation(origin, 1, '本轮只调查，不改代码。', '收到，先定位耗时。');
  const previous = appendCommand(origin, 'previous-carry', '确认对账数据要求。');
  const priorDelivery = origin.add('command/done', {
    commandId: previous.commandId, kind: 'success', text: '对账时导出必须使用最新数据。',
  });
  origin.add('command/run', { name: 'goal', commandId: 'unrelated', args: 'unrelated command', source: { kind: 'user' } });
  origin.add('command/done', { commandId: 'unrelated', kind: 'success', text: 'unrelated result' });
  const command = appendCommand(origin, 'current-carry', original);
  appendConversation(origin, 2, '在这条命令之后的消息', '在这条命令之后的回复');
  return { origin, command, older, previous, priorDelivery };
}

async function sandbox(t) {
  const dir = await mkdtemp(join(tmpdir(), 'carry-validation-'));
  const files = [];
  const directories = [];
  const defer = [];
  t.after(async () => {
    for (const close of defer.reverse()) close();
    for (const name of files.reverse()) await unlink(name).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
    for (const item of directories.reverse()) await rmdir(item);
    await rmdir(dir);
  });
  return {
    file(name) { const path = join(dir, name); files.push(path); return path; },
    async directory(name) { const path = join(dir, name); await mkdir(path); directories.push(path); },
    open(filename) {
      const db = openRunStore(filename);
      let closed = false;
      const close = () => { if (!closed) { db.close(); closed = true; } };
      defer.push(close);
      return { db, close };
    },
  };
}

function runWith(host, store, configPath = sourceConfig) {
  return createCarry({ host, store, configPath });
}

const runId = command => JSON.stringify([command.sessionId, command.commandId]);

function namedBlock(message, name) {
  return JSON.parse(message.find(item => item.text.startsWith('[' + name + ']\n')).text.split('\n').slice(1).join('\n'));
}

test('request preserves the exact command and prior public, anchored dialogue only', () => {
  const sample = makeFixture();
  const request = captureRequest(sample.command, sample.origin);
  assert.equal(request.message.text, original);
  assert.equal(request.message.source.seq, sample.command.commandSeq);
  assert.equal(request.message.source.sessionId, sample.origin.id);
  assert.equal(request.workspace, sample.origin.cwd);
  assert.deepEqual(request.history.map(x => [x.role, x.text]), [
    ['user', '本轮只调查，不改代码。'],
    ['assistant', '收到，先定位耗时。'],
    ['user', '确认对账数据要求。'],
    ['assistant', '对账时导出必须使用最新数据。'],
  ]);
  assert.deepEqual(request.history.map(x => x.source.seq),
    [sample.older.user.seq, sample.older.assistant.seq, sample.previous.commandSeq, sample.priorDelivery.seq]);
  assert.equal(request.window.beforeSeq, sample.command.commandSeq);
  assert.doesNotMatch(JSON.stringify(request), /private|unrelated|命令之后/);
});

test('context window has scan, message and character limits independent of the exact request', () => {
  const origin = makeOrigin();
  appendConversation(origin, 1, '历史很早的约定', '明白。');
  appendConversation(origin, 2, '较新的约定', '😊😊😊😊');
  const command = appendCommand(origin, 'now', original);
  const request = captureRequest(command, origin, { events: 9, messages: 1, characters: 4 });
  assert.deepEqual(request.history.map(item => item.text), ['😊😊😊😊']);
  assert.equal(request.window.omitted, true);
  assert.equal(request.message.text, original);
});

test('true prior user facts survive a cancelled turn while assistant partial text stays out', () => {
  const origin = makeOrigin();
  appendConversation(origin, 1, '这里是用户亲自说的约定', '取消前的半句', 'aborted');
  const command = appendCommand(origin, 'new', original);
  assert.deepEqual(captureRequest(command, origin).history.map(item => item.text), ['这里是用户亲自说的约定']);
});

test('request rejects another session, a wrong command anchor and non-text attachments', () => {
  const { origin, command } = makeFixture();
  assert.throws(() => captureRequest({ ...command, sessionId: 'another' }, origin), /session mismatch/);
  assert.throws(() => captureRequest({ ...command, commandSeq: 0 }, origin), /mismatched/);
  assert.throws(() => captureRequest({ ...command, attachments: [{}] }, origin), /text only/);
});

test('the bundled legacy workflow drives one child, hands off outputs and publishes only the final result', async t => {
  const local = await sandbox(t);
  const { origin, command } = makeFixture();
  const host = makeHost(origin, normalResult);
  const { db } = local.open(local.file('carry.db'));
  const run = runWith(host, db);
  const [result, duplicate] = await Promise.all([run(command), run(command)]);
  assert.deepEqual(result, duplicate);
  assert.equal(result.text, '补充分段记录后定位到查询阶段');
  assert.equal(result.source.turn, 10);
  assert.deepEqual(host.calls.map(call => call.output), ['draft_goal', 'goal', 'method', 'work', 'delivery']);
  assert.deepEqual(host.calls.map(call => call.first), [true, false, false, false, false]);
  assert.equal(new Set(host.calls.map(call => call.childId)).size, 1);
  assert.deepEqual(namedBlock(host.calls[0].message, 'request'), captureRequest(command, origin));
  assert.equal(namedBlock(host.calls[1].message, 'draft_goal').text, '初步判断：优先缓存');
  assert.equal(namedBlock(host.calls[2].message, 'goal').text, '只调查导出耗时， 保留数据时效要求');
  assert.equal(host.calls[2].message.some(block => block.text.startsWith('[request]')), false);
  assert.equal(host.calls[4].message.some(block => /^\[(request|method)\]/.test(block.text)), false);
  assert.equal(namedBlock(host.calls[4].message, 'work').text, '已经完成，当前只有总耗时');
  assert.equal(db.load(runId(command)).next, 5);
  assert.deepEqual(await run(command), result);
  assert.equal(host.calls.length, 5);
});

test('unknown future input, duplicate output and missing prompt fail before agent submission', async t => {
  const local = await sandbox(t);
  const { origin, command } = makeFixture();
  const host = makeHost(origin, normalResult);
  const { db } = local.open(':memory:');
  const config = local.file('workflow.mjs');
  await local.directory('prompts');
  const steps = await loadWorkflow(sourceConfig);
  for (const step of steps) await writeFile(local.file(step.prompt), step.promptText);
  const rows = steps.map(({ prompt, input, output }) => ({ prompt, input, output }));
  for (const [changed, expected] of [
    [{ input: ['delivery'] }, /invalid input/],
    [{ output: 'draft_goal' }, /duplicate output/],
    [{ prompt: 'prompts/missing.md' }, /missing.md/],
    [{ prompt: '../outside.md' }, /invalid prompt file/],
  ]) {
    await writeFile(config, flowFile([rows[0], { ...rows[1], ...changed }, ...rows.slice(2)]));
    await assert.rejects(runWith(host, db, config)(command), expected);
  }
  assert.equal(host.calls.length, 0);
});

test('a failed or tool-only terminal step cannot pass earlier progress as output', async t => {
  const local = await sandbox(t);
  for (const [variant, reason] of [
    [{ reason: 'max-tokens', content: [text('cut off')] }, 'max-tokens'],
    [{ progress: 'working...', content: [{ type: 'tool-call', name: 'tool' }] }, 'missing-final-text'],
  ]) {
    const { origin, command } = makeFixture();
    const host = makeHost(origin, call => call.output === 'work' ? variant : normalResult(call));
    const { db } = local.open(':memory:');
    const result = await runWith(host, db)(command);
    assert.deepEqual(result, { status: 'stopped', reason, step: 'work' });
    assert.deepEqual(db.load(runId(command)).outputs.map(([key]) => key), ['draft_goal', 'goal', 'method']);
    assert.equal(host.calls.length, 4);
  }
});

test('a missing flush stays pending and a reopened SQLite store resumes without resending', async t => {
  const local = await sandbox(t);
  const filename = local.file('resume.db');
  const { origin, command } = makeFixture();
  const host = makeHost(origin, normalResult);
  host.holdFlush('goal');
  const first = local.open(filename);
  assert.equal((await runWith(host, first.db)(command)).status, 'waiting');
  assert.equal(first.db.load(runId(command)).next, 1);
  assert.equal(host.calls.length, 2);
  first.close();

  host.releaseFlush('goal');
  const second = local.open(filename);
  const result = await runWith(host, second.db)(command);
  assert.equal(result.status, 'completed');
  assert.deepEqual(host.calls.map(call => call.output), ['draft_goal', 'goal', 'method', 'work', 'delivery']);
});

test('a host-accepted message with a lost receipt can be reconciled', async t => {
  const local = await sandbox(t);
  const filename = local.file('receipt.db');
  const { origin, command } = makeFixture();
  const host = makeHost(origin, normalResult);
  host.loseReceipt('method');
  const first = local.open(filename);
  await assert.rejects(runWith(host, first.db)(command), /lost receipt/);
  assert.equal(first.db.load(runId(command)).pending.output, 'method');
  first.close();

  const second = local.open(filename);
  assert.equal((await runWith(host, second.db)(command)).status, 'completed');
  assert.equal(host.calls.filter(call => call.output === 'method').length, 1);
});

test('an uncertain submission is retained for inspection instead of blindly submitting again', async t => {
  const local = await sandbox(t);
  const { origin, command } = makeFixture();
  const host = makeHost(origin, normalResult);
  let sends = 0;
  host.enqueue = async () => { sends += 1; throw new Error('unknown submission outcome'); };
  const { db } = local.open(':memory:');
  await assert.rejects(runWith(host, db)(command), /unknown submission outcome/);
  assert.deepEqual(await runWith(host, db)(command), {
    status: 'waiting', step: 'draft_goal', reason: 'submission-unknown',
  });
  assert.equal(sends, 1);
});

test('file edits and a reduced workflow apply only to a new command', async t => {
  const local = await sandbox(t);
  const { origin, command } = makeFixture();
  const host = makeHost(origin, normalResult);
  const config = local.file('workflow.mts');
  await local.directory('prompts');
  const steps = await loadWorkflow(sourceConfig);
  const promptFiles = new Map();
  for (const step of steps) {
    const path = local.file(step.prompt);
    await writeFile(path, step.promptText);
    promptFiles.set(step.output, path);
  }
  const rows = steps.map(({ prompt, input, output }) => ({ prompt, input, output }));
  const script = steps => 'export default ({ step }) => {\n' + steps.map(row =>
    '  step(' + [row.output, row.prompt, row.input].map(value => JSON.stringify(value)).join(', ') + ');',
  ).join('\n') + '\n}';
  await writeFile(config, script(rows));
  const { db } = local.open(':memory:');
  const run = runWith(host, db, config);
  host.holdFlush('draft_goal');
  assert.equal((await run(command)).status, 'waiting');
  const changed = '新的执行提示\n';
  await writeFile(promptFiles.get('work'), changed);
  await writeFile(config, script([
    rows[0], rows[1], { ...rows[3], input: ['goal'] }, { ...rows[4], input: ['goal', 'work'] },
  ]));
  host.releaseFlush('draft_goal');
  await run(command);
  const next = appendCommand(origin, 'next-carry', '再次核对');
  await run(next);
  const runA = host.calls.filter(call => call.childId === db.load(runId(command)).childId);
  const runB = host.calls.filter(call => call.childId === db.load(runId(next)).childId);
  assert.equal(runA.length, 5);
  assert.equal(runB.length, 4);
  assert.equal(runA.find(call => call.output === 'work').message[0].text, steps[3].promptText);
  assert.equal(runB.find(call => call.output === 'work').message[0].text, changed);
});

test('the DSH-shaped command entry binds to command/run and returns the final native command result', async t => {
  const local = await sandbox(t);
  const { origin, command } = makeFixture();
  const host = makeHost(origin, normalResult);
  const { db } = local.open(':memory:');
  const run = runWith(host, db);
  const ingress = makeCommandIngress(async command => {
    const result = await run(command);
    assert.equal(result.status, 'completed');
    return { kind: 'success', text: result.text };
  });
  const invocation = {
    commandId: command.commandId, rawInput: original, agent: { session: origin }, attachments: [],
    signal: new AbortController().signal,
  };
  assert.equal((await ingress.handle(invocation)).kind, 'error');
  assert.equal(host.calls.length, 0);
  ingress.observe(origin, origin.eventAt(command.commandSeq));
  assert.deepEqual(await ingress.handle(invocation), {
    kind: 'success', text: '补充分段记录后定位到查询阶段',
  });
  assert.equal(namedBlock(host.calls[0].message, 'request').message.source.seq, command.commandSeq);
});

test('receipt lookup uses host-written message blocks and refuses ambiguous identities', () => {
  const tag = { type: 'text', text: '[carry-attempt]\nidentity' };
  const first = { id: 'first', content: [tag] };
  const pending = { type: 'agent/inbox/spliced', data: { inserted: [first] } };
  const accepted = { type: 'user/message', data: first };
  assert.deepEqual(findRecordedReceipt('child', 'identity', [pending, accepted]), {
    childId: 'child', messageId: 'first',
  });
  assert.equal(findRecordedReceipt('child', 'missing', [pending, accepted]), undefined);
  assert.throws(() => findRecordedReceipt('child', 'identity', [
    pending, { type: 'user/message', data: { ...first, id: 'second' } },
  ]), /more than one host message/);
});
