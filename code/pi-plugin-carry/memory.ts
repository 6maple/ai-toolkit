import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, sep } from 'node:path';
import { formMemory, maintenanceRole, maintainMemory, reviewMemory } from '../dsh-plugin-carry/src/memory-prompts.mts';
import { createMemoryWorker, openMemoryQueue } from '../dsh-plugin-carry/src/memory-queue.mts';
import { snapshotMemory } from '../dsh-plugin-carry/src/memory-rounds.mts';
import { prepareMemoryDirectories, resolveMemoryScope, type MemoryScope } from '../dsh-plugin-carry/src/memory-store.mts';
import type { Source } from './workflow.ts';

export type Material = { source: Source; preceding: string; answers?: {question: string; answer: string}[]; evidence?: {seq:number;text:string}[] };
export type MemoryView = {
  read(path: string): string | undefined;
  write(path: string, text: string): void;
  finish(status: 'completed' | 'incomplete', report: string): void;
};
export type MemoryAgent = {
  sessionId: string;
  send(text: string, images: Source['images'] | undefined, stage: 1 | 2 | 3): Promise<string>;
  dispose(): void;
};

// The known roots are checked before creating missing directories. Writes can
// only address the two scopes exposed to this maintenance run.
async function ensureDirectories(scope: MemoryScope) {
  const dirs = [scope.globalDir, join(scope.globalDir, 'topics')];
  if (scope.project) {
    dirs.push(dirname(scope.project.directory), scope.project.directory, join(scope.project.directory, 'topics'));
  }
  for (const path of dirs) {
    const stat = await lstat(path).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (stat && !stat.isDirectory()) throw new Error(`无效的记忆目录（${path}）`);
  }
  await prepareMemoryDirectories(scope);
}

function logicalTarget(scope: MemoryScope, path: string) {
  const [kind, ...parts] = path.split('/');
  const core = kind === 'global' ? 'USER.md' : 'MEMORY.md';
  const dir = kind === 'global' ? scope.globalDir : kind === 'project' ? scope.project?.directory : undefined;
  const topic = parts.length >= 2 && parts[0] === 'topics' && parts.at(-1)?.endsWith('.md');
  const valid = parts.every(part => part && part !== '.' && part !== '..' && !/[\\:\u0000-\u001f<>"|?*]|[. ]$/u.test(part));
  if (!dir || !valid || !(topic || (parts.length === 1 && parts[0] === core))) {
    throw new Error(`无效的记忆文件（${path}）`);
  }
  return join(dir, ...parts);
}

function logicalPaths(scope: MemoryScope, snapshot: Map<string, string>) {
  const base = scope.project ? `projects/${scope.project.id}/` : undefined;
  return new Map([...snapshot].flatMap(([path, text]) => {
    const portable = path.split(sep).join('/');
    if (portable.startsWith('global/')) return [[portable, text] as const];
    return base && portable.startsWith(base) ? [[`project/${portable.slice(base.length)}`, text] as const] : [];
  }));
}

async function replaceText(path: string, text: string) {
  await mkdir(dirname(path), {recursive: true});
  const temp = `${path}.${randomUUID()}.tmp`;
  await writeFile(temp, text, {encoding: 'utf8', flag: 'wx'});
  try { await rename(temp, path); }
  finally { await rm(temp, {force: true}); }
}

export async function maintain(options: {
  scope: MemoryScope; material: Material;
  open: (systemPrompt: string, view: MemoryView, cwd: string) => Promise<MemoryAgent>;
}) {
  const {scope, material, open} = options;
  await ensureDirectories(scope);
  const before = logicalPaths(scope, await snapshotMemory(scope));
  const staged = new Map<string, string>();
  let phase = 1;
  let submission: {status: 'completed' | 'incomplete'; report: string} | undefined;
  const view: MemoryView = {
    read(path) {
      logicalTarget(scope, path);
      return staged.get(path) ?? before.get(path);
    },
    write(path, text) {
      logicalTarget(scope, path);
      if (phase === 1 || submission) throw new Error('当前阶段无法更新记忆');
      staged.set(path, text);
    },
    finish(status, report) {
      if (phase !== 3 || submission || !report.trim()) throw new Error('当前不能提交本批记忆维护结果');
      submission = {status, report};
    },
  };
  const files = [...before.keys()].map(path => `- ${path}`).join('\n') || '当前没有记忆文件。';
  const directions = '用记忆文件工具读取与修订本批有关的正文。全局入口为 `global/USER.md`，项目入口为 `project/MEMORY.md`，专题位于各自的 `topics/`。\n\n' + files;
  const model = await open(maintenanceRole, view, material.source.cwd);
  try {
    const {source, preceding, answers = []} = material;
    const clarification = answers.map(({question, answer}) => `助手确认：${question}\n用户答复：${answer}`).join('\n\n');
    const evidence = `## 本批实际交流\n\n来源 ${source.owner}/${source.id}\n\n${preceding}\n\n### 用户原话\n\n${source.text}\n\n${clarification}`;
    const formed = await model.send(`${formMemory}\n\n${directions}\n\n${evidence}`, source.images, 1);
    phase = 2;
    const maintained = await model.send(`${maintainMemory}\n\n## 本批待维护认识\n\n${formed}`, undefined, 2);
    phase = 3;
    const proposed = [...staged.keys()].map(path => ({path, original: before.get(path) ?? null}));
    await model.send(`${reviewMemory}\n\n## 上轮报告\n\n${maintained}\n\n## 修改前正文\n\n${JSON.stringify(proposed)}\n\n完成检视和必要修正后，用 carry_memory_finish 提交本批实际结果。`, undefined, 3);
    if (!submission || submission.status !== 'completed') {
      throw new Error(submission?.report ?? '维护检视未提交结果');
    }
    const current = logicalPaths(scope, await snapshotMemory(scope));
    const changed = [...staged].filter(([path, text]) => before.get(path) !== text);
    const written: string[] = [];
    try {
      for (const [path, text] of changed) {
        if (before.get(path) !== current.get(path)) throw new Error(`记忆在维护期间发生变化（${path}）`);
        await replaceText(logicalTarget(scope, path), text);
        written.push(path);
        if (await readFile(logicalTarget(scope, path), 'utf8') !== text) throw new Error(`写入后回读不一致（${path}）`);
      }
    } catch (error) {
      for (const path of written.reverse()) {
        const target = logicalTarget(scope, path);
        const original = before.get(path);
        if (original === undefined) await rm(target, {force: true});
        else await replaceText(target, original);
      }
      throw error;
    }
    return {session: model.sessionId, report: submission.report, changed: changed.map(([path]) => path)};
  } finally { model.dispose(); }
}

export function openMaintenance(root: string, options: {
  open: Parameters<typeof maintain>[0]['open'];
  publish(owner: string, message: string, failed: boolean): void;
}) {
  const queue = openMemoryQueue(root);
  const sources = join(queue.root, 'pi-sources');
  const pathOf = (key: string) => join(sources, `${createHash('sha256').update(key).digest('hex')}.json`);
  const worker = createMemoryWorker(queue, {
    available: owner => queue.pending().some(request => request.owner === owner && request.sourceKey?.startsWith('["pi",')),
    async run(request) {
      if (!request.sourceKey) throw new Error('缺少 Pi 用户消息来源');
      const material = JSON.parse(await readFile(pathOf(request.sourceKey), 'utf8')) as Material;
      if (sourceKey(material.source) !== request.sourceKey || material.source.owner !== request.owner ||
        createHash('sha256').update(material.source.text).digest('hex') !== request.sourceHash) {
        throw new Error('Pi 记忆来源与受理记录不符');
      }
      const scope = await resolveMemoryScope(material.source.cwd, queue.root);
      const result = await maintain({scope, material, open: options.open});
      const summary = result.changed.length ? `已保存长期记忆（${result.changed.join('、')}）` : '已核对长期记忆，无需改动';
      return {session: result.session, report: `${summary}\n\n${result.report}`, remaining: false};
    },
    onResult(request, result) { options.publish(request.owner, result.report, false); },
    onError(error, request) { options.publish(request.owner, `记忆维护未完成（${String(error)}）`, true); },
  });
  return {
    async submit(material: Material) {
      const {source} = material;
      const key = sourceKey(source);
      const existing = queue.explicitRequest(key);
      if (existing) return queue.enqueue(source.owner, {key, text: source.text});
      await replaceText(pathOf(key), JSON.stringify(material));
      return queue.enqueue(source.owner, {key, text: source.text});
    },
    kick: worker.kick,
    stop: worker.stop,
  };
}

function sourceKey(source: Source) { return JSON.stringify(['pi', source.owner, source.id]); }
