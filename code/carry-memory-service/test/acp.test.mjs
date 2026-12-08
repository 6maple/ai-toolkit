import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runCli } from '../../carry-memory-cli/src/cli.mjs';
import { openService } from '../src/service.mjs';
import { createDshRunner } from '../src/acp.mjs';

// Explicitly opt into the local DSH installation; all model calls use a fixed
// adapter including the official Auto review classifier. No remote requests.
const command = process.env.CARRY_TEST_DSH_COMMAND;
test('real DSH ACP + native Auto review + three-round finish + publication', {skip: !command, timeout: 60000}, async t => {
  const root = await mkdtemp(join(tmpdir(), 'carry-service-acp-'));
  t.after(() => rm(root, {recursive:true,force:true,maxRetries:4,retryDelay:100}));
  const memory = join(root,'memory'), workspace = join(root,'workspace'), fixture = join(root,'fixture.mjs'), log = join(root,'adapter.jsonl');
  await mkdir(workspace);
  const llm = new URL('../../dsh-plugin-carry/node_modules/@deepseek-ai/dsh-llm/lib/index.js',import.meta.url).href;
  await writeFile(fixture, `import {LlmAdapter} from ${JSON.stringify(llm)};
import {appendFileSync} from 'node:fs';import {join,dirname} from 'node:path';
const log=${JSON.stringify(log)};let n=0;
class Fixture extends LlmAdapter {
async listModels(provider){return [{provider,id:'fixed',name:'Local fixed fixture'}]}
async *stream(o){
let block;
const review=o.purpose==='auto-review';
if(review) block={type:'text',text:'{"risk":"low","decision":"allow"}'};
else{
 n++;const tools=o.tools?.map(t=>t.name)??[];const has=tools.includes('carry_memory_finish');
 if(has!==(n===5))throw Error('finish visibility mismatch');
 if(n<=2&&(tools.includes('write')||tools.includes('edit')||!tools.includes('read')))throw Error('M1 tool visibility mismatch');
 if(n===3&&(!tools.includes('write')||!tools.includes('edit')))throw Error('M2 tool visibility mismatch');
 if(n===2){
 const result=JSON.stringify(o.messages);
 if(!result.includes('synthetic fixture'))throw Error('native material read missing');
 }
 if(n===1)block={type:'tool-call',id:'fixture-read',name:'read',arguments:JSON.stringify({file_path:join(dirname(process.env.DSH_HOME),'work','materials.txt')})};
 else if(n===3)block={type:'tool-call',id:'fixture-write',name:'write',arguments:JSON.stringify({file_path:join(dirname(process.env.DSH_HOME),'stage','global','USER.md'),content:'fixture maintained'})};
 else if(n===5)block={type:'tool-call',id:'fixture-finish',name:'carry_memory_finish',arguments:JSON.stringify({status:'completed',report:'fixture checked'})};
 else block={type:'text',text:'fixture round body '+n};
}
appendFileSync(log,JSON.stringify({review,n,type:block.type})+'\\n');
yield {type:'block-start',index:0,blockType:block.type};
if(block.type==='text')yield {type:'text-delta',index:0,text:block.text};
else yield {type:'tool-call-delta',index:0,id:block.id,name:block.name,argumentsDelta:block.arguments};
yield {type:'block-end',index:0,block};yield {type:'usage',usage:{inputTokens:1,outputTokens:1}};yield {type:'finish',reason:{kind:block.type==='text'?'stop':'tool-calls'}};
}}
export const inject=['llm'];export function apply(ctx){ctx.llm.registerAdapter(['carry-fixture'],new Fixture());}
`);
  let out='';
  assert.equal(await runCli(['explicit','synthetic fixture','--no-project','--brain-root',memory],{cwd:workspace,stdout:{write:v=>out+=v}}),0);
  const diagnosticLines=[];
  const run=createDshRunner({command,provider:'carry-fixture',model:'fixed',permission:'auto',timeoutMs:15000,patches:[],env:process.env},{fixturePatch:[{insert:[{id:'carry-test-fixture',name:fixture}]}],log:line=>diagnosticLines.push(line)});
  const service=await openService(memory,{run,log:console.log});
  try { const counts=await service.cycle(); assert.equal(counts.completed,1,JSON.stringify(counts)); }
  finally { service.close(); }
  assert.equal(await readFile(join(memory,'global','USER.md'),'utf8'),'fixture maintained');
  const rows=(await readFile(log,'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal(rows.filter(r=>!r.review).length,5);
  assert.equal(rows.filter(r=>r.review).length,3,'official reviewer must cover read, write, and finish');
  const events=diagnosticLines.filter(line=>line.startsWith('DSH diagnostic ')).map(line=>JSON.parse(line.slice('DSH diagnostic '.length)));
  assert.deepEqual(events.filter(e=>e.event==='turn-end').map(e=>e.phase),[1,2,3]);
  assert.equal(events.filter(e=>e.event==='llm-start'&&e.purpose==='auto-review').length,3);
  assert.deepEqual(events.filter(e=>e.event==='tool-result').map(e=>[e.name,e.isError]),[['read',false],['write',false],['carry_memory_finish',false]]);
  assert.ok(!JSON.stringify(events).includes('synthetic fixture'));
});
