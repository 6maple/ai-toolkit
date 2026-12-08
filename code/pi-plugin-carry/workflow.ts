import { readFile } from 'node:fs/promises';
import {
  readMemoryCores, type MemoryScope,
} from '../dsh-plugin-carry/src/memory-store.mts';

const prompts = new URL('./prompts/', import.meta.url);

export async function approvedPrompt(name: string) {
  const prompt = (await readFile(new URL(`${name}.md`, prompts), 'utf8')).replaceAll('\r\n', '\n').trim();
  if (!prompt) throw new Error(`提示词正文为空：${name}`);
  return prompt;
}

export async function memoryPrompt(scope: MemoryScope) {
  const reference = await approvedPrompt('memory');
  const instruction = reference.split('\n### 全局记忆')[0];
  const cores = await readMemoryCores(scope);
  const sections = cores.map((core, i) => {
    const title = i === 0 ? '全局记忆' : '项目记忆';
    const body = core.status === 'present' ? core.text || '文件为空。'
      : core.status === 'absent' ? '文件尚不存在。' : `无法读取（${core.reason}）。`;
    return `### ${title}：${core.path}\n\n${body}`;
  });
  if (scope.workspaceError) sections.push(`### 项目记忆\n\n无法绑定（${scope.workspaceError}）。`);
  return [instruction, ...sections].join('\n\n');
}

export type Image = { type: 'image'; data: string; mimeType: string };
export type Source = { owner: string; id: string; cwd: string; text: string; images?: Image[] };
export type CognitionStep = 'c1' | 'c2' | 'c3' | 'c4';

export async function runCognition(options: {
  source: Source;
  send: (step: CognitionStep, prompt: string, images?: Image[]) => Promise<string>;
}) {
  const {source, send} = options;
  const [prepare, understand, review, handoff] = await Promise.all(
    ['c1', 'c2', 'c3', 'c4'].map(approvedPrompt),
  );
  await send('c1', prepare);
  const task = `## 本轮用户原话\n\n${source.text}`;
  await send('c2', `${understand}\n\n${task}`, source.images);
  await send('c3', review);
  return send('c4', `${handoff}\n\n${task}`);
}
