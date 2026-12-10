import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,utimes,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createDshRunner,createDshSelector} from '../src/acp.mjs';
import {openService} from '../src/service.mjs';
import {automaticSettings,createScheduledCycle} from '../src/scheduled-cycle.mjs';

const command=process.env.CARRY_TEST_DSH_COMMAND;
test('scheduled multiple transcripts reach native DSH screening and M1-M3 publication', {skip:!command,timeout:60000},async t=>{
 const root=await mkdtemp(join(tmpdir(),'carry-multi-native-'));
 t.after(()=>rm(root,{recursive:true,force:true,maxRetries:4,retryDelay:100}));
 const workspace=join(root,'project'),history=join(root,'history'),memory=join(root,'memory');
 await mkdir(workspace);await mkdir(join(history,'project'),{recursive:true});
 for(const [id,day,content] of [
  ['11111111-1111-4111-8111-111111111111',7,'initial fixture requirement'],
  ['22222222-2222-4222-8222-222222222222',9,'a'.repeat(5100)+' latest fixture correction']
 ]){
  const file=join(history,'project',id+'.jsonl');
  const time=new Date(2026,11,day,12);
  await writeFile(file,JSON.stringify({type:'user',uuid:'user-'+day,sessionId:id,cwd:workspace,
   timestamp:time.toISOString(),message:{role:'user',content}})+'\n');
  await utimes(file,time,time);
 }
 const fixture=join(root,'fixture.mjs'),trace=join(root,'trace.jsonl');
 const llm=new URL('../../dsh-plugin-carry/node_modules/@deepseek-ai/dsh-llm/lib/index.js',import.meta.url).href;
 await writeFile(fixture,`import {LlmAdapter} from ${JSON.stringify(llm)};
import {appendFileSync,existsSync,readFileSync} from 'node:fs';
import {join,dirname} from 'node:path';
const trace=${JSON.stringify(trace)};let n=0;
class Fixture extends LlmAdapter {
async listModels(provider){return [{provider,id:'fixed',name:'Local fixed fixture'}]}
async *stream(o){
 const dir=dirname(process.env.DSH_HOME),work=join(dir,'work');
 const screening=existsSync(join(work,'candidates.json')),review=o.purpose==='auto-review';
 let block;
 if(review) block={type:'text',text:'{"risk":"low","decision":"allow"}'};
 else{
  n++;const msg=JSON.stringify(o.messages),tools=o.tools?.map(t=>t.name)??[];
  const read=(file)=>({type:'tool-call',id:'read-'+n,name:'read',arguments:JSON.stringify({file_path:file})});
  if(screening){
   if(tools.some(x=>!['read','glob'].includes(x))||!tools.includes('read'))throw Error('screen tools');
   const manifest=join(work,'candidates.json');
   const entries=JSON.parse(readFileSync(manifest,'utf8')).auto_transcript_reflection_candidates;
   if(n===1)block=read(manifest);
   else if(n===2||n===3){
    if(!msg.includes(entries[n-2].conversation_id))throw Error('missing screening candidate');
    block=read(entries[n-2].path);
   }else{
    if(!msg.includes('initial fixture requirement')||!msg.includes('latest fixture correction'))throw Error('screen original missing or truncated');
    block={type:'text',text:JSON.stringify({selected_conversations:entries.map(e=>({conversation_id:e.conversation_id,reason:'fixture'})),skipped_conversations:[]})};
   }
  }else{
   const manifest=join(work,'materials.txt');
   if(n<=4&&(tools.includes('write')||tools.includes('edit')||!tools.includes('read')))throw Error('M1 tools');
   if(n===1){if(!msg.includes('扫描从近期向过去进行')||!msg.includes('保留仍有效的较新决定'))throw Error('chronological evidence guidance missing');block=read(manifest);}
   else if(n===2||n===3){
    const entries=JSON.parse(readFileSync(manifest,'utf8')).transcripts;
    if(!msg.includes('multi_transcript_reflection_payload'))throw Error('missing maintenance manifest');
    block=read(entries[n-2].payload_path);
   }else if(n===4){
    if(!msg.includes('initial fixture requirement')||!msg.includes('latest fixture correction'))throw Error('maintenance original missing or truncated');
    block={type:'text',text:'fixture combined understanding'};
   }else if(n===5){
    if(!tools.includes('write'))throw Error('M2 write unavailable');
    block={type:'tool-call',id:'write-'+n,name:'write',arguments:JSON.stringify({file_path:join(dir,'stage','global','USER.md'),content:'fixture latest correction retained'})};
   }else if(n===7){
    if(!tools.includes('carry_memory_finish')||!msg.includes('review-materials.txt'))throw Error('M3 verification unavailable');
    block={type:'tool-call',id:'finish-'+n,name:'carry_memory_finish',arguments:JSON.stringify({status:'completed',report:'fixture checked'})};
   }else block={type:'text',text:'fixture round '+n};
  }
 }
 appendFileSync(trace,JSON.stringify({screening,review,n,type:block.type})+'\\n');
 yield {type:'block-start',index:0,blockType:block.type};
 if(block.type==='text')yield {type:'text-delta',index:0,text:block.text};
 else yield {type:'tool-call-delta',index:0,id:block.id,name:block.name,argumentsDelta:block.arguments};
 yield {type:'block-end',index:0,block};yield {type:'usage',usage:{inputTokens:1,outputTokens:1}};yield {type:'finish',reason:{kind:block.type==='text'?'stop':'tool-calls'}};
}}
export const inject=['llm'];export function apply(ctx){ctx.llm.registerAdapter(['carry-fixture'],new Fixture());}
`);
 const config={command,provider:'carry-fixture',model:'fixed',permission:'auto',timeoutMs:15000,patches:[],env:process.env};
 const options={fixturePatch:[{insert:[{id:'carry-test-fixture',name:fixture}]}],log:console.log};
 const service=await openService(memory,{run:createDshRunner(config,options),log:console.log});
 try{
  const scheduler=createScheduledCycle(memory,{service,settings:automaticSettings({sources:[{host:'claude-code',root:history}]}),select:createDshSelector(config,options)});
  const counts=await scheduler.tick({now:new Date(2026,11,9,23)});
  assert.equal(counts.completed,2,JSON.stringify(counts));
 }finally{service.close()}
 assert.equal(await readFile(join(memory,'global','USER.md'),'utf8'),'fixture latest correction retained');
 const events=(await readFile(trace,'utf8')).trim().split('\n').map(JSON.parse).filter(x=>!x.review);
 assert.equal(events.filter(x=>x.screening).length,4);
 assert.equal(events.filter(x=>!x.screening).length,7);
});