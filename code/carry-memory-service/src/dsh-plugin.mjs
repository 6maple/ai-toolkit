import { readFileSync, realpathSync, existsSync, appendFileSync } from 'node:fs';
import { resolve, relative, dirname, join } from 'node:path';
import { registerMemoryFinish } from '../../dsh-plugin-carry/src/memory-finish.mts';
import { loadCarryMemory } from '../../dsh-plugin-carry/src/memory-store.mts';
import { maintenanceRole } from '../../dsh-plugin-carry/src/memory-prompts.mts';
import { atomicJson, digest, inside } from './fs.mjs';
import { memoryTarget } from './publication.mjs';

export const inject = ['agents', 'tools', 'systemPrompt', 'sessions', 'permissionPresets', 'llm'];

export function applyMaintenance(ctx, p) {
  let agent, controller, readOnlyTools, phase = 0, active, invalid = false, canRetryFinish = false;
  const permission = () => agent.ctx.get('permissionPresets');
  const put = value => atomicJson(p.receipt, { runId: p.runId, requestId: p.requestId, ...value });
  const roots = [p.scope.root, p.folder, p.cwd].map(path => realpathSync(path));
  const stage = realpathSync(p.scope.root);
  let callSequence = 0;
  // Record only execution metadata, never prompt, tool arguments, or response text.
  function trace(event, detail = {}) {
    try { appendFileSync(p.diagnostics, JSON.stringify({ time: Date.now(), phase, event, ...detail }) + '\n'); }
    catch { /* Diagnostic failure must not alter the native execution. */ }
  }
  ctx.on('llm/stream', async function* (options, next) {
    if (!agent || !active || invalid || (options.sessionId && options.sessionId !== agent.id)) {
      yield* next();
      return;
    }
    const call = ++callSequence, started = Date.now(), purpose = options.purpose === 'auto-review' ? 'auto-review' : 'model';
    trace('llm-start', { call, purpose, ...(purpose === 'model' ? { tools: options.tools?.map(tool => tool.name) ?? [] } : {}) });
    let first = true, finish;
    try {
      for await (const chunk of next()) {
        if (first) { trace('llm-first-chunk', { call, purpose, elapsedMs: Date.now() - started }); first = false; }
        if (chunk.type === 'finish') finish = chunk.reason.kind;
        yield chunk;
      }
    } catch (error) {
      trace('llm-exception', { call, purpose, elapsedMs: Date.now() - started });
      throw error;
    } finally {
      trace('llm-end', { call, purpose, finish: finish ?? 'no-finish', elapsedMs: Date.now() - started });
    }
  }, { global: true, prepend: true });
  ctx.on('tools/result', (exec, result) => {
    if (exec.agent !== agent || !active) return;
    const code = result.error?.info?.code;
    const message = result.error?.message ?? '';
    const failure = !result.isError ? undefined
      : message.startsWith('Carry maintenance:') ? 'maintenance-scope'
      : /^Auto review rejected tool/u.test(message) ? 'auto-review-denied'
      : /^Auto review of tool/u.test(message) ? 'auto-review-failed'
      : code === 'FS_NOT_FOUND' || /ENOENT|no such file|file not found/u.test(message) ? 'file-not-found'
      : code === 'FS_NOT_REGULAR_FILE' ? 'not-a-regular-file'
      : 'other';
    trace('tool-result', { name: exec.name, isError: !!result.isError,
      ...(failure ? { failure } : {}), ...(typeof code === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(code) ? { code } : {}) });
  }, { global: true });

  function physical(raw) {
    if (typeof raw !== 'string' || !raw || raw.includes('\0')) throw new Error('Invalid file path');
    const path = resolve(p.cwd, raw);
    let parent = path, rest = [];
    while (!existsSync(parent)) {
      const next = dirname(parent);
      if (next === parent) throw new Error('Invalid path root');
      rest.unshift(relative(next, parent));
      parent = next;
    }
    const actual = resolve(realpathSync(parent), ...rest);
    return actual;
  }
  function permitted(exec) {
    if (exec.agent !== agent || invalid || !active) return 'Carry maintenance: no authorized stage';
    if (exec.name === 'carry_memory_finish') return phase === 3 ? undefined : 'Carry maintenance: finish is only available in M3';
    const raw = exec.arguments?.file_path ?? exec.arguments?.path ?? (exec.name === 'glob' ? p.cwd : undefined);
    try {
      const path = physical(raw);
      if ((exec.name === 'read' || exec.name === 'glob') && roots.some(root => inside(root, path))) return;
      if ((exec.name === 'write' || exec.name === 'edit') && phase >= 2 && inside(stage, path)) {
        const target = memoryTarget({ ...p.scope, root: stage, globalDir: realpathSync(p.scope.globalDir),
          ...(p.scope.project ? { project: { ...p.scope.project, directory: realpathSync(p.scope.project.directory) } } : {}) }, relative(stage, path));
        // Refuse lexical aliases to another file, even inside the working copy.
        if (target === path && resolve(p.cwd, raw) === path) return;
      }
    } catch {}
    return 'Carry maintenance: file is outside the allowed stage or memory scope';
  }
  ctx.systemPrompt.section({ name: 'carry-memory-maintenance', order: 80, interpolate: false, text: maintenanceRole });
  ctx.on('agent/created', async ({ agent: created }) => {
    if (agent) return;
    agent = created;
    try {
      agent.ctx.tools.restrict({ allow: ['read', 'glob', 'write', 'edit'] });
      readOnlyTools = agent.ctx.tools.restrict({ allow: ['read', 'glob'] });
      controller = registerMemoryFinish(agent.ctx, agent, p.scope);
      agent.ctx.tools.guard(permitted);
      const perms = permission();
      if (!perms?.names.includes(p.permission)) throw new Error('DSH permission preset unavailable: ' + p.permission);
      perms.set(agent.session, p.permission);
      if (perms.current(agent.session) !== p.permission) throw new Error('DSH permission preset did not take effect');
      const cores = await loadCarryMemory(agent, p.scope, new AbortController().signal, true);
      if (cores.some(core => core.status === 'unavailable')) throw new Error('Required memory core is unavailable');
      await put({ phase: 0, sessionId: agent.id, permission: perms.current(agent.session) });
    } catch (error) {
      invalid = true;
      await put({ phase: 0, error: String(error) });
    }
  });
  ctx.on('agent/inbox/claimed', ({ agent: claimed, message, turn }) => {
    if (claimed !== agent || invalid) return;
    let c;
    try {
      c = JSON.parse(readFileSync(p.control, 'utf8'));
      const text = message.content.filter(block => block.type === 'text').map(block => block.text).join('');
      const retry = phase === 3 && canRetryFinish && c.phase === 3 && c.attempt === 1;
      if (active || c.runId !== p.runId || c.requestId !== p.requestId || c.sessionId !== agent.id ||
        (!retry && (c.phase !== phase + 1 || c.attempt !== 0)) || c.phase > 3 || typeof c.nonce !== 'string' || c.textHash !== digest(text) ||
        permission().current(agent.session) !== p.permission) throw new Error('Invalid maintenance stage binding');
      phase = c.phase;
      if (phase === 2) { readOnlyTools?.(); readOnlyTools = undefined; }
      canRetryFinish = false;
      active = { phase, turn, attempt: c.attempt, nonce: c.nonce, sessionId: agent.id, messageId: message.id };
      if (!retry) controller.enter(phase);
      trace('stage-claimed', { attempt: c.attempt });
    } catch (error) {
      invalid = true;
      void put({ phase: c?.phase ?? phase + 1, nonce: c?.nonce, error: String(error) });
    }
  });
  ctx.on('session/event', async (session, event) => {
    if (invalid || !active || session.id !== agent?.id || event.type !== 'turn/end' || event.data.turn !== active.turn) return;
    trace('turn-end', { reason: event.data.reason.kind });
    const settled = active;
    active = undefined;
    try {
      const events = agent.session.snapshotEvents();
      // A single continuation is allowed only if M3 ended normally and never
      // attempted the native finish tool. A failed or incomplete submission
      // is not eligible, and all original events remain available for review.
      if (phase === 3 && event.data.reason.kind === 'completed' &&
        !events.some(e => e.type === 'tool/call' && e.data.name === 'carry_memory_finish')) {
        canRetryFinish = settled.attempt === 0;
        await put({ ...settled, events, missingSubmission: true, reason: event.data.reason });
        return;
      }
      const submission = phase === 3 ? await controller.result(events, settled.turn) : undefined;
      await put({ ...settled, events, submission, reason: event.data.reason });
    } catch (error) {
      invalid = true;
      await put({ ...settled, error: String(error) });
    }
  });
}
