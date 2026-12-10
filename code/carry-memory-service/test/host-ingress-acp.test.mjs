import assert from 'node:assert/strict';
import test from 'node:test';
import {client,ndJsonStream} from '@agentclientprotocol/sdk';
import {Readable,Writable} from 'node:stream';
import {mkdtemp,mkdir,writeFile,readFile,readdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as sleep} from 'node:timers/promises';
import {spawnDsh} from '../src/launcher.mjs';
import {openService} from '../src/service.mjs';
import {createRolloutSource} from '../src/sources/rollout-source.mjs';

const command=process.env.CARRY_TEST_DSH_COMMAND;
test('installed DSH ACP host submits explicit and note with original image and receives independent publication', {skip:!command,timeout:45000},async t=>{
 const root=await mkdtemp(join(tmpdir(),'carry-host-acp-'));
 t.after(()=>rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100}));
 const home=join(root,'dsh-home'),workspace=join(root,'project'),memory=join(root,'memory'),patch=join(root,'patch.json'),fixture=join(root,'fixture.mjs'),log=join(root,'adapter.jsonl');
 await mkdir(home);await mkdir(workspace);
 const llm=new URL('../../dsh-plugin-carry/node_modules/@deepseek-ai/dsh-llm/lib/index.js',import.meta.url).href;
 await writeFile(fixture,`import {LlmAdapter} from ${JSON.stringify(llm)};
import {appendFileSync} from 'node:fs';
let n=0;
class Fixed extends LlmAdapter{
 providerInfo(id){return {id,name:id}}
 async listModels(provider){return [{provider,id:'fixed',name:'Fixed',inputModalities:['text','image']}]}
 async resolveModel(provider,id){return {provider,id,name:id,inputModalities:['text','image']}}
 async *stream(o){
   let block;
   if(o.purpose==='auto-review')block={type:'text',text:'{"risk":"low","decision":"allow"}'};
   else{
     n++;const names=o.tools?.map(t=>t.name)??[];
     appendFileSync(${JSON.stringify(log)},JSON.stringify({n,names,hasImage:JSON.stringify(o.messages).includes('attachmentId')})+'\\n');
     if(n===1){
       if(!names.includes('carry_remember'))throw Error('native carry_remember is not exposed: '+names.join(','));
       block={type:'tool-call',id:'remember-fixture',name:'carry_remember',arguments:'{}'};
     }else if(n===2){
       if(!names.includes('carry_remember'))throw Error('note tool unavailable after explicit');
       block={type:'tool-call',id:'note-fixture',name:'carry_remember',arguments:JSON.stringify({note:'fixture verified observation'})};
     }else block={type:'text',text:'fixed host response'};
   }
   yield {type:'block-start',index:0,blockType:block.type};
   if(block.type==='text')yield {type:'text-delta',index:0,text:block.text};
   else yield {type:'tool-call-delta',index:0,id:block.id,name:block.name,argumentsDelta:block.arguments};
   yield {type:'block-end',index:0,block};yield {type:'usage',usage:{inputTokens:1,outputTokens:1}};
   yield {type:'finish',reason:{kind:block.type==='text'?'stop':'tool-calls'}};
 }
}
export const inject=['llm'];export function apply(ctx){ctx.llm.registerAdapter(['carry-host-fixture'],new Fixed());}
`);
 const plugin=fileURLToPath(new URL('../../dsh-plugin-carry/lib/index.js',import.meta.url));
 await writeFile(patch,JSON.stringify([
  {id:'acp',config:{provider:'carry-host-fixture',model:'fixed'}},
  {insert:[{id:'carry-host-fixture',name:fixture},{id:'dsh-plugin-carry',name:plugin,config:{stateFile:join(root,'carry.sqlite'),memoryRoot:memory}}]},
 ]));
 let runs=0;
 const service=await openService(memory,{async run({record,materialsPath,scope}){
   assert.equal(record.host,'dsh');assert.equal(record.native.originalText,'native fixture remember');assert.equal(record.text,record.kind==='note'?'fixture verified observation':'native fixture remember');assert.equal(record.native.images.length,1);
   assert.match(await readFile(materialsPath,'utf8'),/native fixture remember/);
   await writeFile(join(scope.globalDir,'USER.md'),'actual host fixture result');runs++;
   return {session:'fixed-maintenance',report:'fixture saved'};
 }});
 const child=spawnDsh(command,['--profile','acp','--patch',patch],{cwd:workspace,env:{...process.env,DSH_HOME:home},stdio:['pipe','pipe','pipe']});
 let stderr='';child.stderr.setEncoding('utf8');child.stderr.on('data',s=>stderr=(stderr+s).slice(-8000));
 const exit=new Promise((resolve,reject)=>{child.once('error',reject);child.once('exit',(code,signal)=>resolve({code,signal}))});
 exit.catch(()=>{});
 const app=client({name:'carry-host-test',version:'0.1.0'}).onRequest('session/request_permission',()=>({outcome:{outcome:'cancelled'}}));
 const bound=(p,label)=>{let timer;return Promise.race([p,new Promise((_,reject)=>timer=setTimeout(()=>reject(Error(label+' timeout')),15000))]).finally(()=>clearTimeout(timer))};
 try{
   await app.connectWith(ndJsonStream(Writable.toWeb(child.stdin),Readable.toWeb(child.stdout)),async cx=>{
     const init=await bound(cx.request('initialize',{protocolVersion:1,clientCapabilities:{}}),'initialize');
     assert.equal(init.agentCapabilities?.promptCapabilities?.image,true);
     const session=await bound(cx.request('session/new',{cwd:workspace,mcpServers:[]}),'session/new');
     const result=await bound(cx.request('session/prompt',{sessionId:session.sessionId,prompt:[{type:'text',text:'native fixture remember'},{type:'image',mimeType:'image/png',data:'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAALUlEQVR4nGNUTtnCQEvARFPTRy0YtWDUglELRi0YtWDUglELRi0YtWDUAioCAHlpAXvMkoo7AAAAAElFTkSuQmCC'}]}),'prompt');
     assert.equal(result.stopReason,'end_turn');
     assert.equal((await service.cycle()).completed,2);assert.equal(runs,2);
     assert.equal(await readFile(join(memory,'global','USER.md'),'utf8'),'actual host fixture result');
     const rows=(await readFile(log,'utf8')).trim().split('\n').map(JSON.parse);
     assert.ok(rows[0].hasImage);assert.ok(rows[0].names.includes('carry_remember'));
     assert.equal(rows.length,3);
     await sleep(3500);
     await bound(cx.request('session/close',{sessionId:session.sessionId}),'session/close');
     const reader=await createRolloutSource({host:'dsh',root:join(home,'sessions'),instanceId:'dsh'});
     const files=(await reader.discover()).sessions;
     const found=[];for(const file of files){const h=await reader.identify(file);if(h.id===session.sessionId){const page=await reader.read(file,{maxBytes:4*1024*1024});found.push(...page.records)}}
     const receipts=found.filter(r=>r.record.type==='plugin:carry/memory-batch');
     assert.equal(receipts.length,2,JSON.stringify(found.map(r=>r.record.type)));assert.ok(receipts.every(r=>r.record.data.report==='fixture saved'));
   });
   child.stdin.end();
   assert.equal((await bound(exit,'host exit')).code,0);
 }catch(e){console.error(stderr);throw e}
 finally{
   service.close();
   if(child.exitCode===null){
     child.stdin.end();
     if(process.platform==='win32'){
       const {spawn}=await import('node:child_process');const kill=spawn('taskkill.exe',['/pid',String(child.pid),'/t','/f'],{stdio:'ignore',windowsHide:true});
       await new Promise(r=>{kill.on('exit',r);kill.on('error',r)});
     }else child.kill('SIGKILL');
     await exit.catch(()=>{});
   }
 }
});
