import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,appendFile,utimes,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {zstdCompressSync} from 'node:zlib';
import {createClaudeSource} from '../src/sources/claude-source.mjs';
import {createRolloutSource} from '../src/sources/rollout-source.mjs';
import {createHistoryReader} from '../src/historical-evidence.mjs';
import {openService} from '../src/service.mjs';
import {automaticSettings,createScheduledCycle} from '../src/scheduled-cycle.mjs';

const id='11111111-1111-4111-8111-111111111111';
const raw=rows=>Buffer.from(rows.map(r=>JSON.stringify(r)+'\n').join(''));
async function fixture(t){
 const root=await mkdtemp(join(tmpdir(),'carry-history-'));
 t.after(()=>rm(root,{recursive:true,force:true,maxRetries:4,retryDelay:100}));
 const workspace=join(root,'project'),other=join(root,'other'),memory=join(root,'memory');
 await mkdir(workspace);await mkdir(other);
 const specs=[],entries=[],records=[];
 for(const host of ['claude-code','codex','dsh']){
  const history=join(root,host),instanceId='fixture';
  const locator=host==='claude-code'?'project/'+id+'.jsonl':host==='codex'?
    'archived_sessions/rollout-x-'+id+'.jsonl.zst':'project/'+id+'/session.v4.jsonl.zstd';
  const file=join(history,...locator.split('/'));
  await mkdir(dirname(file),{recursive:true});
  const rows=host==='claude-code'?[{type:'user',uuid:'u1',sessionId:id,cwd:workspace,
    message:{role:'user',content:'early '+host+' requirement'}}]:host==='codex'?
    [{type:'session_meta',payload:{id,cwd:workspace}},{type:'event_msg',payload:{type:'user_message',message:'early '+host+' requirement'}}]:
    [{type:'session',id,version:4,isSeeded:false,cwd:workspace},{type:'user/message',seq:0,data:{source:{kind:'user'},content:[{type:'text',text:'early '+host+' requirement'}]}}];
  await writeFile(file,host==='claude-code'?raw(rows):zstdCompressSync(raw(rows)));
  const spec={host,root:history,instanceId};specs.push(spec);
  const reader=await (host==='claude-code'?createClaudeSource(spec):createRolloutSource(spec));
  const {sessions:[session]}=await reader.discover();
  const page=await reader.read(session,{maxBytes:1024*1024});
  const sessionId=JSON.stringify([host,instanceId,id,null]);
  entries.push({sessionId,position:{...page.next,host,instanceId,locator,workspace}});
  records.push({sessionId,rows,page,file});
 }
 return {root,workspace,other,memory,specs,entries,records};
}
test('historical replay and exact refs reuse all three source readers without exposing appended records',async t=>{
 const f=await fixture(t);
 const extra={type:'user',uuid:'u2',sessionId:id,cwd:f.workspace,message:{role:'user',content:'unsettled new exchange'}};
 await appendFile(f.records[0].file,raw([extra]));
 const read=createHistoryReader(f.entries,f.specs,f.workspace);
 for(const [i,entry] of f.entries.entries()){
  const result=await read({sessionId:entry.sessionId});
  assert.equal(result.mode,'replay');assert.equal(result.nextByte,null);
  assert.ok(result.text.includes('early '+f.specs[i].host+' requirement'));
  assert.ok(!result.text.includes('unsettled new exchange'));
  const ref=f.records[i].page.records.at(-1).ref;
  const exact=await read({sessionId:entry.sessionId,reference:ref});
  assert.deepEqual(JSON.parse(exact.text).map(x=>x.record),[f.records[i].rows.at(-1)]);
 }
 await assert.rejects(read({sessionId:f.entries[0].sessionId,reference:{
  ...f.records[0].page.records[0].ref,range:{start:0,end:f.entries[0].position.byte+1}}}),/outside the settled/);
 await assert.rejects(read({sessionId:'unknown'}),/Invalid historical/);
});
test('historical source scope and changed original reference are checked',async t=>{
 const f=await fixture(t),entry=f.entries[0];
 const read=createHistoryReader(f.entries,f.specs,f.other);
 await assert.rejects(read({sessionId:entry.sessionId}),/outside the authorized project/);
 const original=f.records[0].rows[0];
 const changed={...original,message:{role:'user',content:original.message.content.replace('early','later')}};
 await writeFile(f.records[0].file,raw([changed]));
 await utimes(f.records[0].file,new Date(),new Date(entry.position.mtimeMs+10000));
 const check=createHistoryReader(f.entries,f.specs,f.workspace);
 await assert.rejects(check({sessionId:entry.sessionId,reference:f.records[0].page.records[0].ref}),/source changed/);
});
test('history page uses offsets for long original records without changing source progress',async t=>{
 const f=await fixture(t);
 const r=f.records[0];
 const big={...r.rows[0],message:{role:'user',content:'a'.repeat(130000)+'🙂 end'}};
 await writeFile(r.file,raw([big]));
 const reader=await createClaudeSource(f.specs[0]);
 const {sessions:[session]}=await reader.discover();
 const p=await reader.read(session,{maxBytes:1024*1024});
 const entry={...f.entries[0],position:{...p.next,host:'claude-code',instanceId:'fixture',locator:session.locator,workspace:f.workspace}};
 const read=createHistoryReader([entry],f.specs,f.workspace);
 let offset=0,whole='';
 for(;;){
  const result=await read({sessionId:entry.sessionId,offset});
  whole+=result.text;
  if(result.nextOffset===null){assert.equal(result.nextByte,null);break;}
  offset=result.nextOffset;
 }
 assert.deepEqual(JSON.parse(whole).map(x=>x.record),[big]);
});
test('next-day maintenance receives only settled history and replay consumes no new allocation',async t=>{
 const f=await fixture(t);
 const file=f.records[0].file;
 const now=n=>new Date(2026,11,n,23);
 await utimes(file,now(8),now(8));
 let runs=0;
 const select=async c=>({selected_conversations:c.map(x=>({conversation_id:x.id,reason:'fixture'})),skipped_conversations:[]});
 const service=await openService(f.memory,{async run({record,history,materialsPath}){
  const material=JSON.parse(await readFile(materialsPath,'utf8'));
  if(runs++===0)assert.equal(history.length,0);
  else{
   assert.equal(history.length,1);
   assert.equal(history[0].sessionId,record.source);
   const result=await createHistoryReader(history,f.specs,f.workspace)({sessionId:record.source});
   assert.ok(result.text.includes('early claude-code requirement'));
   assert.ok(!result.text.includes('next-day confirmation'));
   assert.ok(JSON.stringify(material).includes('next-day confirmation'));
  }
  return {session:'fixture',report:'verified'};
 }});
 try{
  const settings=automaticSettings({sources:[f.specs[0]]});
  const scheduler=createScheduledCycle(f.memory,{service,settings,select});
  assert.equal((await scheduler.tick({now:now(8)})).completed,1);
  const previous=service.automaticScanned('2026-12-08');
  const extra=raw([{type:'user',uuid:'u2',sessionId:id,cwd:f.workspace,message:{role:'user',content:'next-day confirmation'}}]);
  await appendFile(file,extra);await utimes(file,now(9),now(9));
  assert.equal((await scheduler.tick({now:now(9)})).completed,2);
  assert.equal(service.automaticScanned('2026-12-09'),extra.length);
  assert.equal(service.automaticScanned('2026-12-08'),previous);
 }finally{service.close()}
 assert.equal(runs,2);
});
test('historical paging continues at an original record boundary and rejects arbitrary continuation',async t=>{
 const f=await fixture(t),r=f.records[0];
 const rows=[{...r.rows[0],message:{role:'user',content:'a'.repeat(75000)}},
  {...r.rows[0],uuid:'u2',message:{role:'user',content:'b'.repeat(75000)}}];
 await writeFile(r.file,raw(rows));
 const reader=await createClaudeSource(f.specs[0]);
 const {sessions:[session]}=await reader.discover();
 const page=await reader.read(session,{maxBytes:1024*1024});
 const entry={...f.entries[0],position:{...page.next,host:'claude-code',instanceId:'fixture',locator:session.locator,workspace:f.workspace}};
 const read=createHistoryReader([entry],f.specs,f.workspace);
 await assert.rejects(read({sessionId:entry.sessionId,byte:2}),/returned nextByte/);
 let byte=0,offset=0,whole='',pages=[];
 for(;;){
  const p=await read({sessionId:entry.sessionId,byte,offset});
  whole+=p.text;
  if(p.nextOffset!==null){offset=p.nextOffset;continue;}
  pages.push(...JSON.parse(whole).map(x=>x.record));
  if(p.nextByte===null)break;
  assert.equal(p.nextByte,raw(rows.slice(0,1)).length);
  byte=p.nextByte;offset=0;whole='';
 }
 assert.deepEqual(pages,rows);
 const ref={...page.records[0].ref,contentHash:'0'.repeat(64)};
 await assert.rejects(read({sessionId:entry.sessionId,reference:ref}),/no longer matches/);
});