import { mkdir, open, readFile, readdir, link, rm } from 'node:fs/promises';
import { join } from 'node:path';

const idPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const workspaceIdPattern = /^[0-9a-f]{64}$/;

export function validateSubmission(record, expectedId = record?.id) {
  if (!record || typeof record !== 'object' || Array.isArray(record) ||
      typeof record.id !== 'string' || !idPattern.test(record.id) || record.id !== expectedId ||
      !['explicit', 'note'].includes(record.kind) ||
      typeof record.timestamp !== 'string' || !Number.isFinite(Date.parse(record.timestamp)) ||
      typeof record.cwd !== 'string' || !record.cwd ||
      typeof record.host !== 'string' || !record.host.trim() ||
      typeof record.text !== 'string' || !record.text.trim() ||
      (record.workspace === null ? record.workspaceId !== null :
        typeof record.workspace !== 'string' || !record.workspace || !workspaceIdPattern.test(record.workspaceId))) {
    throw new Error('Invalid Carry memory submission: ' + String(expectedId));
  }
  return record;
}

export function inboxDirectory(root) {
  return join(root, 'submissions');
}

// Each submission is published only after its complete UTF-8 body is written.
// A consumer must persist the request and material before removing this file.
export async function publishSubmission(root, record) {
  validateSubmission(record);
  const directory = inboxDirectory(root);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const temporary = join(directory, record.id + '.tmp');
  const destination = join(directory, record.id + '.json');
  let file;
  try {
    file = await open(temporary, 'wx', 0o600);
    try {
      await file.writeFile(JSON.stringify(record) + '\n', 'utf8');
      await file.sync();
    } finally {
      await file.close();
    }
    await link(temporary, destination);
    await rm(temporary).catch(() => {});
    return destination;
  } catch (error) {
    if (file) await rm(temporary, { force: true }).catch(() => {});
    throw error;
  }
}

export async function listSubmissionFiles(root) {
  let entries;
  try {
    entries = await readdir(inboxDirectory(root), { withFileTypes: true });
  } catch (error) {
    if (error?.code === 'ENOENT') return [];
    throw error;
  }
  return entries.filter(entry => entry.isFile() && entry.name.endsWith('.json') &&
    idPattern.test(entry.name.slice(0, -5))).map(entry => entry.name).sort();
}

export async function readSubmission(root, filename) {
  if (typeof filename !== 'string' || !filename.endsWith('.json') ||
      !idPattern.test(filename.slice(0, -5))) throw new Error('Invalid Carry submission filename');
  const record = JSON.parse(await readFile(join(inboxDirectory(root), filename), 'utf8'));
  return validateSubmission(record, filename.slice(0, -5));
}

