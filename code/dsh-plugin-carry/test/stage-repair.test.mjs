import assert from 'node:assert/strict';
import {test} from 'node:test';
import {DOUBTS_ANCHOR,MAX_REVISION_ROUNDS,UNDELIVERED_VISIBILITY_MARKER,runWorkflow} from '../src/workflow.mts';
import {registerWorkMethods} from '../src/work-methods.mts';
import {memoryContext} from '../src/memory-store.mts';

async function run({missing=[],firstReview='VERDICT: PASS',finalReviews=['VERDICT: PASS'],reused=false}={}){
  const records=[];
  const opened=[];
  let finalReviewIndex=0;
  let revisionIndex=0;
  const result=await runWorkflow('USER_INPUT',async role=>{
    opened.push(role);
    return {
      reused: role === 'worker' && reused,
      async send(phase,text,attachments){
        const n=records.length;
        records.push({phase,text,attachments,role});
        if(missing.includes(n))return undefined;
        let reply='二轮核准正文_FIXTURE';
        if(phase==='讨论与查证')reply='首轮草稿正文_FIXTURE';
        else if(phase==='首轮独立检视')reply=firstReview;
        else if(phase==='二轮核准')reply='二轮核准正文_FIXTURE';
        else if(phase==='交付检视')reply=finalReviews[Math.min(finalReviewIndex++,finalReviews.length-1)];
        else if(phase==='修订交付')reply=`修订后最终交付_${++revisionIndex}`;
        return {text:reply,source:{childSessionId:role,turn:n+1,assistantEventSeq:100+n}};
      },
    };
  },[{type:'file',attachment:{attachmentId:'fixture'}}],'ASSISTANT_INSTRUCTION');
  return {opened,records,result};
}

test('dual-session workflow runs 2+2 fixed backbone with natural SKILL.md prompts (no XML wrappers)',async()=>{
  const {opened,records:r,result}=await run();
  assert.deepEqual(opened,['worker','reviewer']);
  assert.equal(r.length,4);
  assert.deepEqual(r.map(row=>row.role),['worker','reviewer','worker','reviewer']);
  assert.deepEqual(r.map(row=>row.phase),['讨论与查证','首轮独立检视','二轮核准','交付检视']);
  for(const row of r){
    assert.doesNotMatch(row.text,/动态工作清单|认知确认形成的委托|计划自检|先往深处想想|<user_input>|<worker_draft>|<review_doubts>|<assistant_note>/);
  }
  assert.ok(r[0].text.startsWith('USER_INPUT\n\nASSISTANT_INSTRUCTION\n\n我们先讨论。'));
  assert.equal(r[0].attachments.length,1);
  assert.match(r[1].text,/用户原话：\nUSER_INPUT/);
  assert.match(r[1].text,/以下是子代理交回的草稿：\n\n首轮草稿正文_FIXTURE/);
  assert.equal(r[1].attachments.length,1);
  // CC-10 & CC-11: deterministic round-2 even on PASS, with undelivered visibility marker and no doubts when PASS
  assert.ok(r[2].text.startsWith(UNDELIVERED_VISIBILITY_MARKER));
  assert.ok(!r[2].text.includes('见前文第'));
  assert.ok(!r[2].text.includes(DOUBTS_ANCHOR));
  assert.match(r[2].text,/我实际要解决什么、实际成因和关键取舍在哪里？只保留有依据的判断，去掉没证据的延伸或脑补。/);
  assert.match(r[3].text,/以下是子代理交回的最新草稿：\n\n二轮核准正文_FIXTURE/);
  assert.equal(result.text,'二轮核准正文_FIXTURE');
  assert.equal(result.source.assistantEventSeq,102);
});

test('reused worker uses concise follow-up prompt matching SKILL.md without repeating first-delegation template',async()=>{
  const {records:r}=await run({reused:true});
  assert.equal(r[0].text,'USER_INPUT\n\nASSISTANT_INSTRUCTION');
  assert.doesNotMatch(r[0].text,/我们先讨论/);
});

test('reviewer REVISE injects natural doubts anchor and loops back to 交付检视 until PASS',async()=>{
  const {records:r,result}=await run({
    firstReview:'VERDICT: REVISE\n缺少一手源码依据',
    finalReviews:['VERDICT: REVISE\n仍有未证实前提','VERDICT: PASS'],
  });
  assert.equal(r.length,6);
  assert.deepEqual(r.map(row=>row.role),['worker','reviewer','worker','reviewer','worker','reviewer']);
  assert.deepEqual(r.map(row=>row.phase),['讨论与查证','首轮独立检视','二轮核准','交付检视','修订交付','交付检视']);
  assert.ok(r[2].text.includes(DOUBTS_ANCHOR+'\n\n缺少一手源码依据'));
  assert.ok(r[4].text.startsWith(UNDELIVERED_VISIBILITY_MARKER));
  assert.ok(!r[4].text.includes('USER_INPUT'));
  assert.ok(r[4].text.includes(DOUBTS_ANCHOR+'\n\n仍有未证实前提'));
  assert.match(r[5].text,/以下是子代理交回的最新草稿：\n\n修订后最终交付_1/);
  assert.equal(result.text,'修订后最终交付_1');
});

test('revision loop stops cleanly at MAX_REVISION_ROUNDS circuit breaker',async()=>{
  const {records:r,result}=await run({
    finalReviews:['VERDICT: REVISE\n持续存在疑点'],
  });
  assert.equal(r.length,4+MAX_REVISION_ROUNDS*2);
  assert.equal(r.at(-1).phase,'交付检视');
  assert.equal(result.text,`修订后最终交付_${MAX_REVISION_ROUNDS}`);
});

test('missing earlier worker output is conveyed as a gap, not fabricated as a valid result',async()=>{
  const {records:r}=await run({missing:[0]});
  assert.match(r[2].text,/首轮草稿\n\n未取得本阶段最终正文/);
});

test('empty memory keeps actual absence and provides product memory-use guidance',()=>{
  const result=memoryContext({root:'x',globalDir:'x/global'},[{path:'x/global/USER.md',status:'absent'}]);
  assert.match(result,/文件尚不存在/);
  assert.match(result,/入口为空或不存在表示当前没有该入口的读取路线/);
  assert.match(result,/根据当前具体任务查找相关材料/);
});

test('work methods use native skill registrations or a limited file index fallback, never full bodies in context',()=>{
  const definitions=[],contexts=[];
  const agent={id:'fixture'};
  const prompt={getContextOrder(){return 0;},context(s){contexts.push(s);}};
  const registry={register(def){definitions.push(def);return()=>{};}};
  const ctx={get(name){return name==='skills'?registry:undefined;},tools:{get(name,scope){assert.equal(name,'skill');assert.equal(scope,agent);return {};}},systemPrompt:prompt};
  registerWorkMethods(ctx,agent);
  assert.deepEqual(definitions.map(s=>s.name),['carry-report','carry-software','carry-agent-design','carry-instructions']);
  assert.ok(definitions.every(s=>s.content.length>1000&&s.path.endsWith('SKILL.md')));
  assert.deepEqual(contexts,[]);
  registerWorkMethods({...ctx,get(){return undefined;}},agent);
  assert.equal(contexts.length,1);
  assert.match(contexts[0].text,/carry-report/);
  assert.match(contexts[0].text,/SKILL.md/);
  assert.ok(!contexts[0].text.includes(definitions[0].content));
  assert.ok(contexts[0].text.length<2500);
});
