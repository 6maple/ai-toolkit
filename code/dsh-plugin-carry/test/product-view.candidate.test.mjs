import assert from 'node:assert/strict';
import {test} from 'node:test';
import {naturalReply,activeQuestions,canClear,canContinue,canCancel,statusLabel,answerLine} from '../src/client/product-view.mjs';

test('only real persisted natural input creates a natural delivery node; original user and explicit command stay native',()=>{
  const event={type:'plugin:carry/view',seq:12,time:123,data:{kind:'input',commandId:'carry-user-8',request:{seq:8,instruction:'实际工作说明'},rawInput:'原话'}};
  assert.deepEqual(naturalReply.match(event),{id:'carry-user-8',role:'start'});
  assert.equal(naturalReply.match({...event,type:'user/message'}),null);
  assert.equal(naturalReply.match({...event,data:{...event.data,request:{seq:8}}}),null);
  assert.equal(naturalReply.match({...event,data:{...event.data,kind:'settled'}}),null);
  const state=naturalReply.start({}, {event});
  assert.deepEqual(naturalReply.buildViewNode({key:'k',id:'carry-user-8',state}),{key:'k',id:'carry-user-8',kind:'carry-natural-reply',target:'chat',anchorSeq:12,visibility:'visible',location:{kind:'unresolved'},data:state});
});
test('waiting is actionable and cannot be cleared; answered waiting differs from completed and killed',()=>{
  const item={status:'waiting',questions:[{id:'a',question:'需要决定'}, {id:'b',question:'已回答',answerRecordSeq:0}]};
  assert.deepEqual(activeQuestions(item).map(q=>q.id),['a']);
  assert.equal(canContinue(item),false);assert.equal(canCancel(item),true);assert.equal(canClear(item),false);
  assert.equal(statusLabel(item),'等待用户决定');
  const ready={...item,questions:item.questions.map(q=>({...q,answerRecordSeq:19}))};
  assert.equal(canContinue(ready),true);assert.equal(statusLabel(ready),'答复已齐，待继续');assert.equal(canClear(ready),false);
  const cancelled={...item,status:'killed'};
  assert.equal(canCancel(cancelled),false);assert.equal(canContinue(cancelled),false);assert.equal(canClear(cancelled),true);assert.deepEqual(activeQuestions(cancelled),[]);
  assert.equal(canClear({status:'interrupted'}),false);
});
test('answer line preserves the exact supplied text and rejects empty or ambiguous identity',()=>{
  assert.equal(answerLine('q1','  不同意\n理由  '),'/carry-answer q1   不同意\n理由  ');
  assert.throws(()=>answerLine('q1','  '));assert.throws(()=>answerLine('a b','答复'));
});
