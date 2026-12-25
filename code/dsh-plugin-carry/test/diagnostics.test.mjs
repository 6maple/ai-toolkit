import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {clearSessionMetrics,createDiagnostics,readSessionMetrics,recordAgentOptions,traceWriter,traceSessionEvent} from '../src/diagnostics.mts';

test('diagnostics correlates session, tool failures and actual record sequence without copying bodies',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'carry-trace-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,'diagnostics.jsonl');
  const trace=createDiagnostics(file,message=>assert.fail(message));
  const session={id:'root',header:{parentSession:'parent',agentPreset:'carry-standard',cwd:dir}};
  const writer=traceWriter(()=>7,trace);
  assert.equal(writer(session,'plugin:carry/view',{kind:'task',commandId:'c',task:{id:'child',role:'execution',phase:'执行'},text:'private body'}),7);
  traceSessionEvent(trace,session,{seq:9,time:1,type:'tool/result',data:{turn:3,step:2,message:{toolCallId:'call',isError:true,content:[{type:'text',text:'private tool content'}]},error:{code:'FAILED',message:'failure'}}});
  traceSessionEvent(trace,session,{seq:10,time:2,type:'command/done',data:{commandId:'c',kind:'error',text:'private command content'}});
  const raw=await readFile(file,'utf8'),rows=raw.trim().split('\n').map(JSON.parse);
  assert.equal(rows.length,3);
  assert.ok(rows.every(row=>row.run===rows[0].run&&row.sessionId==='root'));
  assert.deepEqual(rows.map(row=>row.seq),[1,2,3]);
  assert.equal(rows[0].recordSeq,7);assert.equal(rows[0].task.id,'child');
  assert.equal(rows[1].eventSeq,9);assert.equal(rows[1].toolCallId,'call');assert.equal(rows[1].isError,true);assert.equal(rows[1].error.code,'FAILED');
  assert.equal(rows[2].type,'command/done');
  assert.doesNotMatch(raw,/private (body|tool content|command content)/);
  clearSessionMetrics(session.id);
});

test('diagnostics tracks model, reasoningEffort, step, toolCount and compactionCount per session (CC-11)',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'carry-metrics-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,'diagnostics.jsonl');
  const trace=createDiagnostics(file,message=>assert.fail(message));
  const session={id:'metrics-session',header:{parentSession:'parent',agentPreset:'carry-standard',cwd:dir}};
  recordAgentOptions(session.id,{model:'deepseek-v4.1-flash',reasoningEffort:'high'});
  traceSessionEvent(trace,session,{seq:1,time:10,type:'tool/call',data:{turn:1,step:1,callId:'c1',name:'read',arguments:'{"path":"a.md"}'}});
  traceSessionEvent(trace,session,{seq:2,time:20,type:'tool/call',data:{turn:1,step:2,callId:'c2',name:'grep',arguments:'{"pattern":"x"}'}});
  traceSessionEvent(trace,session,{seq:3,time:30,type:'compaction/start',data:{}});
  traceSessionEvent(trace,session,{seq:4,time:40,type:'compaction/end',data:{}});
  traceSessionEvent(trace,session,{seq:5,time:50,type:'turn/end',data:{turn:1,reason:{kind:'completed'}}});

  const rows=(await readFile(file,'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal(rows.length,5);
  assert.equal(rows[0].model,'deepseek-v4.1-flash');
  assert.equal(rows[0].reasoningEffort,'high');
  assert.equal(rows[0].step,1);
  assert.equal(rows[0].toolCount,1);
  assert.equal(rows[0].compactionCount,0);
  assert.equal(rows[1].step,2);
  assert.equal(rows[1].toolCount,2);
  assert.equal(rows[2].type,'compaction/start');
  assert.equal(rows[2].compactionCount,0);
  assert.equal(rows[3].type,'compaction/end');
  assert.equal(rows[3].compactionCount,1);
  assert.equal(rows[4].toolCount,2);
  assert.equal(rows[4].compactionCount,1);
  assert.deepEqual(readSessionMetrics(session.id),{
    model:'deepseek-v4.1-flash',
    reasoningEffort:'high',
    step:2,
    toolCount:2,
    compactionCount:1,
  });
  // turn/start resets per-turn step to 0 while keeping cumulative toolCount & compactionCount
  traceSessionEvent(trace,session,{seq:6,time:60,type:'turn/start',data:{turn:2}});
  assert.deepEqual(readSessionMetrics(session.id),{
    model:'deepseek-v4.1-flash',
    reasoningEffort:'high',
    step:0,
    toolCount:2,
    compactionCount:1,
  });
  clearSessionMetrics(session.id);
  assert.equal(readSessionMetrics(session.id),undefined);
});
