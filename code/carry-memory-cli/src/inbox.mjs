import { mkdir, open, readFile, readdir, link, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';

export const idPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[45][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const workspaceIdPattern = /^[0-9a-f]{64}$/;

export function validateSubmission(record, expectedId = record?.id) {
  if(record?.kind==='scan'){
    if(typeof record.id!=='string'||!idPattern.test(record.id)||record.id[14]!=='4'||record.id!==expectedId||typeof record.timestamp!=='string'||!Number.isFinite(Date.parse(record.timestamp)))throw Error('Invalid Carry scan request');
    return record;
  }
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
  if(record.native!==undefined){
    const n=record.native;
    let source;try{source=JSON.parse(n?.sourceKey)}catch{}
    if(!['dsh','pi'].includes(record.host)||record.workspace===null||
      !Array.isArray(source)||source.length!==(record.kind==='note'?4:3)||source[0]!==record.host||
      typeof source[1]!=='string'||!source[1]||
      (record.host==='dsh'?(!Number.isSafeInteger(source[2])||source[2]<0):typeof source[2]!=='string'||!source[2])||
      (record.kind==='note'&&source[3]!==createHash('sha256').update(record.text).digest('hex'))||
      JSON.stringify(source)!==n.sourceKey||typeof n.material!=='string'||!n.material.trim()||
      typeof n.originalText!=='string'||!n.originalText.trim()||
      (record.kind==='explicit'&&n.originalText!==record.text)||
      !Array.isArray(n.images)||n.images.some(i=>i?.type!=='image'||!['image/png','image/jpeg','image/webp','image/gif'].includes(i.mimeType)||
        typeof i.data!=='string'||!i.data||Buffer.from(i.data,'base64').toString('base64')!==i.data)||
      !Array.isArray(n.evidence)||new Set(n.evidence.map(e=>e?.seq)).size!==n.evidence.length||
      n.evidence.some(e=>!Number.isSafeInteger(e?.seq)||e.seq<0||typeof e.text!=='string'||!e.text))
      throw Error('Invalid native memory source');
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
  const temporary = join(directory, record.id + '.' + randomUUID() + '.tmp');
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


export async function submitScan(root){
  const record={id:randomUUID(),kind:'scan',timestamp:new Date().toISOString()};
  await publishSubmission(root,record);return record.id;
}
