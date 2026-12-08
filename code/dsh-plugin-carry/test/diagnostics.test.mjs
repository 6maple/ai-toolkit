import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {createDiagnostics,traceWriter,traceSessionEvent} from '../src/diagnostics.mts';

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
});
