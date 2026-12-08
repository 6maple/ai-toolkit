import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm, rmdir, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { name } from '../lib/index.js';
import { installCarry } from '../src/index.mts';
import { makeJobsStub } from './host-stub.mjs';

test('an explicit legacy workflow still runs five DSH turns through the command', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'carry-plugin-'));
  const stateFile = join(temp, 'runs.sqlite');
  const memoryRoot = join(temp, 'memory');
  const emitter = new EventEmitter();
  const agents = new Map();
  const calls = [];
  const cold = new Map();
  const tools = new Map();
  const jobs = makeJobsStub();
  let definition;

  function makeSession(id, parentSession) {
    const events = [];
    return {
      id,
      header: { id, parentSession, cwd: 'D:/fixture/sample' },
      get seq() { return events.length; },
      eventAt(seq) { return events[seq]; },
      snapshotEvents(from, before) { return events.slice(from, before); },
      append(type, data, ignorable) {
        const event = { seq: events.length, type, data };
        events.push(event);
        emitter.emit('session/event', this, event);
      },
    };
  }

  const parent = { id: 'parent', session: makeSession('parent') };
  agents.set(parent.id, parent);

  function createRound(child, content, source, messageId) {
    const turn = calls.length + 1;
    const id = messageId ?? 'message-' + turn;
    calls.push({ child: child.id, content, source });
    // 模拟 Carry 开始监听之前，这一轮已经结束。
    child.session.append('turn/start', { turn });
    emitter.emit('agent/inbox/claimed', { agent: child, message: { id }, turn });
    child.session.append('user/message', { id, content, source });
    child.session.append('assistant/message', { turn, step: 1, message: { content: [
      { type: 'text', text: turn === 4 ? '已经完成' : 'result-' + turn },
    ] } });
    child.session.append('step/end', { turn, step: 1 });
    child.session.append('turn/end', { turn, reason: { kind: 'completed' } });
    return id;
  }

  const writeRecord = (session, type, data) => session.append(type, data, true);
  const ctx = {
    sessionProjections: { async register() {} },
    jobs,
    agents: {
      list: () => [...agents.values()],
      get: id => agents.get(id),
      async resume({ resumeSessionId }) {
        const child = cold.get(resumeSessionId);
        assert.ok(child);
        assert.equal(agents.has(resumeSessionId), false);
        child.followup = message => createRound(child, message.content, message.source, message.id);
        agents.set(resumeSessionId, child);
        emitter.emit('agent/created', { agent: child });
        return { agent: child, async dispose() { agents.delete(child.id); emitter.emit('agent/disposed', { agent: child }); } };
      },
    },
    commands: { register(value) { if (value.name === 'carry') definition = value; return () => {}; } },
    sessions: { get: id => agents.get(id)?.session, async flush() { return true; } },
    sessionPersistence: {
      async stat(id) { return cold.has(id) ? { header: cold.get(id).session.header } : undefined; },
      async open(id) { return { async read() { return { events: cold.get(id).session.snapshotEvents() }; }, async close() {} }; },
    },
    subagents: {
      async startActivation({ childId, parent: origin, prompt, delivery }) {
        assert.equal(origin, parent);
        assert.equal(delivery, 'caller');
        const child = {
          id: childId,
          session: makeSession(childId, parent.id),
          ctx: { tools: {
            guard() { return () => {}; },
            register(tool) { tools.set(childId, tool); return () => tools.delete(childId); },
          } },
        };
        agents.set(childId, child);
        emitter.emit('agent/created', { agent: child });
        const messageId = createRound(child, prompt, { kind: 'user' });
        cold.set(childId, child);
        const result = Promise.resolve().then(() => {
          agents.delete(childId);
          emitter.emit('agent/disposed', { agent: child });
        });
        return { childId, messageId, result, async dispose() { await result; } };
      },
    },
    tools: { get() { return undefined; } },
    on(event, listener) { emitter.on(event, listener); return () => emitter.off(event, listener); },
    effect(activate) { const dispose = activate(); emitter.on('dispose', dispose); return dispose; },
  };
  try {
    assert.equal(name, 'dsh-plugin-carry');
    await installCarry(ctx, { stateFile, memoryRoot, workflowPath: fileURLToPath(new URL('../src/legacy-workflow.mts', import.meta.url)) }, writeRecord);
    assert.equal(definition.name, 'carry');
    const rawInput = '  看看导出为什么慢\n';
    parent.session.append('command/run', { commandId: 'carry-1', name: 'carry', args: rawInput, source: { kind: 'user' } });
    const result = await definition.handler({
      agent: parent, rawInput, commandId: 'carry-1', attachments: [],
      signal: new AbortController().signal,
    });
    assert.match(result.text, /已受理.*carry-stub-1/);
    const job = jobs.records.get('carry-stub-1');
    assert.equal(job.owner, parent.id);
    assert.equal((await job.done).status, 'completed');
    assert.equal(job.output, 'result-5');
    assert.equal(calls.length, 5);
    assert.equal(new Set(calls.map(call => call.child)).size, 1);
    assert.equal(calls.slice(1).every(call => call.source.kind === 'carry-step'), true);
    const request = calls[0].content.find(block => block.text.startsWith('[request]\n'));
    assert.equal(JSON.parse(request.text.slice('[request]\n'.length)).message.text, rawInput);
    assert.equal(agents.has(calls[0].child), false);
    assert.equal(tools.has(calls[0].child), false);
  } finally {
    await Promise.all(emitter.listeners('dispose').map(dispose => dispose()));
    await unlink(stateFile).catch(error => { if (error.code !== 'ENOENT') throw error; });
    await rm(memoryRoot, { recursive: true, force: true });
    await unlink(join(temp,'diagnostics.jsonl')).catch(error=>{if(error.code!=='ENOENT')throw error;});
    await rmdir(temp);
  }
});
