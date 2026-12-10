import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openService} from '../src/service.mjs';
import {openMemoryQueue} from '../../dsh-plugin-carry/src/memory-queue.mts';
import {DatabaseSync} from 'node:sqlite';
import {nativeSubmissionId,nativeSubmissionStatus,submitNativeMemory} from '../../carry-memory-cli/src/native-submission.mjs';
import {runCli} from '../../carry-memory-cli/src/cli.mjs';
import {publishSubmission} from '../../carry-memory-cli/src/inbox.mjs';
import {createNativeExplicitIngress} from '../../dsh-plugin-carry/src/memory-native-submission.mts';
import {submitPiNativeMemory} from '../../pi-plugin-carry/native-submission.ts';

async function fixture(t){
  const root=await mkdtemp(join(tmpdir(),'carry-native-submit-'));
  t.after(()=>rm(root,{recursive:true,force:true,maxRetries:4,retryDelay:100}));
  const memory=join(root,'memory'),workspace=join(root,'project');
  await mkdir(workspace);
  return {root,memory,workspace};
}
const image={type:'image',mimeType:'image/png',data:'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAALUlEQVR4nGNUTtnCQEvARFPTRy0YtWDUglELRi0YtWDUglELRi0YtWDUAioCAHlpAXvMkoo7AAAAAElFTkSuQmCC'};
function dsh(f,{flush=true,readImage=true}={}){
  const id='root-session',events=[
    {seq:0,time:1,type:'user/message',data:{id:'u0',source:{kind:'user'},content:[{type:'text',text:'original requirement'}]}},
    {seq:1,time:2,type:'assistant/message',data:{turn:1,step:1,message:{content:[{type:'text',text:'previous response'}]}}},
    {seq:2,time:3,type:'user/message',data:{id:'u2',source:{kind:'user'},content:[{type:'text',text:'remember this'},{type:'image',attachment:{attachmentId:'fixture'}}]}},
    {seq:3,time:4,type:'user/message',data:{id:'u3',source:{kind:'user'},content:[{type:'text',text:'later exchange'}]}},
  ];
  const agent={id,session:{header:{id,cwd:f.workspace},inheritedEventCount:0,snapshotEvents:()=>events}};
  const ctx={agents:new Map([[id,agent]]),sessions:{async flush(){return flush}}};
  return {agent,events,ingress:createNativeExplicitIngress(ctx,f.memory,new AbortController().signal,
    readImage?async ref=>{assert.equal(ref.attachmentId,'fixture');return {data:Buffer.from(image.data,'base64'),ref:{mediaType:image.mimeType}}}:undefined)};
}
test('DSH explicit host ingress publishes durable source, preceding exchange and verified image while service owns queue',async t=>{
  const f=await fixture(t),{agent,ingress}=dsh(f);let calls=0;
  const service=await openService(f.memory,{async run({record,materialsPath}){
    calls++;
    const text=await readFile(materialsPath,'utf8');
    assert.equal(record.text,'remember this');
    assert.equal(record.native.sourceKey,JSON.stringify(['dsh',agent.id,2]));
    assert.deepEqual(record.native.images,[image]);
    assert.match(text,/original requirement/);assert.match(text,/previous response/);assert.match(text,/remember this/);
    assert.doesNotMatch(text,/later exchange/);
    assert.match(text,/original-event-1.txt/);
    const prior=JSON.parse(await readFile(join(materialsPath,'..','original-event-1.txt'),'utf8'));
    assert.equal(prior.data.message.content[0].text,'previous response');
    return {session:'fixture',report:'verified'};
  }});
  try{
    const request=await ingress.submitExplicit(agent,JSON.stringify([agent.id,2]),'remember this');
    assert.equal(request.state,'pending');
    assert.equal(ingress.explicitRequest(agent.id,2).id,request.id);
    assert.equal((await service.cycle()).completed,1);
    assert.equal(ingress.explicitRequest(agent.id,2).state,'completed');
    await assert.rejects(readFile(join(f.memory,'accepted',request.id+'.json')),/ENOENT/);
    assert.equal((await ingress.submitExplicit(agent,JSON.stringify([agent.id,2]),'remember this')).id,request.id);
    assert.equal((await service.cycle()).completed,1);assert.equal(calls,1);
    let out='';
    assert.equal(await runCli(['status',request.id,'--brain-root',f.memory,'--json'],{stdout:{write:t=>out+=t}}),0);
    assert.equal(JSON.parse(out).state,'completed');
  }finally{service.close()}
});
test('DSH explicit host ingress rejects false source, failed flush, inherited messages and unavailable media',async t=>{
  const f=await fixture(t);
  for(const [options,key,text,re] of [
    [{},'["root-session",2]','wrong',/Invalid original/],
    [{flush:false},'["root-session",2]','remember this',/not durably/],
    [{readImage:false},'["root-session",2]','remember this',/cannot be obtained/],
    [{},'["another",2]','remember this',/Invalid original/],
  ]){
    const {agent,ingress}=dsh(f,options);
    await assert.rejects(ingress.submitExplicit(agent,key,text),re);
  }
  const {agent,ingress}=dsh(f);agent.session.inheritedEventCount=3;
  await assert.rejects(ingress.submitExplicit(agent,'["root-session",2]','remember this'),/Invalid original/);
  await assert.rejects(readdir(join(f.memory,'submissions')),/ENOENT/);
});
test('Pi native source preserves preceding exchange, clarifications and images with stable receipt',async t=>{
  const f=await fixture(t),material={source:{owner:'pi-owner',id:'u1',cwd:f.workspace,text:'remember it',images:[image]},
    preceding:'previous Pi exchange',answers:[{question:'which one',answer:'the project one'}]};
  const requests=await Promise.all(Array.from({length:5},()=>submitPiNativeMemory(f.memory,material,'remember it')));
  assert.equal(new Set(requests.map(r=>r.id)).size,1);
  assert.equal((await readdir(join(f.memory,'submissions'))).filter(n=>n.endsWith('.json')).length,1);
  const original=JSON.parse(await readFile(join(f.memory,'submissions',requests[0].id+'.json'),'utf8'));
  let calls=0;
  const service=await openService(f.memory,{async run({record,materialsPath}){
    calls++;assert.deepEqual(record.native.images,[image]);
    const text=await readFile(materialsPath,'utf8');
    assert.match(text,/previous Pi exchange/);assert.match(text,/the project one/);
    return {session:'fixture',report:'verified'};
  }});
  try{
    assert.equal((await service.cycle()).completed,1);
    const again=await submitPiNativeMemory(f.memory,material,'remember it');
    assert.equal(again.state,'completed');assert.equal(again.id,requests[0].id);
    await publishSubmission(f.memory,original); // late duplicate after completed payload cleanup
    await assert.rejects(submitNativeMemory(f.memory,{host:'pi',sourceKey:JSON.stringify(['pi','pi-owner','u1']),
      cwd:f.workspace,text:'different',material:'another'}),/Conflicting/);
    assert.equal((await service.cycle()).completed,1);assert.equal(calls,1);
  }finally{service.close()}
});
test('native source failure is visible and retries first frozen material without a second admission',async t=>{
  const f=await fixture(t),sourceKey=JSON.stringify(['pi','owner','message']);
  const input={host:'pi',sourceKey,cwd:f.workspace,text:'request',material:'first preceding exchange'};
  const request=await submitNativeMemory(f.memory,input);
  let service=await openService(f.memory,{async run(){throw Error('fixture failure')}});
  try{assert.equal((await service.cycle()).failed,1)}finally{service.close()}
  assert.equal(nativeSubmissionStatus(f.memory,sourceKey).state,'failed');
  assert.equal((await submitNativeMemory(f.memory,{...input,material:'changed surrounding context'})).id,request.id);
  service=await openService(f.memory,{async run({record}){
    assert.equal(record.native.material,input.material);return {session:'fixture',report:'verified'};
  }});
  try{assert.equal((await service.cycle({retry:request.id})).completed,1)}finally{service.close()}
  assert.equal(nativeSubmissionStatus(f.memory,sourceKey).state,'completed');
  await assert.rejects(readFile(join(f.memory,'accepted',request.id+'.json')),/ENOENT/);
});

test('native publication interruption recovers before discarding evidence; completed replay remains deduplicated',async t=>{
  const f=await fixture(t),sourceKey=JSON.stringify(['pi','owner','recover']);
  const input={host:'pi',sourceKey,cwd:f.workspace,text:'request',material:'original evidence'};
  const request=await submitNativeMemory(f.memory,input);
  let runs=0;
  let service=await openService(f.memory,{async run({scope}){
    runs++;await writeFile(join(scope.project.directory,'MEMORY.md'),'first');
    await writeFile(join(scope.project.directory,'topics','detail.md'),'second');
    return {session:'fixture',report:'verified'};
  },async afterFile(){throw Error('fixture publication interruption')}});
  try{await assert.rejects(service.cycle(),/publication interruption/)}finally{service.close()}
  assert.ok(await readFile(join(f.memory,'accepted',request.id+'.json')));
  service=await openService(f.memory,{async run(){throw Error('must not repeat')}});
  try{
    assert.equal((await service.cycle()).completed,1);
    assert.equal((await submitNativeMemory(f.memory,input)).state,'completed');
    assert.equal(runs,1);
    await assert.rejects(readFile(join(f.memory,'accepted',request.id+'.json')),/ENOENT/);
  }finally{service.close()}
});

test('ownership transition refuses unfinished legacy requests without deleting them',async t=>{
  const f=await fixture(t);const q=openMemoryQueue(f.memory);
  const request=q.enqueue('old-dsh-session',{key:JSON.stringify(['old-dsh-session',2]),text:'old native request'});
  q.enable('old-dsh-session');q.close();
  await assert.rejects(openService(f.memory,{async run(){throw Error('must not execute')}}),/Legacy native memory requests/);
  const db=new DatabaseSync(join(f.memory,'maintenance.sqlite'),{readOnly:true});
  try{assert.equal(db.prepare('SELECT state FROM requests WHERE id=?').get(request.id).state,'pending');
    assert.equal(db.prepare('SELECT count(*) AS n FROM enabled').get().n,1);
  }finally{db.close()}
});

test('notes preserve original user evidence separately and have independent stable identities',async t=>{
 const f=await fixture(t),{agent,ingress}=dsh(f),seen=[];
 const service=await openService(f.memory,{async run({record,materialsPath}){
  const body=await readFile(materialsPath,'utf8');
  assert.equal(record.native.originalText,'remember this');
  if(record.kind==='note'){
   assert.match(body,/Assistant observation:/);
   assert.match(body,/Original user message:\nremember this/);
   assert.match(body,new RegExp(record.text));
  }else assert.doesNotMatch(body,/Assistant observation:/);
  assert.equal(service.automaticStates().size,0);
  seen.push(record.kind);
  return {session:'fixture',report:'verified'};
 }});
 try{
  const key=JSON.stringify([agent.id,2]);
  const explicit=await ingress.submitExplicit(agent,key,'remember this');
  const a=await ingress.submitExplicit(agent,key,'remember this','verified lesson one');
  const b=await ingress.submitExplicit(agent,key,'remember this','verified lesson two');
  assert.equal(new Set([explicit.id,a.id,b.id]).size,3);
  assert.equal((await ingress.submitExplicit(agent,key,'remember this','verified lesson one')).id,a.id);
  assert.equal((await service.cycle()).completed,3);
  assert.equal((await ingress.submitExplicit(agent,key,'remember this','verified lesson one')).state,'completed');
  assert.equal(seen.filter(x=>x==='note').length,2);
  assert.equal(seen.filter(x=>x==='explicit').length,1);
 }finally{service.close()}
});
test('Pi note preserves the real source text, preceding exchange and answers',async t=>{
 const f=await fixture(t),material={source:{owner:'pi-owner',id:'note',cwd:f.workspace,text:'actual request',images:[image]},preceding:'prior exchange',answers:[{question:'which',answer:'the project one'}]};
 const r=await submitPiNativeMemory(f.memory,material,'actual request','observed fact');
 const record=JSON.parse(await readFile(join(f.memory,'submissions',r.id+'.json'),'utf8'));
 assert.equal(record.kind,'note');assert.equal(record.text,'observed fact');assert.equal(record.native.originalText,'actual request');
 assert.match(record.native.material,/prior exchange/);assert.match(record.native.material,/the project one/);
 assert.deepEqual(record.native.images,[image]);
 assert.throws(()=>submitPiNativeMemory(f.memory,material,'not the original','observed fact'),/does not match/);
});
