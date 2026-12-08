import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeCommandIngress } from '../src/command.mts';
import { foldCarryView } from '../src/carry-view.mts';

test('附件未完成持久化时，命令不受理后台任务', async () => {
  let submitted = false;
  const ingress = makeCommandIngress(() => { submitted = true; return {kind: 'success'}; }, async () => { throw new Error('保存失败'); });
  const session = {id:'s', header:{}, snapshotEvents:() => [], eventAt:() => undefined};
  ingress.observe(session, {type:'command/run', seq:1, data:{name:'carry', commandId:'c', source:{kind:'user'}}});
  const result = await ingress.handle({agent:{session}, commandId:'c', rawInput:'', attachments:[{type:'file', attachment:{name:'x'}}], signal:new AbortController().signal});
  assert.equal(result.kind, 'error');
  assert.match(result.text, /保存失败/);
  assert.equal(submitted, false);
});

test('原会话投影保留原始附件块及顺序', () => {
  const blocks = [{type:'file', attachment:{name:'a.txt'}}, {type:'image', attachment:{attachmentId:'image-1'}}];
  const events = [{type:'command/run',time:1,data:{name:'carry',commandId:'c',args:''}},
    {type:'plugin:carry/view',ignorable:true,time:2,data:{kind:'input',commandId:'c',title:'Carry 委托',content:blocks}}];
  const state = events.reduce((state, event) => foldCarryView(state,event,new Map()), {entries:{},settlements:{}});
  assert.deepEqual(state.entries.c.content, blocks);
});
