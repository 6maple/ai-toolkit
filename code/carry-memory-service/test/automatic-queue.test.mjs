import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, appendFile, readFile, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openService } from '../src/service.mjs';
import { openMemoryQueue } from '../../dsh-plugin-carry/src/memory-queue.mts';
import { createClaudeSource } from '../src/sources/claude-source.mjs';
import { resolveMemoryScope } from '../../dsh-plugin-carry/src/memory-store.mts';

async function fixture(t){
  const root=await mkdtemp(join(tmpdir(),'carry-auto-fixture-'));
  t.after(()=>rm(root,{recursive:true,force:true,maxRetries:4,retryDelay:100}));
  const history=join(root,'history'), workspace=join(root,'workspace'), memory=join(root,'memory');
  await mkdir(join(history,'project'),{recursive:true});await mkdir(workspace);
  const sessionId='11111111-1111-4111-8111-111111111111';
  const source=JSON.stringify(['claude-code','fixture',sessionId]);
  const rows=[
    {type:'user',uuid:'u1',sessionId,cwd:workspace,message:{role:'user',content:'fixture original requirement'}},
    {type:'user',uuid:'s1',sessionId,isCompactSummary:true,message:{role:'user',content:'summary'}},
  ];
  const file=join(history,'project',sessionId+'.jsonl');
  await writeFile(file,rows.map(r=>JSON.stringify(r)+'\n').join(''));
  const reader=await createClaudeSource({root:history,instanceId:'fixture'});
  const {sessions:[session]}=await reader.discover();
  const page=await reader.read(session,{maxBytes:4096});
  const batch={source,host:'claude-code',workspace,from:0,
    next:{seq:0,offset:page.next.byte,size:page.next.size,mtimeMs:page.next.mtimeMs},records:page.records};
  async function inspect(){
    const db=new DatabaseSync(join(memory,'maintenance.sqlite'),{readOnly:true});
    try{return {
      requests:db.prepare('SELECT * FROM requests ORDER BY seq').all(),
      progress:db.prepare('SELECT * FROM progress').all(),
    }}finally{db.close()}
  }
  async function target(){
    const scope=await resolveMemoryScope(workspace,memory);
    return join(scope.project.directory,'MEMORY.md');
  }
  return {memory,batch,source,rows,inspect,target,file,reader,session,page};
}
test('automatic original material is published and settled without accepted history copy',async t=>{
  const f=await fixture(t);let calls=0;
  const service=await openService(f.memory,{async run({scope,materialsPath,record}){
    calls++;
    const input=JSON.parse(await readFile(materialsPath,'utf8'));
    assert.equal(record.kind,'automatic');assert.match(input.sourceType,/original session/);
    assert.deepEqual(input.records.map(r=>r.record),f.rows);
    await writeFile(join(scope.project.directory,'MEMORY.md'),'verified fixture');
    return {session:'fixture-maintenance',report:'verified'};
  }});
  try{
    assert.equal((await service.cycle({selected:[f.batch]})).completed,1);
    assert.equal((await service.cycle({selected:[f.batch]})).completed,1);
  }finally{service.close()}
  assert.equal(calls,1);
  assert.equal(await readFile(await f.target(),'utf8'),'verified fixture');
  const {requests,progress}=await f.inspect();
  assert.equal(requests.length,1);assert.equal(requests[0].batch,null);
  assert.deepEqual(JSON.parse(progress[0].positions)[f.source],f.batch.next);
  await assert.rejects(readdir(join(f.memory,'accepted')),/ENOENT/);
});
test('automatic failure keeps frozen batch and does not advance, then retries',async t=>{
  const f=await fixture(t);
  let service=await openService(f.memory,{async run({scope}){
    await writeFile(join(scope.project.directory,'MEMORY.md'),'partial');
    throw Error('fixture failure');
  }});
  try{assert.equal((await service.cycle({selected:[f.batch]})).failed,1)}finally{service.close()}
  let state=await f.inspect();
  assert.equal(state.progress.length,0);assert.ok(state.requests[0].batch);
  await assert.rejects(readFile(await f.target(),'utf8'),/ENOENT/);
  service=await openService(f.memory,{async run({record,materialsPath}){
    assert.deepEqual(JSON.parse(await readFile(materialsPath,'utf8')).records,f.batch.records);
    assert.equal(record.kind,'automatic');
    return {session:'fixture-no-change',report:'verified no changes'};
  }});
  try{assert.equal((await service.cycle({selected:[f.batch]})).completed,1)}finally{service.close()}
  state=await f.inspect();assert.equal(state.requests.length,1);
  assert.equal(state.requests[0].batch,null);
  assert.deepEqual(JSON.parse(state.progress[0].positions)[f.source],f.batch.next);
});
test('automatic interrupted publication resumes without another maintenance run',async t=>{
  const f=await fixture(t);
  let service=await openService(f.memory,{async run({scope}){
    await writeFile(join(scope.project.directory,'MEMORY.md'),'core');
    await writeFile(join(scope.project.directory,'topics','topic.md'),'topic');
    return {session:'fixture-publish',report:'verified'};
  },async afterFile(){throw Error('fixture interruption')}});
  try{await assert.rejects(service.cycle({selected:[f.batch]}),/fixture interruption/)}finally{service.close()}
  let state=await f.inspect();assert.equal(state.progress.length,0);assert.ok(state.requests[0].batch);
  service=await openService(f.memory,{async run(){throw Error('must not run again')}});
  try{assert.equal((await service.cycle()).completed,1)}finally{service.close()}
  state=await f.inspect();assert.equal(state.requests[0].batch,null);
  assert.deepEqual(JSON.parse(state.progress[0].positions)[f.source],f.batch.next);
  assert.equal(await readFile(await f.target(),'utf8'),'core');
  assert.deepEqual(await readdir(join(f.memory,'publications')),[]);
});
test('automatic normal append advances the same source to a second position',async t=>{
  const f=await fixture(t);let calls=0;
  const service=await openService(f.memory,{async run({materialsPath}){
    const input=JSON.parse(await readFile(materialsPath,'utf8'));
    assert.deepEqual(input.records.map(r=>r.id),calls++===0?['u1','s1']:['u2']);
    return {session:'fixture-'+calls,report:'verified no changes'};
  }});
  let next;
  try{
    assert.equal((await service.cycle({selected:[f.batch]})).completed,1);
    const newRow={type:'user',uuid:'u2',sessionId:f.session.sessionId,message:{role:'user',content:'new requirement'}};
    await appendFile(f.file,JSON.stringify(newRow)+'\n');
    const {sessions:[session]}=await f.reader.discover();
    const page=await f.reader.read(session,{position:f.page.next,maxBytes:4096});
    next={seq:0,offset:page.next.byte,size:page.next.size,mtimeMs:page.next.mtimeMs};
    const second={...f.batch,from:f.batch.next.offset,next,records:page.records};
    assert.equal((await service.cycle({selected:[second]})).completed,2);
  }finally{service.close()}
  assert.equal(calls,2);
  const state=await f.inspect();
  assert.equal(state.progress.length,1);
  assert.deepEqual(JSON.parse(state.progress[0].positions)[f.source],next);
  assert.ok(state.requests.every(r=>r.batch===null));
});
test('automatic same position with changed metadata requires reconciliation',async t=>{
  const f=await fixture(t);let calls=0;
  const service=await openService(f.memory,{async run(){
    calls++;return {session:'fixture',report:'verified no changes'};
  }});
  try{
    await service.cycle({selected:[f.batch]});
    const changed={...f.batch,next:{...f.batch.next,mtimeMs:f.batch.next.mtimeMs+10000}};
    await assert.rejects(service.cycle({selected:[changed]}),/rescan required/);
  }finally{service.close()}
  const state=await f.inspect();assert.equal(calls,1);assert.equal(state.requests.length,1);
  assert.deepEqual(JSON.parse(state.progress[0].positions)[f.source],f.batch.next);
});

test('existing native requests and progress prevent an unsafe independent takeover',async t=>{
 const f=await fixture(t);
 const q=openMemoryQueue(f.memory);const r=q.enqueue('legacy-owner');q.start(r.id);q.close();
 await assert.rejects(openService(f.memory,{async run(){assert.fail('must not execute')}}),/Legacy native memory requests/);
 const db=new DatabaseSync(join(f.memory,'maintenance.sqlite'));
 try{assert.equal(db.prepare('SELECT state FROM requests WHERE id=?').get(r.id).state,'running');db.prepare("UPDATE requests SET state='completed' WHERE id=?").run(r.id);db.prepare('INSERT INTO progress(owner,positions,finishedAt) VALUES(?,?,?)').run('legacy-owner','{}',Date.now());}finally{db.close()}
 await assert.rejects(openService(f.memory,{async run(){assert.fail('must not execute')}}),/Legacy progress/);
});
