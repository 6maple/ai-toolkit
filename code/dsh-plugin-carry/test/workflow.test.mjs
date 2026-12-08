import assert from 'node:assert/strict';
import { mkdtemp, rmdir, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { readCarryMessages, registerCognitionHistory } from '../src/carry-history.mts';
import { bindCarryCommand, openJournal } from '../src/run-control.mts';
import { runWorkflow } from '../src/workflow.mts';

test('Carry 历史向前分页，跳过普通消息并固定在当前委托之前', () => {
  const events = Array.from({ length: 1025 }, (_, seq) => ({
    seq,
    type: seq % 13 ? 'user/message' : 'command/run',
    data: { name: 'carry', source: { kind: seq === 0 ? 'system' : 'user' }, args: '原话 ' + seq },
  }));
  const origin = {
    id: 'assistant',
    events: (from, before) => events.slice(from, before),
  };
  const before = 1001;
  const expected = events.slice(1, before).filter(event => event.type === 'command/run').map(event => event.seq);
  const latest = readCarryMessages(origin, before, 1);
  assert.deepEqual(latest.messages, [{ seq: expected.at(-1), text: '原话 ' + expected.at(-1) }]);

  let page = readCarryMessages(origin, before);
  assert.equal(page.messages.length, 20);
  let actual = page.messages.map(item => item.seq);
  while (page.nextBefore !== undefined) {
    page = readCarryMessages(origin, page.nextBefore);
    actual = [...page.messages.map(item => item.seq), ...actual];
  }
  assert.deepEqual(actual, expected);
});

test('已有委托继续使用保存的流程与提示词，宿主已受理的消息不重复提交', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'carry-snapshot-'));
  const dbPath = join(dir, 'journal.sqlite');
  t.after(async () => {
    await unlink(dbPath);
    await rmdir(dir);
  });
  const request = {
    sessionId: 'assistant', commandId: 'old-request', messageSeq: 1,
    rawInput: '旧委托', recent: [], workspace: null,
  };
  const runId = JSON.stringify([request.sessionId, request.commandId]);
  const journal = openJournal(dbPath);
  let savedReceipt;
  let attempts = 0;
  try {
    journal.save({
      id: runId, request,
      snapshot: {
        code: `export async function handleCarryCommand(request, control) {
          const carry = await control.calls.openCarry(request.sessionId, {});
          const artifact = await control.calls.followup(carry, {
            key: 'carry.deliver', prompt: 'old.md', input: {},
          });
          return { status: 'delivered', artifact };
        }`,
        prompts: { 'old.md': '旧提示词' },
      },
      sessions: {}, calls: {}, material: {},
    });
    const host = {
      async openCarry() {},
      async submit(session, prompt) {
        assert.equal(prompt.promptText, '旧提示词');
        attempts++;
        savedReceipt = { sessionId: session.id, messageId: 'accepted' };
        throw new Error('收到宿主回执前断开');
      },
      async findReceipt() { return savedReceipt; },
      async readSettled() { return { text: '旧结果', evidence: [], turn: 1, assistantEventSeq: 2 }; },
    };
    const run = bindCarryCommand({ host, journal });
    await assert.rejects(run(request), /收到宿主回执前断开/);
    const done = await run(request);
    assert.equal(done.artifact.text, '旧结果');
    assert.equal(attempts, 1);
  } finally { journal.close(); }
});

test('宿主提供原生会话查询工具时不重复注册 Carry 历史工具', () => {
  const contexts = [];
  const scopes = [];
  const worker = { id: 'worker' };
  const ctx = {
    systemPrompt: { getContextOrder: () => 0, context: value => contexts.push(value) },
    tools: { get: (name, scope) => { scopes.push([name, scope]); return {}; }, register: () => assert.fail('不应注册重复工具') },
  };
  registerCognitionHistory(ctx, { origin: { id: 'assistant', events: () => [] }, commandSeq: 0, commandId: 'current' }, true, undefined, undefined, worker);
  assert.deepEqual(scopes, [['session_event_read', worker], ['session_event_search', worker]]);
  assert.match(contexts[0].text, /原助手会话 ID：assistant/);
  assert.match(contexts[0].text, /本次委托 ID：current/);
});

test('认知确认没有正文时不创建执行会话', async () => {
  const roles = [];
  await assert.rejects(runWorkflow('原话', async role => {
    roles.push(role);
    return { send: async () => undefined };
  }), /认知确认未提供委托正文/);
  assert.deepEqual(roles, ['cognition']);
});
