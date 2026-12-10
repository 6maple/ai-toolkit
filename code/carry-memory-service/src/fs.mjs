import { randomUUID, createHash } from 'node:crypto';
import { mkdir, open, rename, rm, readFile, lstat } from 'node:fs/promises';
import { dirname, resolve, relative, isAbsolute, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

export const digest = value => createHash('sha256').update(value).digest('hex');
export function inside(root, path) {
  const rel = relative(root, path);
  return rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep));
}

// The root and existing path components must not be symlinks/junctions.
// The owner does not support concurrent external writes to the memory tree.
export async function checkedPath(root, path) {
  root = resolve(root); path = resolve(path);
  if (!inside(root, path)) throw new Error('Path outside maintenance root');
  const components = relative(root, path).split(sep).filter(Boolean);
  let current = root;
  for (const component of ['', ...components]) {
    if (component) current = resolve(current, component);
    try {
      const info = await lstat(current);
      if (info.isSymbolicLink()) throw new Error('Memory path contains a symbolic link: ' + current);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  return path;
}

export async function atomicText(path, text) {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = path + '.' + randomUUID() + '.tmp';
  let file;
  try {
    file = await open(temporary, 'wx', 0o600);
    try { await file.writeFile(text, 'utf8'); await file.sync(); }
    finally { await file.close(); }
    for(let attempt=0;;attempt++){
      try{await rename(temporary,path);break;}
      catch(error){
        if(process.platform!=='win32'||!['EPERM','EACCES','EBUSY'].includes(error.code)||attempt>=5)throw error;
        // A concurrent receipt reader can briefly hold the destination on Windows.
        // Keep the same synced temporary file; never delete the committed destination.
        await delay(20*2**attempt);
      }
    }
  } catch (error) {
    if (file) await rm(temporary, { force: true }).catch(() => {});
    throw error;
  }
}
export const atomicJson = (path, value) => atomicText(path, JSON.stringify(value) + '\n');
export async function optionalText(path) {
  try { return await readFile(path, 'utf8'); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}
export async function optionalJson(path) {
  const text = await optionalText(path);
  return text === null ? null : JSON.parse(text);
}
