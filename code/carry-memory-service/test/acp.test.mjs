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
 if(has!==(n===4))throw Error('finish visibility mismatch');
 if(n===2)block={type:'tool-call',id:'fixture-write',name:'write',arguments:JSON.stringify({file_path:join(dirname(process.env.DSH_HOME),'stage','global','USER.md'),content:'fixture maintained'})};
 else if(n===4)block={type:'tool-call',id:'fixture-finish',name:'carry_memory_finish',arguments:JSON.stringify({status:'completed',report:'fixture checked'})};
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
  const run=createDshRunner({command,provider:'carry-fixture',model:'fixed',permission:'auto',timeoutMs:15000,patches:[],env:process.env},{fixturePatch:[{insert:[{id:'carry-test-fixture',name:fixture}]}],log:console.log});
  const service=await openService(memory,{run,log:console.log});
  try { const counts=await service.cycle(); assert.equal(counts.completed,1,JSON.stringify(counts)); }
  finally { service.close(); }
  assert.equal(await readFile(join(memory,'global','USER.md'),'utf8'),'fixture maintained');
  const rows=(await readFile(log,'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal(rows.filter(r=>!r.review).length,4);
  assert.ok(rows.filter(r=>r.review).length>=2,'official reviewer did not run');
});
