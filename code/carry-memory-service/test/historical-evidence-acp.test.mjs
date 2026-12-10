import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,appendFile,readFile,utimes,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createDshRunner} from '../src/acp.mjs';
import {openService} from '../src/service.mjs';
import {automaticSettings,createScheduledCycle} from '../src/scheduled-cycle.mjs';
const command=process.env.CARRY_TEST_DSH_COMMAND;
test('native DSH automatic maintenance replays settled original evidence on demand', {skip:!command,timeout:60000},async t=>{
 const root=await mkdtemp(join(tmpdir(),'carry-history-native-'));
 t.after(()=>rm(root,{recursive:true,force:true,maxRetries:4,retryDelay:100}));
 const workspace=join(root,'project'),history=join(root,'history'),memory=join(root,'memory');
 await mkdir(workspace);await mkdir(join(history,'project'),{recursive:true});
 const id='11111111-1111-4111-8111-111111111111',file=join(history,'project',id+'.jsonl');
 const source=JSON.stringify(['claude-code','fixture',id,null]);
 const day=n=>new Date(2026,11,n,23);
 const row=(n,content)=>JSON.stringify({type:'user',uuid:'u'+n,sessionId:id,cwd:workspace,timestamp:day(n).toISOString(),
  message:{role:'user',content}})+'\n';
 await writeFile(file,row(8,'earlier original decision'));await utimes(file,day(8),day(8));
 const settings=automaticSettings({sources:[{host:'claude-code',root:history,instanceId:'fixture'}]});
 const select=async c=>({selected_conversations:c.map(x=>({conversation_id:x.id,reason:'fixture'})),skipped_conversations:[]});
 let reference;
 let service=await openService(memory,{async run({materialsPath,history}){
  assert.equal(history.length,0);
  reference=JSON.parse(await readFile(materialsPath,'utf8')).records[0].ref;
  return {session:'first-day',report:'verified'};
 }});
 try{
  const scheduler=createScheduledCycle(memory,{service,settings,select});
  assert.equal((await scheduler.tick({now:day(8)})).completed,1);
 }finally{service.close()}
 const added=row(9,'new confirmation');
 await appendFile(file,added);await utimes(file,day(9),day(9));
 const fixture=join(root,'fixture.mjs'),trace=join(root,'trace.jsonl');
 const llm=new URL('../../dsh-plugin-carry/node_modules/@deepseek-ai/dsh-llm/lib/index.js',import.meta.url).href;
 await writeFile(fixture,`import {LlmAdapter} from ${JSON.stringify(llm)};
import {appendFileSync} from 'node:fs';import {join,dirname} from 'node:path';
const source=${JSON.stringify(source)},reference=${JSON.stringify(reference)},trace=${JSON.stringify(trace)};let n=0;
class Fixture extends LlmAdapter {
async listModels(provider){return [{provider,id:'fixed',name:'Local fixed fixture'}]}
async *stream(o){
 const dir=dirname(process.env.DSH_HOME),work=join(dir,'work'),review=o.purpose==='auto-review';let block;
 if(review)block={type:'text',text:'{"risk":"low","decision":"allow"}'};
 else{
  n++;const msg=JSON.stringify(o.messages),tools=o.tools?.map(t=>t.name)??[];
  const call=(name,args)=>({type:'tool-call',id:'fixture-'+n,name,arguments:JSON.stringify(args)});
  if(!tools.includes('carry_memory_read'))throw Error('history tool not visible');
  if(n<=5&&(tools.includes('write')||tools.includes('edit')))throw Error('M1 must be read only');
  if(n===1)block=call('read',{file_path:join(work,'materials.txt')});
  else if(n===2){
   if(!msg.includes('new confirmation'))throw Error('new record unavailable');
   block=call('read',{file_path:join(work,'history.json')});
  }else if(n===3){
   if(!msg.includes('beforeByte'))throw Error('historical index unavailable');
   block=call('carry_memory_read',{sessionId:source});
  }else if(n===4){
   if(!msg.includes('earlier original decision'))throw Error('historical replay unavailable');
   block=call('carry_memory_read',{sessionId:source,reference});
  }else if(n===5){
   if(!msg.includes('earlier original decision'))throw Error('historical reference unavailable');
   block={type:'text',text:'fixture combined understanding'};
  }else if(n===6)block=call('write',{file_path:join(dir,'stage','global','USER.md'),content:'fixture combined historical decision'});
  else if(n===8)block=call('carry_memory_finish',{status:'completed',report:'fixture checked'});
  else block={type:'text',text:'fixture round '+n};
 }
 appendFileSync(trace,JSON.stringify({review,n,type:block.type,name:block.name??null})+'\\n');
 yield {type:'block-start',index:0,blockType:block.type};
 if(block.type==='text')yield {type:'text-delta',index:0,text:block.text};
 else yield {type:'tool-call-delta',index:0,id:block.id,name:block.name,argumentsDelta:block.arguments};
 yield {type:'block-end',index:0,block};yield {type:'usage',usage:{inputTokens:1,outputTokens:1}};yield {type:'finish',reason:{kind:block.type==='text'?'stop':'tool-calls'}};
}}
export const inject=['llm'];export function apply(ctx){ctx.llm.registerAdapter(['carry-fixture'],new Fixture());}
`);
 const config={command,provider:'carry-fixture',model:'fixed',permission:'auto',timeoutMs:15000,patches:[],env:process.env,automatic:settings};
 const logs=[];
 const run=createDshRunner(config,{fixturePatch:[{insert:[{id:'carry-test-fixture',name:fixture}]}],log:s=>logs.push(s)});
 service=await openService(memory,{run,log:s=>logs.push(s)});
 try{
  const scheduler=createScheduledCycle(memory,{service,settings,select});
  const counts=await scheduler.tick({now:day(9)});
  assert.equal(counts.completed,2,JSON.stringify({counts,logs}));
  assert.equal(service.automaticScanned('2026-12-09'),Buffer.byteLength(added));
 }finally{service.close()}
 assert.equal(await readFile(join(memory,'global','USER.md'),'utf8'),'fixture combined historical decision');
 const events=logs.filter(s=>s.startsWith('DSH diagnostic ')).map(s=>JSON.parse(s.slice('DSH diagnostic '.length)));
 assert.deepEqual(events.filter(e=>e.event==='tool-result'&&e.name==='carry_memory_read').map(e=>e.isError),[false,false]);
 assert.equal(events.filter(e=>e.event==='turn-end'&&e.reason==='completed').length,3);
});