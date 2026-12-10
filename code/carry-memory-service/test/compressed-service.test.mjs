import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm} from 'node:fs/promises';
import {join,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {zstdCompressSync} from 'node:zlib';
import {openService} from '../src/service.mjs';
import {createRolloutSource} from '../src/sources/rollout-source.mjs';
import {DatabaseSync} from 'node:sqlite';
import {materialHeading} from '../src/material-text.mjs';
function original(text){if(!text.startsWith(materialHeading+'\n'))return text;return text.split('\n').slice(1).reduce((out,line)=>out+(line[0]==='='&&out?'\n':'')+line.slice(1),'');}
const id='11111111-1111-4111-8111-111111111111';
const line=r=>Buffer.from(JSON.stringify(r)+'\n');
for(const host of ['codex','dsh']){
 test(host+' compressed logical position can settle in existing queue',async t=>{
  const root=await mkdtemp(join(tmpdir(),'carry-compressed-service-'));
  t.after(()=>rm(root,{recursive:true,force:true,maxRetries:4,retryDelay:100}));
  const history=join(root,'history'),workspace=join(root,'workspace'),memory=join(root,'memory');
  await mkdir(workspace);await mkdir(history);
  const rows=host==='codex'?
    [{type:'session_meta',payload:{id,cwd:workspace}},
     {type:'event_msg',payload:{type:'user_message',message:'fixture '.repeat(300)}}]:
    [{type:'session',version:4,isSeeded:false,id,cwd:workspace},
     {type:'user/message',seq:0,data:{source:{kind:'user'},content:[{type:'text',text:'fixture '.repeat(300)}]}}];
  const file=join(history,host==='codex'?'archived_sessions/rollout-x-'+id+'.jsonl.zst':'project/session/session.v4.jsonl.zstd');
  await mkdir(dirname(file),{recursive:true});
  await writeFile(file,zstdCompressSync(Buffer.concat(rows.map(line))));
  const reader=await createRolloutSource({host,root:history,instanceId:'fixture'});
  const {sessions:[session]}=await reader.discover();
  const page=await reader.read(session,{maxBytes:8192});
  assert.equal(page.status,'complete');
  assert.ok(page.next.byte>session.bytes);
  const source=JSON.stringify([host,'fixture',page.header.id]);
  const next={...page.next,seq:0,offset:page.next.byte};
  let calls=0;
  const service=await openService(memory,{async run({scope,materialsPath}){
    calls++;const input=JSON.parse(original(await readFile(materialsPath,'utf8')));
    assert.deepEqual(input.records.map(r=>r.record),rows);
    await writeFile(join(scope.project.directory,'MEMORY.md'),'fixture');
    return {session:'fixture',report:'verified'};
  }});
  try{
    const batch={source,host,workspace,from:0,next,records:page.records};
    assert.equal((await service.cycle({selected:[batch]})).completed,1);
  }finally{service.close()}
  assert.equal(calls,1);
  const db=new DatabaseSync(join(memory,'maintenance.sqlite'),{readOnly:true});
  try{
    const progress=db.prepare('SELECT positions FROM progress').get();
    assert.deepEqual(JSON.parse(progress.positions)[source],next);
    assert.equal(db.prepare('SELECT batch FROM requests').get().batch,null);
  }finally{db.close()}
 });
}