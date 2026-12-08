import { findRecordedReceipt } from '../src/runtime.mts';

const text = value => ({ type: 'text', text: value });

export function makeOrigin(id = 'parent', cwd = 'D:/fixture/export') {
  const journal = [];
  return {
    id,
    cwd,
    header: { cwd },
    get seq() { return journal.length; },
    snapshotEvents(from, before) { return journal.slice(from, before); },
    add(type, data) {
      const event = { seq: journal.length, type, data };
      journal.push(event);
      return event;
    },
    events(from, before) { return journal.slice(from, before); },
    eventAt(seq) { return journal[seq]; },
  };
}

export function appendCommand(origin, commandId, rawInput) {
  const anchor = origin.add('command/run', { commandId, args: rawInput, name: 'carry', source: { kind: 'user' } });
  return { commandId, rawInput, commandSeq: anchor.seq, sessionId: origin.id, origin, signal: new AbortController().signal };
}

function appendTurn(session, turn, messageId, result, prompt = [text('fixture instructions')], kind = 'plugin') {
  session.add('turn/start', { turn });
  session.add('step/start', { turn, step: 1 });
  session.add('user/message', { id: messageId, source: { kind }, content: prompt });
  if (result.progress) {
    session.add('assistant/message', { turn, step: 1, message: { content: [text(result.progress)] } });
    session.add('step/end', { turn, step: 1 });
    session.add('step/start', { turn, step: 2 });
  }
  const step = result.progress ? 2 : 1;
  if (result.content) session.add('assistant/message', { turn, step, message: { content: result.content } });
  session.add('step/end', { turn, step });
  session.add('turn/end', { turn, reason: { kind: result.reason ?? 'completed' } });
}

export function makeHost(origin, respond) {
  const calls = [];
  const children = new Map();
  const sent = new Map();
  const looseReceipts = new Set();
  const unflushed = new Set();
  return {
    calls,
    loseReceipt(output) { looseReceipts.add(output); },
    holdFlush(output) { unflushed.add(output); },
    releaseFlush(output) { unflushed.delete(output); },
    origin(id) {
      if (origin.id !== id) throw new Error('no such origin');
      return origin;
    },
    async enqueue(call) {
      const { childId, first, attemptId, parentId, output, message } = call;
      calls.push(structuredClone({ childId, first, attemptId, parentId, output, message }));
      if (call.parentId !== origin.id) throw new Error('wrong parent');
      if (call.first) {
        if (children.has(call.childId)) throw new Error('duplicate child');
        children.set(call.childId, makeOrigin(call.childId));
      }
      const session = children.get(call.childId);
      if (!session || sent.has(call.attemptId)) throw new Error('unknown child or duplicate send');
      const turn = calls.length * 2;
      const messageId = 'message-' + call.childId + '-' + turn;
      const receipt = { childId: call.childId, messageId };
      const unrelated = { content: [text('unrelated turn')] };
      appendTurn(session, turn - 1, 'unrelated-' + turn, unrelated);
      const kind = call.first ? 'user' : 'plugin';
      session.add('agent/inbox/spliced', { inserted: [{ id: messageId, source: { kind }, content: call.message }] });
      appendTurn(session, turn, messageId, await respond(call), call.message, kind);
      sent.set(call.attemptId, { output: call.output, receipt, end: session.events().length });
      if (looseReceipts.delete(call.output)) throw new Error('lost receipt after host acceptance');
      return receipt;
    },
    async findReceipt(childId, attemptId) {
      const session = children.get(childId);
      return session ? findRecordedReceipt(childId, attemptId, session.events()) : undefined;
    },
    async readSettledEvents(receipt) {
      const entry = [...sent.values()].find(record => record.receipt.messageId === receipt.messageId);
      const session = children.get(receipt.childId);
      if (!entry || !session) return { events: [] };
      const end = unflushed.has(entry.output) ? entry.end - 1 : entry.end;
      return { events: session.events(0, end) };
    },
  };
}

export function makeJobsStub() {
  const jobs = new Map();
  return {
    records: jobs,
    attachController() { return () => {}; },
    start(spec) {
      const job = { id: 'carry-stub-' + (jobs.size + 1), owner: spec.owner, output: '', progress: [] };
      const hooks = spec.run({
        id: job.id,
        append(text) { job.output += text; },
        updateProgress(text) { job.progress.push(text); },
      });
      Object.assign(job, hooks);
      jobs.set(job.id, job);
      return job.id;
    },
    async wait(id, _timeout, owner) {
      const job = jobs.get(id);
      if (job.owner !== owner) throw new Error('wrong job owner');
      return job.done;
    },
  };
}
