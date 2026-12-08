import type { Agent } from '@deepseek-ai/dsh-agent';
import type {} from '@deepseek-ai/dsh-tools';
import type { openRunStore } from './store.mts';
import type { openJournal } from './run-control.mts';
import type { CarryRun, SharedValue } from './types.mts';

export function sharedValues(run: CarryRun) {
  return new Map<string, SharedValue>([
    ['request', run.request],
    ['workspace', { path: run.request.workspace }],
    ...run.outputs,
  ]);
}

export function readSharedContext(run: CarryRun, key: unknown) {
  const entries = sharedValues(run);
  if (key === undefined) return { available: [...entries.keys()] };
  if (typeof key !== 'string' || !entries.has(key)) {
    throw new Error('Carry 共享上下文没有这项内容');
  }
  return entries.get(key);
}

export function registerCarryContext(
  child: Agent, store: ReturnType<typeof openRunStore>, journal?: ReturnType<typeof openJournal>,
) {
  const role = journal?.byChild(child.id)?.member.role;
  // 在该子会话注册 DSH 工具守卫，拦截应由程序发起的派工、授权和直接交付。
  const denyParentMessage = child.ctx.tools.guard(execution => {
    const name = execution.name;
    if (role === 'carry' && name !== 'carry_context') return 'Carry Agent 负责分派与汇报。';
    if (name === 'send_message') return 'Carry 的交付由 /carry 命令返回。';
    if (role && [
      'spawn_agent', 'fork_agent', 'subagent', 'workflow', 'ask_user_question', 'interrupt_agent', 'team_task_create', 'team_task_update',
    ].includes(name)) return '该动作由 Carry 的控制代码发起。';
    return undefined;
  });
  try {
    // 把 carry_context 注册到这个子会话，供它读取本角色可见的共享材料。
    const unregister = child.ctx.tools.register({
      name: 'carry_context',
      description: '读取当前 Carry 委托的共享上下文。省略 key 查看可用名称，指定 key 取得一项原文或阶段结果及来源。',
      parameters: {
        type: 'object', properties: { key: { type: 'string' } }, additionalProperties: false,
      },
      output: {
        schema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
        render(_args, result) {
          if (!result || typeof result !== 'object' || !('text' in result) || typeof result.text !== 'string') {
            throw new Error('Carry 共享上下文结果缺少正文');
          }
          return [{ type: 'text', text: result.text }];
        },
      },
      async execute(args, execution) {
        if (execution.agent !== child) throw new Error('共享上下文只属于当前 Carry 委托');
        const key = args && typeof args === 'object' && 'key' in args ? args.key : undefined;
        // 按当前子会话 ID 查找所属委托及角色，防止串读其他任务的上下文。
        const workflow = journal?.byChild(child.id);
        if (workflow) {
          if (workflow.member.parentId !== child.session.header.parentSession) throw new Error('共享上下文会话归属不匹配');
          const values = workflow.run.shared?.[workflow.member.role] ?? {};
          if (key === undefined) return { text: JSON.stringify({ available: Object.keys(values) }, null, 2) };
          if (typeof key !== 'string' || !Object.hasOwn(values, key)) throw new Error('Carry 共享上下文没有这项内容');
          return { text: JSON.stringify(values[key], null, 2) };
        }
        // 旧单会话委托从旧表读取，仍按父会话关系核对归属。
        const run = store.loadByChild(child.id);
        if (!run || run.parentId !== child.session.header.parentSession) throw new Error('共享上下文会话归属不匹配');
        return { text: JSON.stringify(readSharedContext(run, key), null, 2) };
      },
    });
    // 把 DSH 返回的两个撤销函数组合起来，释放会话时同时撤销工具和守卫。
    return () => { unregister(); denyParentMessage(); };
  } catch (error) {
    denyParentMessage();
    throw error;
  }
}
