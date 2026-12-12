import { randomUUID } from 'node:crypto';
import { readableMaterial } from './material-text.mjs';
import { loadCarryMemory } from '../../dsh-plugin-carry/src/memory-store.mts';
import { description, investigationRole, labelHelp, promptHelp, investigationPrompt } from './investigation-prompts.mjs';

export const toolName = 'carry_memory_investigate';

// The manager owns cancellation up to publication. Afterwards the caller
// owns this specific activation, including the race during startActivation.
export async function collectReport(activation, signal) {
  let disposal;
  const dispose = () => disposal ??= Promise.resolve().then(() => activation.dispose());
  const abort = () => { void dispose().catch(() => {}); };
  signal.addEventListener('abort', abort, { once: true });
  try {
    if (signal.aborted) abort();
    const { stopReason, output } = await activation.result;
    signal.throwIfAborted();
    if (stopReason !== 'completed') throw Error('Investigation stopped: ' + stopReason);
    // DSH includes provider reasoning blocks alongside the final answer.
    // They are not part of the report and must never reach the caller.
    const answer = output.filter(block => block.type !== 'reasoning');
    if (!answer.every(block => block.type === 'text' && typeof block.text === 'string'))
      throw Error('Investigation returned non-text output');
    const report = answer.map(block => block.text).join('');
    if (!report.trim()) throw Error('Investigation returned no report');
    return report;
  } finally {
    signal.removeEventListener('abort', abort);
    await dispose();
    signal.throwIfAborted();
  }
}

export function registerInvestigations(ctx, parent, p, currentTurn, guard) {
  const pending = new Map();
  let count = 0;
  const allowed = caller => caller === parent && !!currentTurn();
  async function flush(session) {
    if (!await ctx.sessions.flush(session)) throw Error('Investigation session not durably saved');
  }

  async function setup(child) {
    const task = pending.get(child.id);
    if (!task) return;
    const { parentSession, origin } = child.session.header;
    if (parentSession !== parent.id || origin !== 'subagent' || task.turn !== currentTurn())
      throw Error('Invalid investigation session binding');
    task.signal.throwIfAborted();
    if (p.permission === 'auto' && (child.ctx.get('permissionPresets')?.current(child.session) !== 'auto' ||
        child.ctx.get('approval')?.overrideOf(child.session) !== 'never'))
      throw Error('Investigation did not inherit automatic review');
    child.ctx.tools.restrict({ allow: ['read', 'glob'] });
    child.ctx.tools.guard(guard);
    child.ctx.systemPrompt.section({ name: 'carry-memory-maintenance', order: 80,
      interpolate: false, text: investigationRole });
    child.session.append('plugin:carry/memory-run', { owner: 'carry-memory-service:' + p.requestId }, true);
    await flush(child.session);
    const cores = await loadCarryMemory(child, p.scope, task.signal, 'investigation');
    if (cores.some(core => core.status === 'unavailable')) throw Error('Required investigation core unavailable');
    task.agent = child;
  }

  // Capture durability while the child still has a live Session. The native
  // manager may already have disposed its handle when result resolves.
  ctx.on('session/event', (session, event) => {
    const task = pending.get(session.id);
    if (task && event.type === 'turn/end') {
      task.saved = flush(session);
      task.saved.catch(() => {});
    }
  }, { global: true });

  parent.ctx.tools.register({
    name: toolName, description,
    parameters: { type: 'object', properties: {
      description: { type: 'string', description: labelHelp },
      prompt: { type: 'string', description: promptHelp },
    }, required: ['description', 'prompt'], additionalProperties: false },
    output: {
      schema: { type: 'object', properties: {
        report: { type: 'string' }, toolFailures: { type: 'array', items: { type: 'object', properties: {
          tool: { type: 'string' }, failure: { type: 'string' }, code: { type: 'string' },
        }, required: ['tool', 'failure'] } },
      }, required: ['report', 'toolFailures'] },
      // The spill store saves rendered text verbatim. Native read truncates
      // long individual lines, even when it can page through the whole file.
      render(_args, value) { return [{ type: 'text', text: readableMaterial(JSON.stringify(value)) }]; },
    },
    isConcurrencySafe: () => true,
    async execute({ description: label, prompt }, exec) {
      const { signal, callId } = exec;
      signal.throwIfAborted();
      if (!allowed(exec.agent) || !label.trim() || !prompt.trim() || !callId)
        throw Error('Invalid investigation request');
      const turn = currentTurn(), childId = randomUUID();
      const task = { signal, turn, toolFailures: [] };
      count++;
      pending.set(childId, task);
      try {
        parent.session.append('plugin:carry/investigation', {
          requestId: p.queueRequestId, submissionId: p.requestId, runId: p.runId,
          phase: turn.phase, parentId: parent.id, callId, childId,
        }, true);
        await flush(parent.session);
        signal.throwIfAborted();
        const activation = await ctx.subagents.startActivation({
          provider: 'spawn', childId, label, parent, signal, delivery: 'caller',
          prompt: [{ type: 'text', text: investigationPrompt(turn.phase, p.source, prompt) }],
        });
        const report = await collectReport(activation, signal);
        if (activation.childId !== childId || !task.agent || !task.saved || currentTurn() !== turn ||
            !parent.session.snapshotEvents().some(e => e.type === 'subagent/catalog' && e.data.childId === childId))
          throw Error('Missing investigation session or catalog record');
        await task.saved;
        await flush(parent.session);
        signal.throwIfAborted();
        return { report, toolFailures: task.toolFailures };
      } finally {
        pending.delete(childId);
      }
    },
  }, { when: ({ agent }) => allowed(agent) });

  return {
    setup,
    get count() { return count; },
    task(agent) {
      const item = pending.get(agent.id);
      return item && item.agent === agent && item.turn === currentTurn() ? item : undefined;
    },
  };
}
