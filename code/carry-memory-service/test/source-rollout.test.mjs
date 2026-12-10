import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp,mkdir,writeFile,appendFile,rm } from 'node:fs/promises';
import { join,dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { zstdCompressSync } from 'node:zlib';
import { createRolloutSource } from '../src/sources/rollout-source.mjs';
const id='11111111-1111-4111-8111-111111111111';
const line=r=>Buffer.from(JSON.stringify(r)+'\n');
const frame=b=>zstdCompressSync(b);
const codexHeader={type:'session_meta',payload:{id,cwd:'/fixture'}};
const user={type:'response_item',payload:{type:'message',role:'user',content:[{type:'input_text',text:'保留原始证据'}]}};
const event={type:'event_msg',payload:{type:'user_message',kind:'plain',message:'保留原始证据'}};
const compact={type:'compacted',payload:{message:'summary',replacement_history:[user.payload]}};
async function fixture(t,host){
  const root=await mkdtemp(join(tmpdir(),'carry-rollout-test-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const source=await createRolloutSource({root,host,instanceId:'fixture'});
  async function put(rel,bytes){
    const path=join(root,rel);await mkdir(dirname(path),{recursive:true});await writeFile(path,bytes);return path;
  }
  return {source,put};
}
async function collect(source,session,maxBytes,position){
  const records=[];let last;
  for(let i=0;i<100;i++){
    last=await source.read(session,{position,maxBytes});
    records.push(...last.records);
    if(last.status!=='more')return {...last,records};
    assert.ok(last.next.byte>(position?.byte??0));position=last.next;
  }
  throw Error('No termination');
}
test('Codex raw and archived compressed fixtures preserve user mirrors and compaction',async t=>{
  const {source,put}=await fixture(t,'codex');
  const rows=[codexHeader,user,event,compact,{type:'event_msg',payload:{type:'thread_rolled_back',num_turns:1}},event];
  const body=Buffer.concat(rows.map(line));
  await put('sessions/2026/12/09/rollout-2026-12-09T00-00-00-'+id+'.jsonl',body);
  await put('archived_sessions/rollout-2026-12-09T00-00-00-'+id+'.jsonl.zst',frame(body));
  const {sessions}=await source.discover();assert.equal(sessions.length,2);
  for(const session of sessions){
    const result=await collect(source,session,300);
    assert.equal(result.status,'complete');assert.equal(result.header.id,id);
    assert.deepEqual(result.records.map(r=>r.record),rows);
    assert.deepEqual(result.records.map(r=>r.origin),['session-metadata','user-role-candidate','user-event','compaction','rollback','user-event']);
    const ref=result.records[1].ref;
    assert.deepEqual((await source.resolve(ref,{maxBytes:300})).record.record,user);
  }
});
test('DSH current and historical filename candidates preserve origin and inherited context',async t=>{
  const {source,put}=await fixture(t,'dsh');
  const rows=[
    {type:'session',version:4,id,cwd:'/fixture',seedLength:1,parentSession:'parent'},
    {type:'user/message',seq:0,data:{source:{kind:'user'},content:[{type:'text',text:'old'}]}},
    {type:'user/message',seq:1,data:{source:{kind:'user'},content:[{type:'text',text:'new'}]}},
    {type:'user/message',seq:2,data:{source:{kind:'carry-step'},content:[]}},
    {type:'compaction/summary',seq:3,data:{text:'summary'}},
    {type:'plugin:carry/memory-run',seq:4,ignorable:true,data:{}},
    {type:'unknown-event',seq:5,data:{value:'keep'}},
  ];
  for(const version of [null,1]){
    const body=Buffer.concat([{...rows[0],version:version??0},...rows.slice(1)].map(line));
    const split=body.indexOf(Buffer.from('new'))+1;
    await put('project/'+(version??0)+'/session'+(version?'.v'+version:'')+'.jsonl.zstd',
      Buffer.concat([frame(body.subarray(0,split)),frame(body.subarray(split))]));
  }
  const {sessions}=await source.discover();assert.equal(sessions.length,2);
  for(const session of sessions){
    const result=await collect(source,session,170);
    assert.equal(result.status,'complete');assert.equal(result.header.id,id);
    assert.deepEqual(result.records.slice(1).map(r=>r.record),rows.slice(1));
    assert.deepEqual(result.records.map(r=>r.origin),['session-metadata','inherited-history','user-candidate','injected-or-agent-input','compaction','maintenance-marker','other-record']);
    assert.equal((await source.resolve(result.records[2].ref,{maxBytes:170})).record.id,1);
  }
});
test('DSH torn compressed frame leaves safe continuation for append',async t=>{
  const {source,put}=await fixture(t,'dsh');
  const head=frame(line({type:'session',version:4,isSeeded:false,id}));
  const message={type:'user/message',seq:0,data:{source:{kind:'user'},content:[{type:'text',text:'new'}]}};
  const tail=frame(line(message));
  const path=await put('project/session/session.v4.jsonl.zstd',Buffer.concat([head,tail.subarray(0,-3)]));
  const {sessions:[session]}=await source.discover();
  const a=await source.read(session,{maxBytes:4096});
  assert.equal(a.status,'incomplete-frame');assert.equal(a.records.length,1);
  await appendFile(path,tail.subarray(-3));
  const {sessions:[updated]}=await source.discover();
  const b=await source.read(updated,{position:a.next,maxBytes:4096});
  assert.equal(b.status,'complete');assert.deepEqual(b.records.map(r=>r.record),[message]);
});
test('Codex filename identity is checked against header',async t=>{
  const {source,put}=await fixture(t,'codex');
  await put('sessions/rollout-x-'+id+'.jsonl',line({...codexHeader,payload:{id:'different'}}));
  const {sessions:[session]}=await source.discover();
  await assert.rejects(source.read(session,{maxBytes:4096}),/identity mismatch/);
});
