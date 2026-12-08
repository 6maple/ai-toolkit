import assert from 'node:assert/strict';
import { test } from 'node:test';
import { foldCarryView, registerCarryView } from '../src/carry-view.mts';

const owner = 'assistant';
const start = (commandId, args, time = 100) => ({ type: 'command/run', time, data: { commandId, name: 'carry', args } });
const done = (commandId, text, time = 200, kind = 'success') => ({ type: 'command/done', time, data: { commandId, kind, text } });
const settle = (jobId, status, time = 300) => ({
  type: 'job/settled', time, data: { kind: 'carry', owner, jobId, status, finishedAt: time, detail: '后台收尾' },
});
const view = (commandId, time, data) => ({
  type: 'plugin:carry/view', ignorable: true, time, data: { commandId, title: '同一委托', ...data },
});
const replay = (events, archive = new Map()) => events.reduce(
  (state, event) => foldCarryView(state, event, archive), { entries: {}, settlements: {} },
);

test('旧回执按后台任务 ID 复原，留存原话、实际任务地址和成果', () => {
  const text = '重复标题 ' + '背景'.repeat(80) + '\n完整搜索词';
  const session = { role: 'execution', id: 'actual-task', parentId: 'carry-worker' };
  const events = [
    start('one', text), done('one', 'Carry 已受理。可在原聊天输入框上方查看进度和结果 carry-first'),
    start('two', text), done('two', 'Carry 已受理。可在原聊天输入框上方查看进度和结果 carry-second'),
    settle('carry-second', 'killed'), settle('carry-first', 'completed', 400),
  ];
  const state = replay(events, new Map([[JSON.stringify([owner, 'one']), { sessions: [session], text: '先前的最终成果' }]]));
  assert.equal(state.entries.one.rawInput, text);
  assert.equal(state.entries.one.status, 'completed');
  assert.equal(state.entries.one.hasView, false);
  assert.equal(state.entries.one.updatedAt, 400);
  assert.equal(state.entries.one.text, '先前的最终成果');
  assert.deepEqual(state.entries.one.tasks.map(task => [task.id, task.parentId]), [['actual-task', 'carry-worker']]);
  assert.equal(state.entries.two.status, 'killed');
  assert.deepEqual(state.entries.two.tasks, []);
});

test('正常终态优先于后台摘要，回执和终态乱序也能恢复', () => {
  const task = { id: 'native-task', parentId: 'carry-worker', role: 'cognition', title: '理解和查证委托', phase: '核对依据' };
  const before = replay([
    start('normal', '同一委托'),
    view('normal', 150, { kind: 'task', task }),
    done('normal', 'Carry 已受理。可在助手和工作台查看进度 carry-normal'),
    view('normal', 250, { kind: 'settled', status: 'completed', text: '完整交付' }),
  ]);
  const after = foldCarryView(before, settle('carry-normal', 'completed'), new Map());
  assert.equal(after.entries, before.entries);
  assert.equal(after.entries.normal.text, '完整交付');
  assert.deepEqual(after.entries.normal.tasks, [task]);

  const early = replay([start('early', '快速完成'), settle('carry-early', 'completed'),
    done('early', 'Carry 已受理。可在助手和工作台查看进度 carry-early', 350)]);
  assert.equal(early.entries.early.status, 'completed');
  assert.equal(early.entries.early.updatedAt, 300);
});

test('其他命令不进入 Carry 历史；拒绝受理的委托可以清空显示', () => {
  const ignored = { type: 'command/run', time: 100, data: { commandId: 'other', name: 'other', args: '测试' } };
  const state = replay([
    ignored, done('other', '成功'), start('failed', '空委托'), done('failed', '请输入原话', 200, 'error'),
    start('running', '正在执行'), done('running', 'Carry 已受理。可在助手和工作台查看进度 carry-running'),
  ]);
  assert.deepEqual(Object.keys(state.entries), ['failed', 'running']);
  assert.equal(state.entries.failed.status, 'failed');
  assert.equal(state.entries.running.status, 'running');
});

test('记忆批次剩余材料提示由持久记录重建，处理完后消失', async () => {
  const projections = new Map();
  await registerCarryView({ sessionProjections: { async register(definition) { projections.set(definition.key, definition); } } }, new Map());
  const projection = projections.get('carryMemoryStatus');
  let state = projection.init();
  assert.equal(state, null);
  const record = remaining => ({ type: 'plugin:carry/memory-batch', ignorable: true, time: 1, data: {
    positions: { assistant: { seq: 2, offset: 0 } }, maintenanceSession: 'maintenance',
    remaining, report: '维护完成', finishedAt: 1,
  } });
  state = projection.apply(state, record(true));
  assert.equal(projection.wire.view(state).remaining, true);
  state = projection.apply(state, record(false));
  assert.equal(projection.wire.view(state).remaining, false);
});
