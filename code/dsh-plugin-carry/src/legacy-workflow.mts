import type { WorkflowStep } from './types.mts';
import { readFile, realpath } from 'node:fs/promises';
import { dirname, extname, isAbsolute, relative, resolve, sep } from 'node:path';

// 内置旧流程的提示词保持原文，键继续沿用已保存的提示词标识。
const bundledPrompts: Readonly<Partial<Record<string, string>>> = {
  'prompts/01-understand.md': `结合用户原话、相关前文和当前项目情况，主动查适用的 Brain 记忆。核对旧约定是否仍有效，区分用户要的结果、提出的办法和明确授权。交出背景、目标、约束及关键依据。
`,
  'prompts/02-check-goal.md': `回看用户原话、已确认的约定和实际证据，检查有没有把一句建议当成目标，漏掉前文或沿用了失效条件。能查明的先补查，交出修正后的目标和本次工作边界。
`,
  'prompts/03-method.md': `根据已经核对的目标，主动查适用的专业资料和实际项目情况，确认版本与条件。选定可行方法，写清接下来做什么、预计要交出什么，以及怎么验证做成了。
`,
  'prompts/04-execute.md': `在已获准的范围内做实际工作，记录关键操作并验证结果。证据改变原来的判断时，按证据调整工作。交出可查的产物、验证依据和未完成事项。
`,
  'prompts/05-check-result.md': `用最新目标和真实产物重新检查成果与证据。发现遗漏或依据不足时，实际补查、补做并重新验证受影响的部分。交出可以直接返回用户的结果和关键证据。遇到仍缺的证据，说明已能确认的范围和具体缺口。
`,
};

// 按代码顺序执行。step(产物名, 提示词标识, 本轮要用的材料) 返回该产物的引用。
// request 是用户原话和近期聊天，workspace 是工作目录。最后一步的正文回到原聊天。
export default function workflow({ request, step }: WorkflowTools): void {
  const draft = step('draft_goal', 'prompts/01-understand.md', [request]);
  const goal = step('goal', 'prompts/02-check-goal.md', [request, draft]);
  const method = step('method', 'prompts/03-method.md', [goal]);
  const work = step('work', 'prompts/04-execute.md', [goal, method]);
  step('delivery', 'prompts/05-check-result.md', [goal, work]);
}

// 工作流装配：执行前检查步骤、解析材料引用并读取提示词。
interface WorkflowTools {
  request: 'request';
  workspace: 'workspace';
  step(output: string, prompt: string, input: readonly string[]): string;
}

async function collectSteps(configure: unknown): Promise<unknown[]> {
  if (typeof configure === 'function') {
    const steps: unknown[] = [];
    const tools: WorkflowTools = {
      request: 'request',
      workspace: 'workspace',
      step(output, prompt, input) {
        steps.push({ output, prompt, input });
        return output;
      },
    };
    // 执行旧配置的导出函数，用 step 收集声明的输入和产物。
    await configure(tools);
    return steps;
  }

  // 已有的显式 workflowPath 仍可读取原来的 JavaScript 配置。
  if (configure && typeof configure === 'object' && 'steps' in configure &&
      Object.keys(configure).join() === 'steps' && Array.isArray(configure.steps)) {
    return configure.steps;
  }
  throw new Error('工作流需要导出一个配置函数');
}

function within(root: string, path: string) {
  const rel = relative(root, path);
  return rel && rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel);
}

// 已有显式配置仍可从自己的目录读取提示词文件。
async function readExternalPrompt(root: string, prompt: string) {
  // 先解析符号链接，再检查提示词仍位于旧配置的目录内。
  const path = await realpath(resolve(root, prompt));
  if (!within(root, path)) throw new Error('outside configuration directory');
  // 读取外部旧配置使用的提示词正文。
  return readFile(path, 'utf8');
}

export async function prepareWorkflow(
  bundledPath: string,
  configPath: string | undefined,
  importScript: (path: string) => Promise<{ default?: unknown }>,
): Promise<WorkflowStep[]> {
  // 将两个路径解析成实际文件路径，判断使用内置流程还是用户配置。
  const bundled = await realpath(bundledPath);
  const config = configPath === undefined ? bundled : await realpath(configPath);
  const packaged = config === bundled;
  const root = packaged ? dirname(dirname(bundled)) : dirname(config);
  // 只有外部配置需要动态加载，从模块的默认导出取步骤定义。
  const configure = packaged ? workflow : (await importScript(config)).default;
  const configured = await collectSteps(configure);
  if (!configured.length) throw new Error('工作流至少需要一个步骤');

  const names = new Set(['request', 'workspace']);
  const steps: WorkflowStep[] = [];
  for (const [index, step] of configured.entries()) {
    const label = 'steps[' + index + ']';
    if (!step || typeof step !== 'object' || !('input' in step) || !('output' in step) || !('prompt' in step) ||
        Object.keys(step).sort().join() !== 'input,output,prompt') {
      throw new Error(label + ': expected input, output and prompt');
    }
    if (typeof step.output !== 'string' || !/^[a-z][a-z0-9_]*$/.test(step.output) ||
        names.has(step.output)) {
      throw new Error(label + ': invalid or duplicate output');
    }
    const input: readonly unknown[] | null = Array.isArray(step.input) ? step.input : null;
    if (!input || new Set(input).size !== input.length ||
        !input.every((name): name is string => typeof name === 'string' && names.has(name)) ||
        (index === 0 && !input.includes('request'))) {
      throw new Error(label + ': invalid input or missing first request');
    }
    if (typeof step.prompt !== 'string' || isAbsolute(step.prompt) ||
        extname(step.prompt) !== '.md' || !within(root, resolve(root, step.prompt))) {
      throw new Error(label + ': invalid prompt file');
    }
    let promptText;
    try {
      promptText = packaged ? bundledPrompts[step.prompt] : await readExternalPrompt(root, step.prompt);
      if (!promptText?.trim()) throw new Error('missing or empty prompt');
    } catch (error) {
      throw new Error(label + ': ' + step.prompt + ' (' + (error instanceof Error ? error.message : String(error)) + ')', { cause: error });
    }
    steps.push({ prompt: step.prompt, output: step.output, input: [...input], promptText });
    names.add(step.output);
  }
  return steps;
}
