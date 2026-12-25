import { readFileSync } from 'node:fs';
import type { Context } from '@deepseek-ai/cordis';
import { createHash } from 'node:crypto';
import { mkdir, readFile, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import type { Agent } from '@deepseek-ai/dsh-agent';

export interface MemoryScope {
  root: string;
  globalDir: string;
  project?: { id: string; workspace: string; directory: string };
  workspaceError?: string;
}

export async function resolveMemoryScope(workspace: string | null | undefined, configuredRoot?: string): Promise<MemoryScope> {
  const root = resolve(configuredRoot ?? join(homedir(), '.carry-brain'));
  const scope: MemoryScope = { root, globalDir: join(root, 'global') };
  if (!workspace) return scope;
  try {
    if (!isAbsolute(workspace)) throw new Error('工作区不是绝对路径');
    const canonical = await realpath(workspace);
    if (!(await stat(canonical)).isDirectory()) throw new Error('工作区不是目录');
    // Stable for the same canonical workspace. Explicit alias/move support, if needed,
    // belongs in an independent mapping; never infer equivalence from a basename.
    const id = createHash('sha256').update(canonical).digest('hex');
    scope.project = { id, workspace: canonical, directory: join(root, 'projects', id) };
  } catch (error) {
    scope.workspaceError = error instanceof Error ? error.message : String(error);
  }
  return scope;
}

// Called by the serial maintenance worker, not by ordinary readers.
export async function prepareMemoryDirectories(scope: MemoryScope) {
  if (scope.workspaceError) throw new Error('无法确定项目记忆归属：' + scope.workspaceError);
  await mkdir(join(scope.globalDir, 'topics'), { recursive: true });
  if (scope.project) await mkdir(join(scope.project.directory, 'topics'), { recursive: true });
}

export type CoreRead = { path: string; status: 'present'; text: string }
  | { path: string; status: 'absent' }
  | { path: string; status: 'unavailable'; reason: string };

export async function readCore(path: string, signal?: AbortSignal): Promise<CoreRead> {
  signal?.throwIfAborted();
  try {
    const text = await readFile(path, { encoding: 'utf8', signal });
    return { path, status: 'present', text };
  } catch (error) {
    signal?.throwIfAborted();
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { path, status: 'absent' };
    return { path, status: 'unavailable', reason: error instanceof Error ? error.message : String(error) };
  }
}

export async function readMemoryCores(scope: MemoryScope, signal?: AbortSignal): Promise<CoreRead[]> {
  const paths = [join(scope.globalDir, 'USER.md')];
  if (scope.project) paths.push(join(scope.project.directory, 'MEMORY.md'));
  return Promise.all(paths.map(path => readCore(path, signal)));
}

type MemoryMode = boolean | 'investigation' | 'reviewer';

export function memoryContext(scope: MemoryScope, cores: readonly CoreRead[], maintenance: MemoryMode = false): string {
  const lines = [
    '## Carry 长期记忆',
    '全局目录：' + scope.globalDir,
    scope.project ? '当前工作区：' + scope.project.workspace + '\n项目记忆目录：' + scope.project.directory
      : scope.workspaceError ? '项目记忆归属未确定：' + scope.workspaceError : '本次没有绑定项目记忆。',
    maintenance === 'reviewer'
      ? '- 仅对照以下已提供的核心记忆正文审阅，不调用文件工具、不修改记忆文件。\n- 按来源、时间与适用条件区分用户决定、事实、经验和推断。'
      : '- 按各级入口读取条件用原生文件工具读取：必读项直接执行；其余仅明确无关时跳过，拿不准先读；已有可用正文直接使用。\n- 入口为空或不存在表示当前没有该入口的读取路线，依据实际任务继续可独立完成的工作；专题按索引逐层取得，缺入口时根据当前具体任务查找相关材料。\n- ' +
        (maintenance === 'investigation' ? '按来源、时间与适用条件区分用户决定、事实、经验和推断。发现新依据改变旧认识时，指出受影响的内容和依据。项目归属未明或必需正文无法读取时，说明影响和未核实的范围。'
          : '按来源、时间与适用条件区分用户决定、事实、经验和推断；新依据改变旧认识时修订受影响部分。'),
  ];
  if (maintenance !== 'investigation' && maintenance !== 'reviewer') lines.push(
    maintenance ? '本批记忆维护在以上实际目录进行。项目归属未确定或必需正文无法读取时，说明影响，保留未完成的材料范围。'
      : '用户明确要求保存、修订或遗忘长期记忆时，调用 carry_remember 提交实际来源；工作中确认值得长期保存的认识时，主动提交 note，写清依据及适用条件。独立维护服务根据实际交流和工作积累长期认识。本次工作立即使用用户最新有效要求；当前工作不直接修改长期记忆文件。',
  );
  for (const core of cores) {
    lines.push('### 核心文件：' + core.path);
    if (core.status === 'present') lines.push(core.text || '文件存在，正文为空。');
    else if (core.status === 'absent') lines.push('文件尚不存在，当前没有此入口正文。');
    else lines.push('未能读取此入口：' + core.reason);
  }
  return lines.join('\n\n');
}

export async function loadCarryMemory(agent: Agent, scope: MemoryScope, signal: AbortSignal, maintenance: MemoryMode = false, registrationCtx:Context=agent.ctx) {
  const cores = await readMemoryCores(scope, signal);
  registrationCtx.systemPrompt.context({
    name: 'carry-memory', order: agent.ctx.systemPrompt.getContextOrder('SUBAGENT_DELEGATION') + 2,
    required: true, interpolate: false, text: memoryContext(scope, cores, maintenance),
  });
  return cores;
}

/** The original assistant must see current core text before its routing choice.
 * Context providers are synchronous in rc5; read only the two small core files
 * at assembly, no topic traversal or model call. */
export async function registerAssistantMemory(agent:Agent,root:string|undefined,signal:AbortSignal){
  const scope=await resolveMemoryScope(agent.session.header.cwd,root);
  signal.throwIfAborted();
  const paths=[join(scope.globalDir,'USER.md'),...(scope.project?[join(scope.project.directory,'MEMORY.md')]:[])];
  return agent.ctx.systemPrompt.context({
    name:'carry-assistant-memory',order:agent.ctx.systemPrompt.getContextOrder('SUBAGENT_DELEGATION')+2,required:true,interpolate:false,
    text:()=>memoryContext(scope,paths.map((path):CoreRead=>{
      try{return {path,status:'present',text:readFileSync(path,'utf8')};}
      catch(error){return (error as NodeJS.ErrnoException).code==='ENOENT'?{path,status:'absent'}:{path,status:'unavailable',reason:String(error)};}
    })),
  });
}
