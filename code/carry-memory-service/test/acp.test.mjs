import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runCli } from '../../carry-memory-cli/src/cli.mjs';
import { openService } from '../src/service.mjs';
import { submitPiNativeMemory } from '../../pi-plugin-carry/native-submission.ts';
import { createDshRunner } from '../src/acp.mjs';

// Explicitly opt into the local DSH installation; all model calls use a fixed
// adapter including the official Auto review classifier. No remote requests.
const command = process.env.CARRY_TEST_DSH_COMMAND;
for (const scenario of ['normal', 'invalid-path', 'recover', 'missing-twice', 'incomplete', 'native-image', 'native-image-unsupported']) test('real DSH ACP + Auto review: '+scenario, {skip: !command, timeout: 60000}, async t => {
  const root = await mkdtemp(join(tmpdir(), 'carry-service-acp-'));
  t.after(() => rm(root, {recursive:true,force:true,maxRetries:4,retryDelay:100}));
  const memory = join(root,'memory'), workspace = join(root,'workspace'), fixture = join(root,'fixture.mjs'), log = join(root,'adapter.jsonl');
  await mkdir(workspace);
  const llm = new URL('../../dsh-plugin-carry/node_modules/@deepseek-ai/dsh-llm/lib/index.js',import.meta.url).href;
  await writeFile(fixture, `import {LlmAdapter} from ${JSON.stringify(llm)};
import {appendFileSync} from 'node:fs';import {join,dirname} from 'node:path';
const log=${JSON.stringify(log)};const scenario=${JSON.stringify(scenario)};let n=0;
class Fixture extends LlmAdapter {
async listModels(provider){return [{provider,id:'fixed',name:'Local fixed fixture',inputModalities:scenario==='native-image'?['text','image']:['text']}]}
async resolveModel(provider,id){return {provider,id,name:id,inputModalities:scenario==='native-image'?['text','image']:['text']}}
async *stream(o){
let block;
const review=o.purpose==='auto-review';
if(review) block={type:'text',text:'{"risk":"low","decision":"allow"}'};
else{
 n++;const tools=o.tools?.map(t=>t.name)??[];const has=tools.includes('carry_memory_finish');
 if(has!==(n>=6))throw Error('finish visibility mismatch');
 if(n<=3&&(tools.includes('write')||tools.includes('edit')||!tools.includes('read')||!tools.includes('glob')))throw Error('M1 tool visibility mismatch: '+tools.join(','));
 if(n===4&&(!tools.includes('write')||!tools.includes('edit')))throw Error('M2 tool visibility mismatch');
 const result=JSON.stringify(o.messages);
 if([1,4,6].includes(n)){
   const stage=o.messages.flatMap(m=>m.content).findLast(b=>b.type==='text'&&b.text.includes('本批工作材料文件：'))?.text;
   if(!stage)throw Error('maintenance message missing');
   const globalRule='全局记忆只能写入全局目录的 USER.md 和 topics/ 下的 Markdown 文件。';
   const projectRule='项目记忆只能写入当前项目记忆目录的 MEMORY.md 和 topics/ 下的 Markdown 文件。';
   if(stage.includes(globalRule)!==(n!==1))throw Error('global write guidance mismatch at step '+n);
   if(stage.includes(projectRule)!==(n!==1&&scenario==='native-image'))throw Error('project write guidance mismatch at step '+n);
 }
 if(n===2&&!result.includes('materials.txt'))throw Error('native glob result missing');
 if(n===3&&!result.includes('synthetic fixture'))throw Error('native material read missing');
 if(scenario==='native-image'&&n===1&&!result.includes('attachmentId'))throw Error('native image did not reach actual model adapter');
 if(scenario==='native-image'&&n===3&&!result.includes('prior Pi exchange'))throw Error('native preceding exchange missing');
 if(n===6&&(!result.includes('review-materials.txt')||(scenario!=='invalid-path'&&!result.includes('USER.md'))))throw Error('review manifest missing');
 if(n===1)block={type:'tool-call',id:'fixture-glob',name:'glob',arguments:JSON.stringify({path:join(dirname(process.env.DSH_HOME),'work'),pattern:'*.txt'})};
 else if(n===2)block={type:'tool-call',id:'fixture-read',name:'read',arguments:JSON.stringify({file_path:join(dirname(process.env.DSH_HOME),'work','materials.txt')})};
 else if(n===4)block={type:'tool-call',id:'fixture-write',name:'write',arguments:JSON.stringify({file_path:join(dirname(process.env.DSH_HOME),'stage','global',scenario==='invalid-path'?'EXPERIENCE.md':'USER.md'),content:'fixture maintained'})};
 else if((n===6&&['normal','invalid-path','incomplete','native-image'].includes(scenario))||(n===7&&scenario==='recover'))block={type:'tool-call',id:'fixture-finish',name:'carry_memory_finish',arguments:JSON.stringify({status:scenario==='incomplete'?'incomplete':'completed',report:'fixture checked'})};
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
  if(scenario.startsWith('native-image')){
    await submitPiNativeMemory(memory,{source:{owner:'pi-test',id:'image-request',cwd:workspace,text:'synthetic fixture',images:[{type:'image',mimeType:'image/png',data:'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAALUlEQVR4nGNUTtnCQEvARFPTRy0YtWDUglELRi0YtWDUglELRi0YtWDUAioCAHlpAXvMkoo7AAAAAElFTkSuQmCC'}]},preceding:'prior Pi exchange'},'synthetic fixture');
  }else assert.equal(await runCli(['explicit','synthetic fixture','--no-project','--brain-root',memory],{cwd:workspace,stdout:{write:v=>out+=v}}),0);
  const diagnosticLines=[];
  const run=createDshRunner({command,provider:'carry-fixture',model:'fixed',permission:'auto',timeoutMs:15000,patches:[],env:process.env},{fixturePatch:[{insert:[{id:'carry-test-fixture',name:fixture}]}],log:line=>diagnosticLines.push(line)});
  const service=await openService(memory,{run,log:console.log});
  const succeeded=['normal','recover','native-image'].includes(scenario), continued=['recover','missing-twice'].includes(scenario);
  try { const counts=await service.cycle(); assert.equal(counts.completed,succeeded?1:0,JSON.stringify(counts)); assert.equal(counts.failed,succeeded?0:1); }
  finally { service.close(); }
  if (succeeded) {
    assert.equal(await readFile(join(memory, 'global', 'USER.md'), 'utf8'), 'fixture maintained');
    const entries = await (await import('node:fs/promises')).readdir(join(memory, 'maintenance-sessions'), {recursive:true});
    assert.ok(!entries.some(path => path.includes('session.v')));
  }
  else await assert.rejects(readFile(join(memory,'global','USER.md'),'utf8'),/ENOENT/);
  if(scenario==='native-image-unsupported'){
    await assert.rejects(readFile(log,'utf8'),/ENOENT/);
    const receipts=await (await import('node:fs/promises')).readdir(join(memory,'receipts'));
    const receipt=JSON.parse(await readFile(join(memory,'receipts',receipts[0]),'utf8'));
    assert.match(receipt.report,/does not support the original image input/);return;
  }
  const rows=(await readFile(log,'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal(rows.filter(r=>!r.review).length,continued?7:6);
  assert.equal(rows.filter(r=>r.review).length,scenario==='missing-twice'?3:4);
  const events=diagnosticLines.filter(line=>line.startsWith('DSH diagnostic ')).map(line=>JSON.parse(line.slice('DSH diagnostic '.length)));
  assert.deepEqual(events.filter(e=>e.event==='turn-end').map(e=>e.phase),continued?[1,2,3,3]:[1,2,3]);
  assert.deepEqual(events.filter(e=>e.event==='stage-claimed').map(e=>e.attempt),continued?[0,0,0,1]:[0,0,0]);
  assert.deepEqual(events.filter(e=>e.event==='tool-result').map(e=>[e.name,e.isError]),[['glob',false],['read',false],['write',scenario==='invalid-path'],...(scenario==='missing-twice'?[]:[['carry_memory_finish',false]])]);
  if (scenario === 'invalid-path') {
    assert.equal(events.find(e=>e.event==='tool-result' && e.name==='write').failure, 'maintenance-scope');
    await assert.rejects(readFile(join(memory,'global','EXPERIENCE.md'),'utf8'), /ENOENT/);
  }
  assert.ok(!JSON.stringify(events).includes('synthetic fixture'));
});
