import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,rm} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createDshSelector} from '../src/acp.mjs';

const command=process.env.CARRY_TEST_DSH_COMMAND;
const selection={selected_conversations:[{conversation_id:'fixture-id',reason:'explicit correction'}],skipped_conversations:[]};
const candidates=[{id:'fixture-id',host:'claude-code',source:'fixture',complete:true,
  records:[{origin:'user-candidate',record:{text:'important earlier correction'}},{origin:'compaction',record:{text:'summary'}}]}];

async function runScreening(mode,t){
  const root=await mkdtemp(join(tmpdir(),'carry-native-screen-fixture-'));
  t.after(()=>rm(root,{recursive:true,force:true,maxRetries:4,retryDelay:100}));
  const fixture=join(root,'fixture.mjs'),trace=join(root,'trace.jsonl');
  const llm=new URL('../../dsh-plugin-carry/node_modules/@deepseek-ai/dsh-llm/lib/index.js',import.meta.url).href;
  const source=`import {LlmAdapter} from ${JSON.stringify(llm)};
import {appendFileSync} from 'node:fs';import {join,dirname} from 'node:path';
const trace=${JSON.stringify(trace)};const mode=${JSON.stringify(mode)};const SELECTION=${JSON.stringify(JSON.stringify(selection))};let n=0;
class Fixture extends LlmAdapter {
async listModels(provider){return [{provider,id:'fixed',name:'Local fixed fixture'}]}
async *stream(o){
 const review=o.purpose==='auto-review';
 let blocks=[],finish='stop';
 if(review)blocks=[{type:'text',text:'{"risk":"low","decision":"allow"}'}];
 else{
  n++;
  const tools=o.tools?.map(t=>t.name)??[];
  const allowed=['read','glob','carry_memory_screen'];
  if(tools.some(x=>!allowed.includes(x))||!tools.includes('read')||!tools.includes('glob'))throw Error('Unexpected screening tools: '+tools.join(','));
  const msg=JSON.stringify(o.messages);
  if(n===1||n===2){
   if(n===2&&!msg.includes('fixture-id'))throw Error('manifest missing');
   const path=join(dirname(process.env.DSH_HOME),'work',n===1?'candidates.json':'conversation-1.txt');
   blocks=[{type:'tool-call',id:'fixture-read-'+n,name:'read',arguments:JSON.stringify({file_path:path})}];finish='tool-calls';
  }else if(mode==='normal'&&n===3){
   if(!tools.includes('carry_memory_screen'))throw Error('screening tool missing');
   if(!msg.includes('important earlier correction'))throw Error('original exchange missing');
   blocks=[{type:'text',text:'I will submit the screening result after reading.'},
    {type:'tool-call',id:'fixture-screen',name:'carry_memory_screen',arguments:SELECTION}];finish='tool-calls';
  }else if(mode==='missing-once'&&n===3){
   blocks=[{type:'text',text:SELECTION}];
  }else if(mode==='missing-once'&&n===4){
   if(!msg.includes('without a successful carry_memory_screen submission'))throw Error('continuation prompt missing');
   blocks=[{type:'tool-call',id:'fixture-screen',name:'carry_memory_screen',arguments:SELECTION}];finish='tool-calls';
  }else if(mode==='missing-twice'&&(n===3||n===4)){
   blocks=[{type:'text',text:SELECTION}];
  }else throw Error('unexpected screening step '+n+' mode '+mode);
 }
 appendFileSync(trace,JSON.stringify({review,n,types:blocks.map(b=>b.type)})+'\\n');
 for(const [index,block] of blocks.entries()){
  yield {type:'block-start',index,blockType:block.type};
  if(block.type==='text')yield {type:'text-delta',index,text:block.text};
  else yield {type:'tool-call-delta',index,id:block.id,name:block.name,argumentsDelta:block.arguments};
  yield {type:'block-end',index,block};
 }
 yield {type:'usage',usage:{inputTokens:1,outputTokens:1}};yield {type:'finish',reason:{kind:finish}};
}}
export const inject=['llm'];export function apply(ctx){ctx.llm.registerAdapter(['carry-fixture'],new Fixture());}
`;
  await writeFile(fixture,source);
  const logs=[];
  const select=createDshSelector({command,provider:'carry-fixture',model:'fixed',permission:'auto',timeoutMs:15000,patches:[],env:process.env},
    {fixturePatch:[{insert:[{id:'carry-test-fixture',name:fixture}]}],log:s=>logs.push(s)});
  let result,error;
  try{result=await select(candidates);}catch(caught){error=caught;}
  const rows=existsSync(trace)?(await readFile(trace,'utf8')).trim().split('\n').filter(Boolean).map(JSON.parse):[];
  return {result,error,rows,logs};
}
function eventsOf(logs){
  return logs.filter(s=>s.startsWith('DSH diagnostic ')).map(s=>JSON.parse(s.slice('DSH diagnostic '.length)));
}
test('native DSH ACP screening submits through the screening tool and ignores assistant prose',{skip:!command,timeout:90000},async t=>{
  const {result,error,rows,logs}=await runScreening('normal',t);
  assert.equal(error,undefined);
  assert.deepEqual(result,selection);
  assert.equal(rows.filter(r=>!r.review).length,3);
  assert.ok(rows.some(r=>!r.review&&r.types[0]==='text'&&r.types.includes('tool-call')));
  const events=eventsOf(logs);
  assert.deepEqual(events.filter(e=>e.event==='tool-result').map(e=>[e.name,e.isError]),
    [['read',false],['read',false],['carry_memory_screen',false]]);
  assert.equal(events.filter(e=>e.event==='turn-end'&&e.reason==='completed').length,1);
});
test('native DSH ACP screening gets one continuation when no submission is available',{skip:!command,timeout:90000},async t=>{
  const {result,error,rows,logs}=await runScreening('missing-once',t);
  assert.equal(error,undefined);
  assert.deepEqual(result,selection);
  assert.equal(rows.filter(r=>!r.review).length,4);
  const events=eventsOf(logs);
  assert.equal(events.filter(e=>e.event==='turn-end'&&e.reason==='completed').length,2);
  assert.equal(events.filter(e=>e.event==='tool-result'&&e.name==='carry_memory_screen').length,1);
});
test('native DSH ACP screening fails when the continuation still has no submission',{skip:!command,timeout:90000},async t=>{
  const {result,error,rows}=await runScreening('missing-twice',t);
  assert.equal(result,undefined);
  assert.match(String(error?.message),/No screening submission after one continuation/);
  assert.equal(rows.filter(r=>!r.review).length,4);
});
