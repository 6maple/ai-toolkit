import test from 'node:test';
import assert from 'node:assert/strict';
import {createCarryJobs} from '../src/background.mts';
import {readCarryEntries,publishCarryView} from '../src/carry-view.mts';
import {canContinue,canCancel,statusLabel} from '../src/client/product-view.mjs';
import {makeJobsStub} from './host-stub.mjs';

test('explicit stop retains actual partial result and permits a new run of the same task',async()=>{
  const events=[];
  const session={id:'owner',snapshotEvents:()=>events.slice()};
  const append=(s,type,data)=>{assert.equal(s,session);const seq=events.length;events.push({type,data,seq,time:seq+1,ignorable:type.startsWith('plugin:')});return seq;};
  const taskIds={cognition:'cognition',execution:'execution'};
  const command={parent:{session},sessionId:'owner',commandId:'one',commandSeq:0,rawInput:'fixture work',taskIds,signal:new AbortController().signal};
  append(session,'command/run',{commandId:'one',name:'carry',args:command.rawInput,source:{kind:'user'}});
  publishCarryView(command,{kind:'input',rawInput:command.rawInput,content:[],request:{seq:0,taskIds}},append);
  const source={childSessionId:taskIds.execution,turn:3,assistantEventSeq:20};
  publishCarryView(command,{kind:'work-result',result:{text:'real partial result',source}},append);
  const native=makeJobsStub();
  native.kill=(id,owner,reason)=>{
    const job=native.records.get(id);assert.equal(job.owner,owner);assert.equal(reason,'carry-stop');job.cancel(reason);return 'requested';
  };
  const started=Promise.withResolvers();
  let runs=0,flushes=0;
  const jobs=createCarryJobs(native,async c=>{
    assert.deepEqual(c.taskIds,taskIds);
    if(++runs===1){started.resolve();await new Promise((_,reject)=>c.signal.addEventListener('abort',()=>reject(c.signal.reason),{once:true}));}
    return {status:'completed',text:'final result',source};
  },new AbortController().signal,append,async()=>{flushes++;return true;});
  assert.equal(jobs.submit(command).kind,'success');await started.promise;
  assert.equal(jobs.stop('another-owner','one').kind,'error');
  assert.equal(jobs.stop('owner','one').kind,'success');
  await jobs.drain();
  let entry=readCarryEntries(events).one;
  assert.equal(entry.status,'stopped');assert.equal(statusLabel(entry),'已停止');
  assert.equal(entry.workResult.text,'real partial result');
  assert.equal(canContinue(entry),true);assert.equal(canCancel(entry),true);
  assert.ok(flushes>0);
  assert.equal(jobs.submit(command).kind,'success');await jobs.drain();
  entry=readCarryEntries(events).one;
  assert.equal(entry.status,'completed');assert.equal(entry.text,'final result');
  assert.equal(runs,2);assert.deepEqual(entry.request.taskIds,taskIds);
});
