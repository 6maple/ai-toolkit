import assert from 'node:assert/strict';
import { test } from 'node:test';
import { registerCarryTasks } from '../src/carry-tasks.mts';
import { readCarryEntries } from '../src/carry-view.mts';

test('任务更新和新增不会导致翻页遗漏；旧任务恢复归档', async () => {
  const events = Array.from({length: 21}, (_, i) => ({ type: 'command/run', time: i + 1, data: {commandId: 'id-' + i, name: 'carry', args: '委托' + i} }));
  events.push({ type:'command/done', time: 50, data: { commandId:'id-0', kind:'success', text:'Carry 已受理。可在助手和工作台查看进度 carry-old' } });
  events.push({ type:'job/settled', time: 51, data: {kind:'carry', owner:'parent', jobId:'carry-old', status:'completed', finishedAt:51} });
  let tool;
  const ctx = {tools: { register(value) { tool = value; } }};
  const command = {parent: {session: {snapshotEvents: () => events}}};
  const archive = new Map([[JSON.stringify(['parent', 'id-0']), {sessions:[], text:'旧成果'}]]);
  registerCarryTasks(ctx, command, () => readCarryEntries(events, archive));
  const call = async args => JSON.parse((await tool.execute(args, {signal:new AbortController().signal})).text);
  const first = await call({});
  assert.equal(first.tasks.length, 20);
  events.push({type:'plugin:carry/view', ignorable:true, time:100, data:{commandId:'id-0', title:'旧委托', kind:'phase', phase:'更新'}});
  events.push({type:'command/run', time:101, data:{commandId:'new', name:'carry', args:'新增'}});
  const second = await call({before:first.nextBefore});
  assert.deepEqual(second.tasks.map(item => item.commandId), ['id-0']);
  assert.equal((await call({ commandId: 'id-0' })).text, '旧成果');
  assert.equal(second.nextBefore, undefined);
});
