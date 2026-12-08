import { join, resolve, relative, isAbsolute } from 'node:path';
import { rm } from 'node:fs/promises';
import { checkedPath, atomicText, optionalText, digest, inside } from './fs.mjs';

const hash = text => text === null ? null : digest(text);
export function memoryTarget(scope, name) {
  if (typeof name !== 'string' || isAbsolute(name) || !name.endsWith('.md')) throw new Error('Invalid memory path');
  const path = resolve(scope.root, name);
  for (const [directory, core] of [[scope.globalDir, 'USER.md'], ...(scope.project ? [[scope.project.directory, 'MEMORY.md']] : [])]) {
    if (path === join(directory, core) || (inside(join(directory, 'topics'), path) && path !== join(directory, 'topics'))) {
      if (relative(scope.root, path) !== name) throw new Error('Noncanonical memory path');
      return path;
    }
  }
  throw new Error('Memory path outside global or selected project scope');
}

export function buildPlan(request, record, outcome, before, after, stageRoot) {
  const files = [];
  for (const name of new Set([...before.keys(), ...after.keys()])) {
    const old = before.get(name) ?? null, next = after.get(name) ?? null;
    if (old === next) continue;
    if (next !== null && [stageRoot, stageRoot.replaceAll('\\', '/'), stageRoot.replaceAll('\\', '\\\\')].some(p => next.includes(p))) {
      throw new Error('Memory contains a temporary staging path: ' + name);
    }
    files.push({ name, before: hash(old), after: hash(next), text: next });
  }
  return { version: 1, requestId: request.id, submissionId: record.id, workspace: record.workspace,
    workspaceId: record.workspaceId, session: outcome.session, report: outcome.report, files };
}

export async function validatePlan(scope, plan) {
  if (plan?.version !== 1 || !Array.isArray(plan.files) || typeof plan.report !== 'string' || !plan.report.trim() || typeof plan.session !== 'string' || !plan.session) throw new Error('Invalid prepared publication');
  const seen = new Set();
  const files = [];
  for (const file of plan.files) {
    if (seen.has(file.name) || (file.text !== null && typeof file.text !== 'string') ||
      hash(file.text) !== file.after || (file.before !== null && !/^[0-9a-f]{64}$/.test(file.before))) throw new Error('Invalid publication file');
    seen.add(file.name);
    const path = await checkedPath(scope.root, memoryTarget(scope, file.name));
    const current = hash(await optionalText(path));
    if (current !== file.before && current !== file.after) throw new Error('Memory changed outside the maintenance service: ' + file.name);
    files.push({ ...file, path, current });
  }
  return files;
}

// Roll forward an already reviewed batch after a process interruption.
// Individual replacements are atomic; the file group is not atomic to readers.
export async function publishPlan(scope, plan, afterFile = async () => {}) {
  const files = await validatePlan(scope, plan);
  for (const file of files) {
    if (file.current !== file.after) {
      await checkedPath(scope.root, file.path);
      if (hash(await optionalText(file.path)) !== file.before) throw new Error('Memory changed during publication: ' + file.name);
      if (file.text === null) await rm(file.path);
      else await atomicText(file.path, file.text);
      if (hash(await optionalText(file.path)) !== file.after) throw new Error('Published memory readback failed: ' + file.name);
    }
    await afterFile(file.name);
  }
  return files.map(file => file.name);
}
