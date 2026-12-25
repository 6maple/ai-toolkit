import type { Agent } from '@deepseek-ai/dsh-agent';
import type { Context } from '@deepseek-ai/cordis';
import type { CarryCommand } from './types.mts';
import type { Entry } from './carry-view.mts';

export function registerCarryTasks(ctx: Context, command: CarryCommand|undefined, readEntries: () => Record<string, Entry>, allow?: (caller: Agent | undefined) => boolean) {
  return ctx.tools.register({
    name: 'carry_tasks',
    description: '查看当前助手会话中的 Carry 委托及任务状态。详情传 commandId，继续翻页时将上一页的 nextBefore 传入 before。',
    parameters: {
      type: 'object',
      properties: { before: { type: 'string' }, commandId: { type: 'string' } },
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
      render(_args, result) {
        if (result && typeof result === 'object' && 'text' in result && typeof result.text === 'string') {
          return [{ type: 'text', text: result.text }];
        }
        throw new Error('Carry 任务列表缺少正文');
      },
    },
    async execute(args, execution) {
      execution.signal.throwIfAborted();
      if (allow && !allow(execution.agent)) throw new Error('当前调用不能查看委托任务');
      const roster = readEntries();
      const commandId = args && typeof args === 'object' && 'commandId' in args && typeof args.commandId === 'string'
        ? args.commandId : undefined;
      if (commandId) {
        if (!Object.hasOwn(roster, commandId)) throw new Error('当前助手会话未找到这个委托');
        return { text: JSON.stringify(roster[commandId]) };
      }
      // 创建顺序不会因运行中的任务更新而变化，游标指向上一页最后一项。
      const entries = Object.values(roster).reverse();
      const before = args && typeof args === 'object' && 'before' in args && typeof args.before === 'string'
        ? args.before : undefined;
      const index = before === undefined ? -1 : entries.findIndex(item => item.commandId === before);
      if (before !== undefined && index < 0) throw new Error('未找到任务分页位置');
      const page = entries.slice(index + 1, index + 21);
      const nextBefore = index + 1 + page.length < entries.length ? page.at(-1)?.commandId : undefined;
      const tasks = page.map(({ commandId, title, rawInput, phase, status, tasks, updatedAt, questions }) => ({
        commandId, title, rawInput: rawInput.slice(0, 500), phase, status, tasks, updatedAt,
        pendingQuestions:status==='running'||status==='interrupted'||status==='stopped'||status==='waiting'||status==='failed'?(questions?.filter(q=>q.answerRecordSeq===undefined).map(q=>({id:q.id,preview:q.question.slice(0,180)}))??[]):[], isCurrent: commandId === command?.commandId,
      }));
      return { text: JSON.stringify({ tasks, nextBefore }) };
    },
  });
}
