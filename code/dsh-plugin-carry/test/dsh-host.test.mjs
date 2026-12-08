import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { createDshHost } from '../src/dsh-host.mts';
import { readTurnResult } from '../src/runtime.mts';
import { registerCarryContext } from '../src/shared-context.mts';

function fakeDsh() {
  const emitter = new EventEmitter();
  const parent = { id: 'original-session' };
  const child = {
    id: 'carry-child',
    header: { parentSession: parent.id },
    events: [],
    snapshotEvents() { return this.events; },
  };
  let resident = true;
  let persist = true;
  const operations = [];
  let flushed = 0;
  const ctx = {
    agents: {
      get: id => id === parent.id ? parent : undefined,
      async resume(options) {
        operations.push({ resume: options.resumeSessionId });
        return { agent: { session: child, followup(prompt) { operations.push({ prompt }); } }, async dispose() {} };
      },
    },
    sessions: {
      get: id => resident && id === child.id ? child : undefined,
      async flush(target) {
        assert.equal(target, child);
        flushed += 1;
        return persist;
      },
    },
    sessionPersistence: {
      async stat(id) { return id === child.id ? { header: child.header } : undefined; },
      async open(id, access) {
        assert.equal(id, child.id);
        assert.equal(access, 'read');
        return {
          async read() { return { events: child.events }; },
          async close() {},
        };
      },
    },
    subagents: {
      async startActivation(spec) {
        operations.push(spec);
        return { childId: spec.childId, messageId: 'initial', result: Promise.resolve(), async dispose() {} };
      },
      interrupt(id, owner) { operations.push({ interrupted: id, owner }); },
    },
    tools: { get: () => ({ name: 'send_message' }) },
    on(event, listener) {
      emitter.on(event, listener);
      return () => emitter.off(event, listener);
    },
  };
  const host = createDshHost(ctx, {
    store: { loadByChild: id => id === child.id ? {} : undefined },
    createUserMessage(message) { return { ...message, id: 'next' }; },
  });
  return {
    ctx, child, parent, host, emitter, operations,
    leave() { resident = false; },
    failFlush() { persist = false; },
    flushed: () => flushed,
  };
}

function item(type, data, seq) { return { type, data, seq }; }
const text = value => ({ type: 'text', text: value });

test('the host starts a caller-owned activation and resumes the same stored child', async () => {
  const { host, ctx, child, parent, operations, leave } = fakeDsh();
  const signal = new AbortController().signal;
  const message = [text('round instructions'), text('exact user text')];
  assert.deepEqual(
    await host.enqueue({ parent, childId: child.id, first: true, message, signal }),
    { childId: child.id, messageId: 'initial' },
  );
  assert.equal(operations[0].provider, 'spawn');
  assert.equal(operations[0].parent, parent);
  assert.equal(operations[0].prompt, message);
  assert.equal(operations[0].delivery, 'caller');
  leave(); // rc.3 可能在上一轮结束后释放空闲的激活实例。
  assert.deepEqual(
    await host.enqueue({ parent, childId: child.id, first: false, message, signal }),
    { childId: child.id, messageId: 'next' },
  );
  assert.deepEqual(operations[1], { resume: child.id });
  assert.deepEqual(operations[2].prompt.source, { kind: 'carry-step' });
  await host.release(child.id);
});

test('the host can adopt a terminal event that arrived before it subscribed', async () => {
  const { host, child, parent, flushed } = fakeDsh();
  const receipt = { childId: child.id, messageId: 'matching' };
  child.events.push(
    item('turn/start', { turn: 7 }, 1),
    item('user/message', { id: 'matching' }, 2),
    item('assistant/message', { turn: 7, step: 1, message: { content: [text('deliverable')] } }, 3),
    item('step/end', { turn: 7, step: 1 }, 4),
    item('turn/end', { turn: 7, reason: { kind: 'completed' } }, 5),
  );
  const result = await host.readSettledEvents(receipt, { parent, signal: new AbortController().signal });
  assert.equal(flushed(), 1);
  assert.equal(readTurnResult(result.events, receipt).value.text, 'deliverable');
});

test('a claimed message rejected before user admission is matched to its blocked turn', async () => {
  const { host, child, parent } = fakeDsh();
  const receipt = { childId: child.id, messageId: 'blocked' };
  host.observeClaim({ agent: { id: child.id }, message: { id: 'blocked' }, turn: 8 });
  child.events.push(
    item('turn/start', { turn: 8 }, 1),
    item('turn/end', { turn: 8, reason: { kind: 'blocked' } }, 2),
  );
  const result = await host.readSettledEvents(receipt, { parent, signal: new AbortController().signal });
  assert.deepEqual(readTurnResult(result.events, { ...receipt, claimedTurn: result.claimedTurn }),
    { status: 'stopped', reason: 'blocked' });
});

test('a visible terminal event is not adopted when a live session cannot confirm persistence', async () => {
  const { host, child, parent, failFlush } = fakeDsh();
  const receipt = { childId: child.id, messageId: 'matching' };
  child.events.push(
    item('turn/start', { turn: 9 }, 1),
    item('user/message', { id: 'matching' }, 2),
    item('turn/end', { turn: 9, reason: { kind: 'aborted' } }, 3),
  );
  failFlush();
  await assert.rejects(host.readSettledEvents(receipt, { parent, signal: new AbortController().signal }), /未确认/);
});

test('cancellation interrupts the specific Carry child and releases listeners', async () => {
  const { host, child, parent, emitter, operations } = fakeDsh();
  const controller = new AbortController();
  const pending = host.readSettledEvents({ childId: child.id, messageId: 'waiting' },
    { parent, signal: controller.signal });
  controller.abort(new Error('user cancelled'));
  await assert.rejects(pending, /user cancelled/);
  assert.deepEqual(operations, [{ interrupted: child.id, owner: { kind: 'ancestor', agent: parent } }]);
  assert.equal(emitter.listenerCount('session/event'), 0);
});

test('the shared context tool reads only the current child, and only the requested item', async () => {
  let definition;
  let guard;
  let released = 0;
  const child = { id: 'child-A', session: { header: { parentSession: 'parent-A' } }, ctx: { tools: {
    register(value) { definition = value; return () => { released += 1; }; },
    guard(value) { guard = value; return () => { released += 1; }; },
  } } };
  const run = {
    parentId: 'parent-A', request: { workspace: 'D:/project', message: { text: 'original' } },
    outputs: [['goal', { text: 'current goal' }], ['method', { text: 'later lookup' }]],
  };
  const release = registerCarryContext(child, { loadByChild: id => id === child.id ? run : undefined });
  assert.deepEqual(JSON.parse((await definition.execute({ key: 'method' }, { agent: child })).text), { text: 'later lookup' });
  assert.deepEqual(JSON.parse((await definition.execute({}, { agent: child })).text).available, ['request', 'workspace', 'goal', 'method']);
  assert.match(guard({ name: 'send_message' }), /carry/);
  assert.equal(guard({ name: 'read' }), undefined);
  await assert.rejects(definition.execute({ key: 'method' }, { agent: { id: 'child-B' } }), /只属于/);
  release();
  assert.equal(released, 2);
});
