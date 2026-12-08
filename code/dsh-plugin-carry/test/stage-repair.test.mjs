import assert from 'node:assert/strict';
import {test} from 'node:test';
import {runWorkflow} from '../src/workflow.mts';
import {registerWorkMethods,userFacingExpression} from '../src/work-methods.mts';
import {memoryContext} from '../src/memory-store.mts';

async function run(missing=[]){
  const records=[];
  const outcomes=['准备结果','关键条件：不规定固定层数、字段或领域流程','修订：补上真实依据','完整委托','初步计划正文_FIXTURE','有效计划正文_FIXTURE','实际成果正文_FIXTURE','最终交付'];
  const result=await runWorkflow('USER_INPUT',async role=>({async send(phase,text,attachments){
    const n=records.length;
    records.push({phase,text,attachments,role});
    return missing.includes(n)?undefined:{text:outcomes[n],source:{childSessionId:role,turn:n+1,assistantEventSeq:100+n}};
  }}),[{type:'file',attachment:{attachmentId:'fixture'}}],'ASSISTANT_INSTRUCTION');
  return {records,result};
}
test('eight phases retain actual cognition, corrections, original user input and handoff anchors',async()=>{
  const {records:r,result}=await run();
  assert.equal(r.length,8);
  assert.doesNotMatch(r[0].text,/USER_INPUT|ASSISTANT_INSTRUCTION/);
  assert.match(r[0].text,/只核对上下文《Carry 长期记忆》已提供的核心文件/);
  assert.match(r[0].text,/文件为空或不存在时直接跳过，不复查存在性、不扫描记忆目录或查找替代文件/);
  assert.match(r[0].text,/工作区规则、项目资料与专业 Skill 均待具体任务明确后再按需处理/);
  assert.doesNotMatch(r[0].text,/通用|主动用工具/);
  for(const row of r.slice(1)){
    assert.ok(row.text.startsWith('<stage_materials>\n'));
    assert.ok(row.text.includes('\n</stage_materials>\n\n## 目标'));
  }
  assert.match(r[1].text,/USER_INPUT/);
  assert.match(r[1].text,/ASSISTANT_INSTRUCTION/);
  assert.match(r[1].text,/主动用工具、记忆与现实资料客观查证/);
  assert.match(r[1].text,/存在实质不同的意图解释时/);
  assert.match(r[1].text,/同源派生材料只计一份依据/);
  assert.match(r[1].text,/输出供内部检视与委托确认使用的认识记录/);
  assert.equal(r[1].attachments.length,1);
  assert.match(r[2].text,/见前文第 2 轮回复（上下文已有全文，直接参照即可）。/);
  assert.match(r[2].text,/直接来源、成立条件与独立反证/);
  assert.ok(!r[2].text.includes('关键条件：不规定固定层数、字段或领域流程'));
  assert.match(r[3].text,/见前文第 2 轮回复（上下文已有全文，直接参照即可）。/);
  assert.match(r[3].text,/见前文第 3 轮回复（上下文已有全文，直接参照即可）。/);
  assert.match(r[3].text,/将原认知、检视修订与最新纠正合并为当前有效认识/);
  assert.match(r[3].text,/认知阶段的核查要求与参考建议不升格为交付要求/);
  assert.ok(!r[3].text.includes('关键条件：'));
  assert.ok(!r[3].text.includes('修订：补上真实依据'));
  assert.match(r[3].text,/USER_INPUT/);
  assert.match(r[4].text,/完整委托/);
  assert.ok(r.slice(0,7).every(row=>!row.text.includes(userFacingExpression)));
  assert.ok(!r[4].text.includes('## 本轮输出边界'));
  assert.ok(!r[4].text.includes('《面向用户的表达》'));
  assert.match(r[4].text,/图示或表格/);
  assert.match(r[4].text,/做好本层整体构图/);
  assert.match(r[4].text,/可执行的验证手段/);
  assert.match(r[4].text,/最简可复用方案/);
  assert.match(r[4].text,/可查事实与普通专业判断自主决定并推进/);
  assert.doesNotMatch(r[4].text,/模型自拟/);
  assert.equal(r[4].attachments.length,1);
  assert.match(r[5].text,/见前文第 5 轮回复（上下文已有全文，直接参照即可）。/);
  assert.match(r[5].text,/每项关键结论或改动是否均对应可执行的验证手段/);
  assert.match(r[5].text,/方案是否保持最简够用/);
  assert.doesNotMatch(r[5].text,/模型自拟|局部代理指标/);
  assert.ok(!r[5].text.includes('初步计划正文_FIXTURE'));
  assert.match(r[6].text,/见前文第 6 轮回复（上下文已有全文，直接参照即可）。/);
  assert.ok(!r[6].text.includes('有效计划正文_FIXTURE'));
  assert.ok(!r[6].text.includes('《面向用户的表达》'));
  assert.ok(userFacingExpression.includes('图与表优先'));
  assert.ok(userFacingExpression.includes('表格保持紧凑易扫读，长段说明与出处放在表外'));
  assert.ok(userFacingExpression.includes('边界清楚克制'));
  assert.ok(userFacingExpression.includes('已完成、计划、推断、建议与未验证项'));
  assert.match(r[6].text,/通过 carry_ask_user 提交或记入结果待最终交付时呈交用户/);
  for(const idx of [2,5])assert.match(r[idx].text,/启用清单后：/);
  for(const idx of [6,7]){
    assert.match(r[idx].text,/## 动态工作清单/);
    assert.match(r[idx].text,/沿用前文《动态工作清单》规则维护/);
    assert.ok(!r[idx].text.includes('启用清单后：'));
  }
  assert.match(r[7].text,/USER_INPUT/);
  assert.match(r[7].text,/认知确认形成的委托（回查原始交接及最新修订）\n\n来源：会话 cognition，轮次 4，事件 103\n\n完整委托/);
  assert.match(r[7].text,/见前文第 7 轮回复（上下文已有全文，直接参照即可）。/);
  assert.ok(!r[7].text.includes('实际成果正文_FIXTURE'));
  assert.ok(r[7].text.includes(userFacingExpression));
  assert.ok(r[7].text.indexOf('</stage_materials>')<r[7].text.indexOf('先取得执行过程中实际维护的最新计划和实际成果'));
  assert.ok(!r[7].text.includes('## 最终输出'));
  assert.match(r[7].text,/本轮直接面向用户交付最终回复正文，用户是实际读者。/);
  assert.match(r[7].text,/本轮只输出面向用户的最终正文，按《面向用户的表达》正常使用利于扫读的结构与格式/);
  assert.equal(result.text,'最终交付');
  assert.equal(result.source.assistantEventSeq,107);
});
test('missing cognition or check output is conveyed as a gap, not fabricated as a valid result',async()=>{
  const {records:r}=await run([1,2]);
  assert.match(r[2].text,/待检视的认知成果\n\n未取得本阶段最终正文/);
  assert.match(r[3].text,/原认知成果\n\n未取得本阶段最终正文/);
  assert.match(r[3].text,/认知检视及实际修订\n\n未取得本阶段最终正文/);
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
