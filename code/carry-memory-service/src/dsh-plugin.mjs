import { readFileSync, realpathSync, existsSync } from 'node:fs';
import { resolve, relative, dirname, join } from 'node:path';
import { registerMemoryFinish } from '../../dsh-plugin-carry/src/memory-finish.mts';
import { loadCarryMemory } from '../../dsh-plugin-carry/src/memory-store.mts';
import { maintenanceRole } from '../../dsh-plugin-carry/src/memory-prompts.mts';
import { atomicJson, digest, inside } from './fs.mjs';
import { memoryTarget } from './publication.mjs';

export const inject = ['agents', 'tools', 'systemPrompt', 'sessions', 'permissionPresets'];

export function applyMaintenance(ctx, p) {
  let agent, controller, phase = 0, active, invalid = false;
  const permission = () => agent.ctx.get('permissionPresets');
  const put = value => atomicJson(p.receipt, { runId: p.runId, requestId: p.requestId, ...value });
  const roots = [p.scope.root, p.folder, p.cwd].map(path => realpathSync(path));
  const stage = realpathSync(p.scope.root);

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
    const raw = exec.arguments?.file_path ?? exec.arguments?.path;
    try {
      const path = physical(raw);
      if (exec.name === 'read' && roots.some(root => inside(root, path))) return;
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
      agent.ctx.tools.restrict({ allow: ['read', 'write', 'edit'] });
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
    try {
      const c = JSON.parse(readFileSync(p.control, 'utf8'));
      const text = message.content.filter(block => block.type === 'text').map(block => block.text).join('');
      if (active || c.runId !== p.runId || c.requestId !== p.requestId || c.sessionId !== agent.id ||
        c.phase !== phase + 1 || c.phase > 3 || typeof c.nonce !== 'string' || c.textHash !== digest(text) ||
        permission().current(agent.session) !== p.permission) throw new Error('Invalid maintenance stage binding');
      phase = c.phase;
      active = { phase, turn, nonce: c.nonce, sessionId: agent.id, messageId: message.id };
      controller.enter(phase);
    } catch (error) {
      invalid = true;
      void put({ phase: phase + 1, error: String(error) });
    }
  });
  ctx.on('session/event', async (session, event) => {
    if (invalid || !active || session.id !== agent?.id || event.type !== 'turn/end' || event.data.turn !== active.turn) return;
    const settled = active;
    active = undefined;
    try {
      const events = agent.session.snapshotEvents();
      const submission = phase === 3 ? await controller.result(events, settled.turn) : undefined;
      await put({ ...settled, events, submission, reason: event.data.reason });
    } catch (error) {
      invalid = true;
      await put({ ...settled, error: String(error) });
    }
  });
}
