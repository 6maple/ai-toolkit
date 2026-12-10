import test from 'node:test';
import assert from 'node:assert/strict';
import {scanDaily,dailyMinimum,dailyMaximum} from '../src/daily-scan.mjs';
const MiB=1024*1024;
const now=new Date(2026,11,9,23);
const date=n=>new Date(2026,11,n,12).getTime();
const calls=[];
function candidate(name,day,mib,opts={}){
  const bytes=mib*MiB;
  const session={locator:name+'.jsonl',bytes,mtimeMs:date(day),...opts.session};
  const position=opts.position;
  const reader={async read(s,{position,maxBytes}){
    calls.push({name,maxBytes});
    if(opts.fail)throw Error('fixture unreadable');
    const start=position?.byte??0;
    const end=Math.min(bytes,start+maxBytes);
    return {records:[{range:{start,end},record:{name}}],
      next:{byte:end,size:session.bytes,mtimeMs:session.mtimeMs},
      status:end===bytes?'complete':'more'};
  }};
  return {reader,session,position,settledComplete:opts.settledComplete};
}
test('today 18 MiB then yesterday 8 MiB: whole sessions, stop at 26',async()=>{
  calls.length=0;
  const r=await scanDaily({now,candidates:[candidate('older',7,12),candidate('yesterday',8,8),candidate('today',9,18)]});
  assert.equal(r.scannedBytes,26*MiB);
  assert.deepEqual(calls.map(c=>c.name),['today','yesterday']);
  assert.ok(r.pages.every(p=>p.page.status==='complete'));
});
test('23 MiB is sufficient; do not read the next 15 MiB session',async()=>{
  calls.length=0;
  const r=await scanDaily({now,candidates:[candidate('today',9,23),candidate('yesterday',8,15)]});
  assert.equal(r.scannedBytes,23*MiB);assert.equal(calls.length,1);
});
test('40 MiB source splits at available boundary and continues next day',async()=>{
  calls.length=0;
  const c=candidate('large',9,40);
  const a=await scanDaily({now,candidates:[c]});
  assert.equal(a.scannedBytes,dailyMaximum);assert.equal(a.pages[0].page.status,'more');
  const b=await scanDaily({now:new Date(2026,11,10,23),candidates:[
    {...c,position:a.pages[0].page.next},candidate('older',8,10)]});
  assert.equal(b.pages[0].candidate.position.byte,dailyMaximum);
  assert.equal(b.scannedBytes,dailyMinimum);
});
test('prefer a whole fitting same-day source rather than splitting a larger one',async()=>{
  calls.length=0;
  const r=await scanDaily({now,candidates:[candidate('large',9,40),candidate('small',9,21),candidate('yesterday',8,20)]});
  assert.equal(r.scannedBytes,21*MiB);assert.deepEqual(calls.map(c=>c.name),['small']);
});
test('skip unchanged settled sessions, resume unchanged partial, respect history start',async()=>{
  calls.length=0;
  const a=candidate('settled',9,30,{settledComplete:true,position:{byte:30*MiB,size:30*MiB,mtimeMs:date(9)}});
  const b=candidate('partial',8,30,{position:{byte:20*MiB,size:30*MiB,mtimeMs:date(8)}});
  const r=await scanDaily({now,since:'2026-12-07',candidates:[a,b,candidate('old',6,20)]});
  assert.equal(r.scannedBytes,10*MiB);assert.equal(r.reachedMinimum,false);
  assert.deepEqual(calls.map(c=>c.name),['partial']);
});
test('resume same-day allowance and report unreadable source without skipping older independent material',async()=>{
  calls.length=0;
  const r=await scanDaily({now,alreadyScanned:18*MiB,candidates:[candidate('bad',9,3,{fail:true}),candidate('yesterday',8,8)]});
  assert.equal(r.scannedBytes,26*MiB);
  assert.equal(r.issues[0].reason,'fixture unreadable');
  assert.equal(calls[0].maxBytes,12*MiB);
  assert.equal(calls[1].maxBytes,12*MiB);
});
test('compressed estimate uses decoded range, not tiny physical file size',async()=>{
  calls.length=0;
  const c=candidate('compressed',9,24,{session:{locator:'archive.jsonl.zst',bytes:80}});
  const r=await scanDaily({now,candidates:[c]});
  assert.equal(r.scannedBytes,24*MiB);assert.equal(r.pages[0].page.status,'complete');
});
import {mkdtemp,mkdir,writeFile,utimes,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {zstdCompressSync} from 'node:zlib';
import {DatabaseSync} from 'node:sqlite';
import {createClaudeSource} from '../src/sources/claude-source.mjs';
import {createRolloutSource} from '../src/sources/rollout-source.mjs';
import {openService} from '../src/service.mjs';

test('three real source adapters feed the daily scanner and existing service in date order',async t=>{
  const root=await mkdtemp(join(tmpdir(),'carry-daily-combination-'));
  t.after(()=>rm(root,{recursive:true,force:true,maxRetries:4,retryDelay:100}));
  const workspace=join(root,'workspace'), memory=join(root,'memory');
  await mkdir(workspace);
  const sessionId='11111111-1111-4111-8111-111111111111';
  const definitions=[
    {host:'claude-code',day:9,path:'project/'+sessionId+'.jsonl',records:[
      {type:'user',uuid:'u1',sessionId,cwd:workspace,timestamp:'2026-12-09T00:00:00Z',message:{role:'user',content:'actual Claude user exchange'}},
      {type:'user',uuid:'s1',sessionId,isCompactSummary:true,message:{role:'user',content:'summary'}}]},
    {host:'codex',day:8,path:'archived_sessions/rollout-x-'+sessionId+'.jsonl.zst',records:[
      {type:'session_meta',payload:{id:sessionId,cwd:workspace}},
      {type:'event_msg',payload:{type:'user_message',message:'actual Codex user exchange'}}]},
    {host:'dsh',day:7,path:'project/session/session.v4.jsonl.zstd',records:[
      {type:'session',version:4,isSeeded:false,id:sessionId,cwd:workspace},
      {type:'user/message',seq:0,data:{source:{kind:'user'},content:[{type:'text',text:'actual DSH user exchange'}]}}]},
  ];
  const candidates=[];
  let logicalBytes=0;
  for(const d of definitions){
    const history=join(root,d.host), file=join(history,d.path);
    const raw=Buffer.from(d.records.map(r=>JSON.stringify(r)+'\n').join(''));
    logicalBytes+=raw.length;
    await mkdir(dirname(file),{recursive:true});
    await writeFile(file,d.host==='claude-code'?raw:zstdCompressSync(raw));
    const m=new Date(2026,11,d.day,12);
    await utimes(file,m,m);
    const reader=d.host==='claude-code'?
      await createClaudeSource({root:history,instanceId:'fixture'}):
      await createRolloutSource({host:d.host,root:history,instanceId:'fixture'});
    const {sessions}=await reader.discover();
    assert.equal(sessions.length,1);
    candidates.push({reader,session:sessions[0],host:d.host});
  }
  const scan=await scanDaily({now,candidates:candidates.reverse()});
  assert.equal(scan.scannedBytes,logicalBytes);
  assert.equal(scan.reachedMinimum,false);
  assert.equal(scan.issues.length,0);
  assert.deepEqual(scan.pages.map(x=>x.candidate.host),definitions.map(d=>d.host));
  const selected=scan.pages.map(({candidate,page})=>({
    // This mapping is for the combination fixture, not a production source
    // registry or workspace policy. Its identity is from the native header.
    source:JSON.stringify([candidate.host,'fixture',page.header?.id??page.records[0].sessionId]),
    host:candidate.host,workspace,from:0,next:{...page.next,seq:0,offset:page.next.byte},records:page.records,
  }));
  const seen=[];
  const service=await openService(memory,{async run({materialsPath}){
    const m=JSON.parse(await readFile(materialsPath,'utf8'));
    assert.deepEqual(m.records.map(r=>r.record),definitions[seen.length].records);
    seen.push(m.host);
    return {session:'fixture-'+m.host,report:'verified no changes'};
  }});
  try{
    assert.equal((await service.cycle({selected})).completed,3);
  }finally{service.close()}
  assert.deepEqual(seen,definitions.map(d=>d.host));
  const db=new DatabaseSync(join(memory,'maintenance.sqlite'),{readOnly:true});
  try{
    assert.equal(db.prepare('SELECT count(*) n FROM progress').get().n,3);
    assert.equal(db.prepare('SELECT count(*) n FROM requests WHERE batch IS NOT NULL').get().n,0);
  }finally{db.close()}
});