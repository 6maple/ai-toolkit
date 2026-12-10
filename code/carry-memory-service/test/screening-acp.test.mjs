import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createDshSelector} from '../src/acp.mjs';
const command=process.env.CARRY_TEST_DSH_COMMAND;
test('native DSH ACP screening reads original material with read-only tools', {skip:!command,timeout:60000}, async t=>{
 const root=await mkdtemp(join(tmpdir(),'carry-native-screen-fixture-'));
 t.after(()=>rm(root,{recursive:true,force:true,maxRetries:4,retryDelay:100}));
 const fixture=join(root,'fixture.mjs'), trace=join(root,'trace.jsonl');
 const llm=new URL('../../dsh-plugin-carry/node_modules/@deepseek-ai/dsh-llm/lib/index.js',import.meta.url).href;
 await writeFile(fixture,`import {LlmAdapter} from ${JSON.stringify(llm)};
import {appendFileSync} from 'node:fs';import {join,dirname} from 'node:path';
const trace=${JSON.stringify(trace)};let n=0;
class Fixture extends LlmAdapter {
async listModels(provider){return [{provider,id:'fixed',name:'Local fixed fixture'}]}
async *stream(o){
let block;const review=o.purpose==='auto-review';
if(review)block={type:'text',text:'{"risk":"low","decision":"allow"}'};
else{
 n++;const tools=o.tools?.map(t=>t.name)??[];
 if(!tools.includes('read')||!tools.includes('glob')||tools.some(x=>!['read','glob'].includes(x)))throw Error('Unexpected screening tools: '+tools.join(','));
 const msg=JSON.stringify(o.messages);
 const path=join(dirname(process.env.DSH_HOME),'work',n===1?'candidates.json':'conversation-1.txt');
 if(n===1||n===2){
  if(n===2&&!msg.includes('fixture-id'))throw Error('manifest missing');
  block={type:'tool-call',id:'fixture-read-'+n,name:'read',arguments:JSON.stringify({file_path:path})};
 }else{
  if(!msg.includes('important earlier correction'))throw Error('original exchange missing');
  block={type:'text',text:JSON.stringify({selected_conversations:[{conversation_id:'fixture-id',reason:'explicit correction'}],skipped_conversations:[]})};
 }
}
appendFileSync(trace,JSON.stringify({review,n,type:block.type})+'\\n');
yield {type:'block-start',index:0,blockType:block.type};
if(block.type==='text')yield {type:'text-delta',index:0,text:block.text};
else yield {type:'tool-call-delta',index:0,id:block.id,name:block.name,argumentsDelta:block.arguments};
yield {type:'block-end',index:0,block};yield {type:'usage',usage:{inputTokens:1,outputTokens:1}};yield {type:'finish',reason:{kind:block.type==='text'?'stop':'tool-calls'}};
}}
export const inject=['llm'];export function apply(ctx){ctx.llm.registerAdapter(['carry-fixture'],new Fixture());}
`);
 const logs=[];
 const select=createDshSelector({command,provider:'carry-fixture',model:'fixed',permission:'auto',timeoutMs:15000,patches:[],env:process.env},{fixturePatch:[{insert:[{id:'carry-test-fixture',name:fixture}]}],log:s=>logs.push(s)});
 const result=await select([{id:'fixture-id',host:'claude-code',source:'fixture',complete:true,records:[{origin:'user-candidate',record:{text:'important earlier correction'}},{origin:'compaction',record:{text:'summary'}}]}]);
 assert.deepEqual(result,{selected_conversations:[{conversation_id:'fixture-id',reason:'explicit correction'}],skipped_conversations:[]});
 const rows=(await readFile(trace,'utf8')).trim().split('\n').map(JSON.parse);
 assert.equal(rows.filter(r=>!r.review).length,3);
 const events=logs.filter(s=>s.startsWith('DSH diagnostic ')).map(s=>JSON.parse(s.slice('DSH diagnostic '.length)));
 assert.deepEqual(events.filter(e=>e.event==='tool-result').map(e=>[e.name,e.isError]),[['read',false],['read',false]]);
 assert.equal(events.filter(e=>e.event==='turn-end'&&e.reason==='completed').length,1);
});