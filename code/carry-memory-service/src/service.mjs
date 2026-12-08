import { randomUUID } from 'node:crypto';
import { mkdir, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { resolveMemoryScope as cliScope } from '../../carry-memory-cli/src/scope.mjs';
import { listSubmissionFiles, readSubmission, validateSubmission, inboxDirectory } from '../../carry-memory-cli/src/inbox.mjs';
import { openMemoryQueue } from '../../dsh-plugin-carry/src/memory-queue.mts';
import { resolveMemoryScope, prepareMemoryDirectories } from '../../dsh-plugin-carry/src/memory-store.mts';
import { snapshotMemory } from '../../dsh-plugin-carry/src/memory-rounds.mts';
import { atomicJson, atomicText, optionalJson, checkedPath } from './fs.mjs';
import { buildPlan, publishPlan, validatePlan, memoryTarget } from './publication.mjs';

const owner = id => 'carry-cli:' + id;
const key = id => JSON.stringify(['carry-cli', id]);
const external = request => request.owner.startsWith('carry-cli:');
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export async function openService(root, { run, log = () => {}, afterFile, signal } = {}) {
  const queue = openMemoryQueue(root);
  root = queue.root;
  const acceptedDir = join(root, 'accepted'), receiptDir = join(root, 'receipts'), planDir = join(root, 'publications'), runsDir = join(root, 'maintenance-runs');
  const path = (directory, id) => join(directory, id + '.json');
  const state = request => request.state === 'pending' ? 'queued' : request.state;
  async function receipt(record, request, extra = {}) {
    const prior = await optionalJson(path(receiptDir, record.id));
    if (!Object.keys(extra).length && prior?.requestId === request.id && prior.state === state(request) && prior.report === (request.report ?? null) && prior.maintenanceSession === (request.maintenanceSession ?? null)) return;
    await atomicJson(path(receiptDir, record.id), { id: record.id, kind: record.kind, requestId: request.id, state: state(request),
      report: request.report ?? null, maintenanceSession: request.maintenanceSession ?? null, updatedAt: new Date().toISOString(), ...extra });
  }
  async function scopeFor(record) {
    const a = await cliScope(record.workspace, { brainRoot: root });
    const b = await resolveMemoryScope(record.workspace, root);
    if (a.workspaceError || b.workspaceError || (a.project?.id ?? null) !== record.workspaceId || (b.project?.id ?? null) !== record.workspaceId) throw new Error('Submission workspace no longer resolves to its recorded project');
    return b;
  }
  async function accepted(id) {
    if (!uuid.test(id)) throw new Error('Invalid submission ID');
    const record = await optionalJson(path(acceptedDir, id));
    return validateSubmission(record, id);
  }
  async function admit() {
    const records = [];
    for (const name of await listSubmissionFiles(root)) {
      try { records.push({ name, record: await readSubmission(root, name) }); }
      catch (error) { log('invalid submission ' + name + ': ' + error.message); }
    }
    records.sort((a,b) => a.record.timestamp.localeCompare(b.record.timestamp) || a.record.id.localeCompare(b.record.id));
    for (const { name, record } of records) {
      signal?.throwIfAborted();
      try {
        const old = await optionalJson(path(acceptedDir, record.id));
        if (old && JSON.stringify(old) !== JSON.stringify(record)) throw new Error('Conflicting submission ID');
        if (!old) {
          await scopeFor(record);
          await atomicJson(path(acceptedDir, record.id), record);
        }
        const request = queue.enqueue(owner(record.id), { key: key(record.id), text: JSON.stringify(record) });
        await receipt(record, request);
        await rm(join(inboxDirectory(root), name));
      } catch (error) { log('submission ' + record.id + ': ' + error.message); }
    }
  }
  async function reconcile() {
    let names;
    try { names = await readdir(acceptedDir); }
    catch (error) { if (error.code === 'ENOENT') return; throw error; }
    for (const name of names) {
      const id = name.endsWith('.json') ? name.slice(0, -5) : '';
      if (!uuid.test(id)) continue;
      const record = await accepted(id);
      const req = queue.explicitRequest(key(id));
      if (req) await receipt(record, req);
    }
  }
  async function commit(plan, record, request) {
    const scope = await scopeFor(record);
    if (plan.requestId !== request.id || plan.submissionId !== record.id || plan.workspace !== record.workspace || plan.workspaceId !== record.workspaceId) throw new Error('Prepared publication identity mismatch');
    if (request.state === 'completed') { await receipt(record, request); await rm(path(planDir, request.id)); return; }
    if (request.state === 'failed') { queue.retryOwner(request.owner); request = queue.get(request.id); }
    if (request.state === 'pending') { queue.start(request.id); request = queue.get(request.id); }
    if (request.state !== 'running') throw new Error('Prepared publication has no active queue request');
    await publishPlan(scope, plan, afterFile);
    queue.complete(request, { session: plan.session, report: plan.report, remaining: false });
    await receipt(record, queue.get(request.id), { changed: plan.files.map(f => f.name) });
    await rm(path(planDir, request.id));
  }
  async function recoverPlans() {
    let names;
    try { names = await readdir(planDir); }
    catch (error) { if (error.code === 'ENOENT') return; throw error; }
    for (const name of names.filter(n => n.endsWith('.json')).sort()) {
      const plan = await optionalJson(join(planDir, name));
      if (name !== plan?.requestId + '.json') throw new Error('Invalid prepared publication name');
      const request = queue.get(plan.requestId);
      if (!request || !external(request)) throw new Error('Prepared publication has no owned queue request');
      await commit(plan, await accepted(plan.submissionId), request);
    }
  }
  async function process(request) {
    const record = await accepted(request.owner.slice('carry-cli:'.length));
    queue.start(request.id);
    let directory, prepared = false;
    try {
      const scope = await scopeFor(record);
      await checkedPath(root, scope.globalDir);
      if (scope.project) await checkedPath(root, scope.project.directory);
      await prepareMemoryDirectories(scope);
      const before = await snapshotMemory(scope);
      if (!request.batch) queue.freeze(request.id, { text: JSON.stringify(record), positions: {}, ranges: [], remaining: false });
      else if (JSON.parse(request.batch).text !== JSON.stringify(record)) throw new Error('Frozen material differs from admitted source');
      await receipt(record, queue.get(request.id));
      directory = join(runsDir, randomUUID());
      const stage = join(directory, 'stage'), folder = join(directory, 'work');
      await mkdir(folder, { recursive: true, mode: 0o700 });
      const stagedScope = await resolveMemoryScope(record.workspace, stage);
      await prepareMemoryDirectories(stagedScope);
      for (const [name, text] of before) await atomicText(memoryTarget(stagedScope, name), text);
      const materialsPath = join(folder, 'materials.txt');
      await atomicText(materialsPath, JSON.stringify({
        submissionId: record.id, kind: record.kind, host: record.host, workspace: record.workspace,
        sourceType: record.kind === 'explicit' ? 'host-relayed user request; original session events not independently supplied' : 'host-submitted assistant observation; verify source and scope',
        text: record.text,
      }, null, 2));
      signal?.throwIfAborted();
      const outcome = await run({ scope: stagedScope, directory, folder, materialsPath, record, signal });
      if (!outcome || typeof outcome.session !== 'string' || !outcome.session || typeof outcome.report !== 'string' || !outcome.report.trim()) throw new Error('Missing verified maintenance result');
      const after = await snapshotMemory(stagedScope);
      const current = await snapshotMemory(scope);
      if (current.size !== before.size || [...before].some(([n,t]) => current.get(n) !== t)) throw new Error('Memory changed during maintenance; rerun from current memory');
      const plan = buildPlan(request, record, outcome, before, after, stage);
      await validatePlan(scope, plan);
      await atomicJson(path(planDir, request.id), plan);
      prepared = true;
      await commit(plan, record, queue.get(request.id));
    } catch (error) {
      // Once a plan is durable, recover it before starting any new work.
      if (prepared) throw error;
      queue.fail(request.id, error);
      await receipt(record, queue.get(request.id));
      log('maintenance ' + record.id + ': ' + error.message);
    } finally {
      if (directory) await rm(directory, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
    }
  }
  async function cycle({ retry } = {}) {
    signal?.throwIfAborted();
    await recoverPlans();
    await reconcile();
    await admit();
    if (retry) {
      const record = await accepted(retry);
      const request = queue.explicitRequest(key(record.id));
      if (!request) throw new Error('Submission has not been admitted');
      queue.retryOwner(request.owner);
      await receipt(record, queue.get(request.id));
    }
    for (const request of queue.pending()) {
      signal?.throwIfAborted();
      if (external(request)) await process(request);
    }
    return queue.counts();
  }
  return { cycle, close: () => queue.close() };
}
