import assert from 'node:assert/strict';
import {test} from 'node:test';
import {guardWorkerSkill,SHADOWED_WORKER_SKILLS,shadowWorkerSkills} from '../src/dsh-host.mts';
import {createSessionContextTracker,hashMemoryCores,hashText} from '../src/context-state.mts';
import {parseReviewVerdict} from '../src/workflow.mts';

test('CC-05: guardWorkerSkill blocks carry-cognition skill while allowing other skills and ordinary read',()=>{
  const blockedObj=guardWorkerSkill({name:'skill',arguments:{name:'carry-cognition'}});
  assert.equal(typeof blockedObj,'string');
  assert.match(blockedObj,/禁止在 worker 会话内递归调用 carry-cognition/);

  const blockedStr=guardWorkerSkill({name:'skill',arguments:'{"name":"CARRY-COGNITION"}'});
  assert.equal(typeof blockedStr,'string');

  assert.equal(guardWorkerSkill({name:'skill',arguments:{name:'carry-report'}}),undefined);
  assert.equal(guardWorkerSkill({name:'skill',arguments:{name:'carry-software'}}),undefined);
  assert.equal(guardWorkerSkill({name:'read',arguments:{path:'skills/carry-cognition/SKILL.md'}}),undefined);
  assert.equal(guardWorkerSkill({name:'bash',arguments:{command:'git status'}}),undefined);
});

test('CC-05: shadowWorkerSkills disables carry-cognition, carry-remember, and carry-presentation',()=>{
  const registered=[];
  const mockCtx={get:name=>name==='skills'?{register(skill){registered.push(skill);return ()=>{};}}:undefined};
  shadowWorkerSkills(mockCtx);
  assert.deepEqual(SHADOWED_WORKER_SKILLS,['carry-cognition','carry-remember','carry-presentation']);
  assert.deepEqual(registered.map(s=>s.name),['carry-cognition','carry-remember','carry-presentation']);
  for(const skill of registered){
    assert.ok(skill.description.length>0);
    assert.equal(skill.content,'');
    assert.equal(skill.source,'bundled');
    assert.deepEqual(skill.invocation,{modelInvocable:false,userInvocable:false});
  }

  // Safe no-op when skills service is absent
  assert.doesNotThrow(()=>shadowWorkerSkills({get:()=>undefined}));
});

test('CC-07: context tracker re-injects memory and communication only on first, compaction, cwd switch, or hash change',()=>{
  const tracker=createSessionContextTracker();
  const events=[];
  const session={id:'worker-1',snapshotEvents:()=>events};
  const coresV1=[
    {path:'/m/USER.md',status:'present',text:'user v1'},
    {path:'/m/MEMORY.md',status:'absent'},
  ];
  const hashesV1=hashMemoryCores(coresV1);

  // First run -> refresh
  const m1=tracker.checkAndRecordMemory(session,'/repo/a',hashesV1);
  assert.equal(m1.refresh,true);
  assert.equal(m1.reason,'first');

  // Steady turn -> skip
  const m2=tracker.checkAndRecordMemory(session,'/repo/a',hashesV1);
  assert.equal(m2.refresh,false);

  // Communication first -> inject, steady -> skip
  const c1=tracker.checkAndRecordCommunication(session,'/repo/a','comm v1');
  assert.equal(c1.inject,true);
  assert.equal(c1.reason,'first');
  const c2=tracker.checkAndRecordCommunication(session,'/repo/a','comm v1');
  assert.equal(c2.inject,false);

  // Compaction event -> re-injects both memory and communication
  const compEnd={seq:42,type:'compaction/end'};
  events.push(compEnd);
  tracker.observeEvent(session,compEnd);
  const m3=tracker.checkAndRecordMemory(session,'/repo/a',hashesV1);
  assert.equal(m3.refresh,true);
  assert.equal(m3.reason,'compaction');
  assert.equal(m3.state.lastCompactionSeq,42);
  const c3=tracker.checkAndRecordCommunication(session,'/repo/a','comm v1');
  assert.equal(c3.inject,true);
  assert.equal(c3.reason,'first'); // reset by compaction

  // Steady after compaction -> skip
  assert.equal(tracker.checkAndRecordMemory(session,'/repo/a',hashesV1).refresh,false);
  assert.equal(tracker.checkAndRecordCommunication(session,'/repo/a','comm v1').inject,false);

  // Project cwd switch -> re-injects both
  const m4=tracker.checkAndRecordMemory(session,'/repo/b',hashesV1);
  assert.equal(m4.refresh,true);
  assert.equal(m4.reason,'cwd');
  const c4=tracker.checkAndRecordCommunication(session,'/repo/b','comm v1');
  assert.equal(c4.inject,true);

  // Memory file hash change -> re-injects memory only
  const hashesV2=hashMemoryCores([
    {path:'/m/USER.md',status:'present',text:'user v2'},
    {path:'/m/MEMORY.md',status:'absent'},
  ]);
  assert.notEqual(hashText('user v1'),hashText('user v2'));
  const m5=tracker.checkAndRecordMemory(session,'/repo/b',hashesV2);
  assert.equal(m5.refresh,true);
  assert.equal(m5.reason,'hash');
  assert.equal(tracker.checkAndRecordCommunication(session,'/repo/b','comm v1').inject,false);

  // Communication text hash change -> re-injects communication
  const c5=tracker.checkAndRecordCommunication(session,'/repo/b','comm v2');
  assert.equal(c5.inject,true);
  assert.equal(c5.reason,'hash');

  tracker.clear(session.id);
  assert.equal(tracker.getState(session.id),undefined);
});

test('CC-10/CC-11: parseReviewVerdict handles PASS, REVISE, Chinese labels, and unformatted doubts',()=>{
  assert.deepEqual(parseReviewVerdict('VERDICT: PASS'),{verdict:'pass',doubts:''});
  assert.deepEqual(parseReviewVerdict('VERDICT: PASS\n整体完整，可直接交付'),{verdict:'pass',doubts:''});
  assert.deepEqual(parseReviewVerdict('放行'),{verdict:'pass',doubts:''});
  assert.deepEqual(parseReviewVerdict('VERDICT: REVISE\n1. 缺少源码行号'),{verdict:'revise',doubts:'1. 缺少源码行号'});
  assert.deepEqual(parseReviewVerdict('退回：前提未核实'),{verdict:'revise',doubts:'前提未核实'});
  assert.deepEqual(parseReviewVerdict('这里漏查了配置文件'),{verdict:'revise',doubts:'这里漏查了配置文件'});
  assert.deepEqual(parseReviewVerdict(''),{verdict:'pass',doubts:''});
});

test('host compatibility: resolveHostPluginRecordWriter resolves 0.3.0-rc.1 session-store, falls back to 0.2.x session, and fails fast if missing',async()=>{
  const {resolveHostPluginRecordWriter}=await import('../src/index.mts');
  const storeWriter=()=>{};
  const legacyWriter=()=>{};

  // 0.3.0-rc.1: dsh-session-store provides appendPluginRecord while dsh-session does not
  const resolved03=await resolveHostPluginRecordWriter(
    spec=>spec==='@deepseek-ai/dsh-session-store'?'/host/dsh-session-store/index.js':'/host/dsh-session/index.js',
    async url=>url.includes('dsh-session-store')?{appendPluginRecord:storeWriter}:{},
  );
  assert.equal(resolved03,storeWriter);

  // 0.2.2-rc.5: dsh-session-store absent, falls back to dsh-session
  const resolved02=await resolveHostPluginRecordWriter(
    spec=>{
      if(spec==='@deepseek-ai/dsh-session-store')throw new Error('MODULE_NOT_FOUND');
      return '/host/dsh-session/index.js';
    },
    async ()=>({appendPluginRecord:legacyWriter}),
  );
  assert.equal(resolved02,legacyWriter);

  // Neither exports appendPluginRecord -> throws clear startup error instead of returning undefined
  await assert.rejects(
    ()=>resolveHostPluginRecordWriter(
      spec=>`/host/${spec}/index.js`,
      async ()=>({}),
    ),
    /无法从宿主解析 appendPluginRecord/,
  );
});

test('host compatibility: buildChildSessionMeta + buildChildForkSeed satisfy real in-memory dsh-session Session invariants for both worker and reviewer',async()=>{
  const {buildChildSessionMeta,buildChildForkSeed}=await import('../src/dsh-host.mts');
  const {checkSessionLog,SessionId}=await import('@deepseek-ai/dsh-session');
  const {Session}=await import('@deepseek-ai/dsh-session-store');
  const {createRequire}=await import('node:module');
  const {pathToFileURL}=await import('node:url');
  const req=createRequire(import.meta.url);
  const dataPath=createRequire(req.resolve('@deepseek-ai/dsh-session-store')).resolve('@deepseek-ai/dsh-session-data');
  const {ArraySessionData}=await import(pathToFileURL(dataPath).href);
  const makeRealSession=(header,seed,inheritedEventCount)=>{
    const log=checkSessionLog(header.id,header,seed,inheritedEventCount??0,'snapshot');
    return Session.fromData(new ArraySessionData(log,undefined),{mode:'create'});
  };
  const parentId=SessionId('parent-contract');
  const workerId=SessionId('worker-contract');
  const reviewerId=SessionId('reviewer-contract');

  // 1. Seeded worker & seeded reviewer: real in-memory Session validates symmetric native fork (<1ms, zero I/O)
  const parentEvents=[
    {seq:0,time:1,type:'user/message',surfaceOp:'append',data:{id:'m0',role:'user',content:[{type:'text',text:'hello'}],source:{kind:'user'}}},
    {seq:1,time:2,type:'assistant/message',surfaceOp:'append',data:{turn:1,step:1,stream:[],message:{id:'a1',role:'assistant',source:{kind:'model',provider:'fixture',model:'fixture'},content:[{type:'text',text:'hi'}],stopReason:'end_turn'}}},
    {seq:2,time:3,type:'command/run',data:{commandId:'c1',name:'carry',args:'test',source:{kind:'user'}}},
  ];
  const childFork=buildChildForkSeed(parentEvents,2);
  assert.ok(childFork);
  const workerMeta=buildChildSessionMeta({
    parentHeader:{id:parentId,cwd:'/repo',agentPreset:'standard'},
    composedPreset:null,
    delegationDepth:0,
    isSeeded:true,
    omitOrigin:true,
  });
  assert.equal(workerMeta.agentPreset,'standard');
  assert.equal(workerMeta.isSeeded,true);
  assert.equal(Object.hasOwn(workerMeta,'origin'),false);
  const workerSession=makeRealSession(
    {version:4,id:workerId,createdAt:Date.now(),...workerMeta},
    childFork.seed,
    childFork.inheritedEventCount,
  );
  assert.equal(workerSession.header.isSeeded,true);
  assert.equal(workerSession.inheritedEventCount,2);

  // Symmetric seeded reviewer
  const reviewerMeta=buildChildSessionMeta({
    parentHeader:{id:parentId,cwd:'/repo',agentPreset:'standard'},
    composedPreset:undefined,
    delegationDepth:0,
    isSeeded:true,
    omitOrigin:true,
  });
  const reviewerSession=makeRealSession(
    {version:4,id:reviewerId,createdAt:Date.now(),...reviewerMeta},
    childFork.seed,
    childFork.inheritedEventCount,
  );
  assert.equal(reviewerSession.header.isSeeded,true);
  assert.equal(reviewerSession.inheritedEventCount,2);

  // 2. Empty parent fallback: unseeded session validates isSeeded: false + inheritedEventCount: 0
  const unseededMeta=buildChildSessionMeta({
    parentHeader:{id:parentId,cwd:'/repo'},
    composedPreset:{id:'carry-standard'},
    delegationDepth:0,
    isSeeded:false,
    omitOrigin:true,
  });
  assert.equal(unseededMeta.agentPreset,'carry-standard');
  const unseededSession=makeRealSession(
    {version:4,id:reviewerId,createdAt:Date.now(),...unseededMeta},
    undefined,
    undefined,
  );
  assert.equal(unseededSession.header.isSeeded,false);
  assert.equal(unseededSession.inheritedEventCount,0);

  // 3. Preset omitted cleanly when absent + origin retained when omitOrigin is false
  const legacyMeta=buildChildSessionMeta({
    parentHeader:{id:parentId},
    composedPreset:null,
    delegationDepth:1,
    isSeeded:false,
    omitOrigin:false,
  });
  assert.equal(Object.hasOwn(legacyMeta,'agentPreset'),false);
  assert.equal(legacyMeta.origin,'subagent');

  // 4. Negative invariant: mismatched isSeeded: false with inheritedEventCount > 0 is caught by real Session
  assert.throws(
    ()=>makeRealSession(
      {version:4,id:workerId,createdAt:Date.now(),...workerMeta,isSeeded:false},
      childFork.seed,
      childFork.inheritedEventCount,
    ),
    /unseeded session inherited event count must be 0/,
  );
});

test('child native fork seed: builds contiguous prefix seed and falls back safely on empty or non-contiguous logs',async()=>{
  const {buildChildForkSeed}=await import('../src/dsh-host.mts');
  const events=[
    {seq:0,time:1,type:'user/message',data:{id:'m0',content:[{type:'text',text:'hello'}],source:{kind:'user'}}},
    {seq:1,time:2,type:'assistant/message',data:{turn:1,step:1,stream:[],message:{id:'a1',role:'assistant',source:{kind:'model',provider:'fixture',model:'fixture'},content:[{type:'text',text:'hi'}],stopReason:'end_turn'}}},
    {seq:2,time:3,type:'command/run',data:{commandId:'c1',name:'carry',args:'test',source:{kind:'user'}}},
  ];
  assert.equal(buildChildForkSeed(events,0),undefined);
  const forked=buildChildForkSeed(events,2);
  assert.ok(forked);
  assert.equal(forked.inheritedEventCount,2);
  assert.ok(forked.seed.some(e=>e.type==='session/end-seed'));

  // Non-contiguous seqs -> safe fallback to undefined
  const gapped=[{...events[0],seq:1},{...events[1],seq:2},{...events[2],seq:3}];
  assert.equal(buildChildForkSeed(gapped,2),undefined);
});

test('worker reuse & carry-history: findReusableWorkerId picks latest completed idle worker and skips busy/failed runs',async()=>{
  const {findReusableWorkerId}=await import('../src/index.mts');
  const {latestCompletedCarryEntry}=await import('../src/carry-history.mts');
  const entries={
    'c-old':{commandId:'c-old',status:'completed',updatedAt:10,request:{seq:2,taskIds:{worker:'w-old',reviewer:'r-old'}}},
    'c-ok':{commandId:'c-ok',status:'completed',updatedAt:20,request:{seq:5,taskIds:{worker:'w-ok',reviewer:'r-ok'}}},
    'c-fail':{commandId:'c-fail',status:'failed',updatedAt:30,request:{seq:8,taskIds:{worker:'w-fail',reviewer:'r-fail'}}},
    'c-busy':{commandId:'c-busy',status:'running',updatedAt:40,request:{seq:9,taskIds:{worker:'w-busy',reviewer:'r-busy'}}},
  };
  assert.equal(findReusableWorkerId(entries,'c-new'),'w-ok');
  // Busy worker is never reused even if also referenced by an earlier completed entry
  const busyEntries={
    ...entries,
    'c-active-same':{commandId:'c-active-same',status:'waiting',updatedAt:50,request:{seq:10,taskIds:{worker:'w-ok',reviewer:'r-x'}}},
  };
  assert.equal(findReusableWorkerId(busyEntries,'c-new'),'w-old');

  const allEvents=[
    {seq:0,time:1,type:'user/message',data:{id:'u0',content:[{type:'text',text:'第一句普通对话'}],source:{kind:'user'}}},
    {seq:1,time:2,type:'assistant/message',data:{turn:1,step:1,message:{role:'assistant',content:[{type:'text',text:'第一句助手回复'}],stopReason:'end_turn'}}},
    {seq:2,time:3,type:'command/run',data:{commandId:'c-ok',name:'carry',args:'成功委托',source:{kind:'user'}}},
    {seq:3,time:4,type:'plugin:carry/view',ignorable:true,data:{kind:'settled',commandId:'c-ok',title:'成功委托',status:'completed',text:'成功交付正文'}},
    {seq:4,time:5,type:'command/run',data:{commandId:'c-fail',name:'carry',args:'失败委托',source:{kind:'user'}}},
    {seq:5,time:6,type:'plugin:carry/view',ignorable:true,data:{kind:'settled',commandId:'c-fail',title:'失败委托',status:'failed',text:'异常堆栈'}},
    {seq:6,time:7,type:'command/run',data:{commandId:'c-now',name:'carry',args:'当前委托',source:{kind:'user'}}},
  ];
  const origin={id:'p1',cwd:'/repo',events:(start,end)=>allEvents.filter(e=>e.seq>=start&&e.seq<end)};
  const latest=latestCompletedCarryEntry(origin,6);
  assert.deepEqual(latest,{seq:2,text:'成功委托',reply:'成功交付正文'});
});

test('forked worker stage settlement ignores inherited parent user messages before session/end-seed',async()=>{
  const {ownSessionEvents,readStageResult}=await import('../src/stage-settlement.mts');
  const seededEvents=[
    {seq:0,time:1,type:'turn/start',data:{turn:1}},
    {seq:1,time:2,type:'user/message',data:{id:'parent-u1',content:[{type:'text',text:'父会话普通消息'}],source:{kind:'user'}}},
    {seq:2,time:3,type:'assistant/message',data:{turn:1,step:1,message:{role:'assistant',content:[{type:'text',text:'父会话回复'}],stopReason:'end_turn'}}},
    {seq:3,time:4,type:'step/end',data:{turn:1,step:1}},
    {seq:4,time:5,type:'turn/end',data:{turn:1,reason:{kind:'completed'}}},
    {seq:5,time:6,type:'session/end-seed',data:{inherited:true}},
    {seq:6,time:7,type:'turn/start',data:{turn:2}},
    {seq:7,time:8,type:'user/message',data:{id:'step-1',content:[{type:'text',text:'阶段1输入'}],source:{kind:'carry-step',step:1}}},
    {seq:8,time:9,type:'assistant/message',data:{turn:2,step:1,message:{role:'assistant',content:[{type:'text',text:'阶段1输出'}],stopReason:'end_turn'}}},
    {seq:9,time:10,type:'step/end',data:{turn:2,step:1}},
    {seq:10,time:11,type:'turn/end',data:{turn:2,reason:{kind:'completed'}}},
  ];
  assert.equal(ownSessionEvents(seededEvents).length,5);
  const ok=readStageResult(seededEvents,{childId:'w1',messageId:'step-1'});
  assert.equal(ok.status,'completed');
  assert.equal(ok.value.text,'阶段1输出');

  // An ordinary user message appended AFTER session/end-seed must still be rejected
  const polluted=[
    ...seededEvents,
    {seq:11,time:12,type:'turn/start',data:{turn:3}},
    {seq:12,time:13,type:'user/message',data:{id:'stray-u',content:[{type:'text',text:'混入输入'}],source:{kind:'user'}}},
  ];
  const bad=readStageResult(polluted,{childId:'w1',messageId:'step-1'});
  assert.equal(bad.status,'stopped');
  assert.match(bad.reason,/普通会话输入/);
});

test('reviewer memory mode omits file-tool and carry_remember instructions',async()=>{
  const {memoryContext}=await import('../src/memory-store.mts');
  const text=memoryContext({root:'/m',globalDir:'/m/global'},[{path:'/m/global/USER.md',status:'present',text:'核心偏好'}],'reviewer');
  assert.match(text,/不调用文件工具、不修改记忆文件/);
  assert.match(text,/核心偏好/);
  assert.doesNotMatch(text,/carry_remember/);
  assert.doesNotMatch(text,/用原生文件工具读取/);
});
