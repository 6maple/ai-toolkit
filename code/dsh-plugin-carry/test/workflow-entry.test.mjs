import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, mkdir, writeFile, readFile, rm, rmdir, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { name } from '../lib/index.js';
import { installCarry } from '../src/index.mts';
import { openService } from '../../carry-memory-service/src/service.mjs';
import { createScheduledCycle } from '../../carry-memory-service/src/scheduled-cycle.mjs';
import { makeJobsStub } from './host-stub.mjs';

async function runNativeEntry(mode, attachments = [], rawInput = '  看看导出为什么慢\n', restartAt = 0, maintenanceOnly = false, natural = false, questionMode = false,deliveryFault = false,stageWait = false) {
  const temp = await mkdtemp(join(tmpdir(), 'carry-plugin-'));
  const stateFile = join(temp, 'runs.sqlite');
  const memoryRoot = join(temp, 'memory');
  await mkdir(join(memoryRoot, 'global'), { recursive: true });
  await writeFile(join(memoryRoot, 'global', 'USER.md'), '新记忆正文 {{literal}}', 'utf8');
  const emitter = new EventEmitter();
  const agents = new Map();
  const calls = [];
  const jobs = makeJobsStub();
  const firstAgent = Promise.withResolvers();
  const cold = new Map();
  const tools = new Map();
  const activation = new Map();
  const definitions = new Map();
  const suspended = Promise.withResolvers();
  const finalStarted=Promise.withResolvers(),finishOld=Promise.withResolvers();
  let naturalId;
  const injected=[];
  const brainReads = new Map();
  const memoryContexts = new Map();
  const created = [];
  let failedDeliveryFlush=false;
  const contexts = new Map();
  const sections = new Map();
  const historyReads = [];
  let recentContext;
  const inheritedDirectories = [];
  const permissionSelections=[];
  const effectiveCwd = 'D:/fixture/sample/nested';
  const workingDirectory = {
    get() { return effectiveCwd; },
    async set(agent, path) { inheritedDirectories.push({ id: agent.id, path }); },
  };
  const projections = new Map();

  function makeSession(id, parentSession) {
    const events = [];
    return {
      id,
      header: { id, parentSession, cwd: maintenanceOnly ? temp : 'D:/fixture/sample' },
      inheritedEventCount: 0,
      get seq() { return events.length; },
      requestHeader() { return undefined; },
      eventAt(seq) { return events[seq]; },
      snapshotEvents(from, before) { return events.slice(from, before); },
      append(type, data, ignorable) {
        const event = { seq: events.length, time: Date.now(), type, data, ignorable };
        events.push(event);
        emitter.emit('session/event', this, event);
      },
    };
  }

  const sandboxPolicy = {
    resolve({ session }) {
      const event = session.snapshotEvents().findLast(item => item.type === 'sandbox/mode');
      return { mode: event?.data.mode ?? 'workspace-write', workspaceRoot: session.header.cwd };
    },
    overrideOf(session) { return this.resolve({ session }).mode; },
  };
  function scoped(childId) {
    return {
      get(service) { return { sandboxPolicy, workingDirectory, agentPresets:maintenanceOnly?{async mount(){}}:undefined,permissionPresets:maintenanceOnly?{names:['auto'],set(session,name){permissionSelections.push({session:session.id,name});},current(session){return permissionSelections.findLast(item=>item.session===session.id)?.name;}}:undefined }[service]; },
      systemPrompt: { section(value) { if (value.name === 'carry-task-boundary') sections.set(childId, value); return ()=>{}; }, getContextOrder() { return 0; }, context(value) { if (value.name === 'carry-recent-request') contexts.set(childId, value); if (value.name === 'carry-memory'||value.name==='carry-assistant-memory') memoryContexts.set(childId, value);return ()=>{}; } },
      tools: {
        guard() { return () => {}; },
        register(tool, options) {
          if(options?.when){activation.set(childId+'|'+tool.name,options.when);if(tool.name==='carry_memory_finish')activation.set(childId,options.when);}
          const registered = tools.get(childId) ?? new Map();
          registered.set(tool.name, tool);
          tools.set(childId, registered);
          return () => registered.delete(tool.name);
        },
      },
    };
  }
  const parent = { id: 'parent', session: makeSession('parent'), ctx: scoped('parent'), options: {} };
  if(natural)parent.session.header.agentPreset='standard';
  agents.set(parent.id, parent);

  async function createRound(child, content, source, messageId) {
    const turn = calls.length + 1;
    const id = messageId ?? 'message-' + turn;
    assert.equal(sandboxPolicy.resolve({ session: child.session }).mode, mode);
    let result = source.step === 4 ? (child.id === created[0].id ? '认知定稿：精确交接\n保留换行' : '已按执行确认原样交付') : '本轮回复 ' + turn;
    if (maintenanceOnly) {
      assert.ok(child.session.snapshotEvents().some(event => event.type === 'plugin:carry/memory-run'));
      if (source.step === 1) {
        assert.match(await readFile(content[0].text.match(/本批工作材料文件：([^\n]+)/)[1], 'utf8'), /明确长期偏好/);
        assert.match(content[0].text,/carry_memory_read/);
        const signal=new AbortController().signal;
        const tool=tools.get(child.id).get('carry_memory_read');
        const context={agent:child,signal};
        assert.equal(activation.get(child.id+'|carry_memory_read')(context),true);
        const source=parent.session.snapshotEvents().find(e=>e.type==='user/message'&&e.data.content.some(b=>b.type==='text'&&b.text.includes('明确长期偏好')));
        const evidenceResult=await tool.execute({sessionId:parent.id,seq:source.seq},context);
        assert.match(evidenceResult.text,/明确长期偏好/);
        result = '待维护的长期认识';
      } else if (source.step === 2) {
        assert.match(content[0].text, /待维护的长期认识/);
        await writeFile(join(memoryRoot, 'global', 'USER.md'), '已保存的长期偏好');
        result = '实际更新';
      } else {
        assert.match(content[0].text, /实际更新/);
        result = '';
      }
    } else if(turn===1){
      const context={agent:child,signal:new AbortController().signal};
      assert.equal(activation.get(child.id+'|carry_history')(context),false);
      assert.equal(activation.get(child.id+'|carry_tasks')(context),false);
      assert.equal(activation.get(child.id+'|carry_ask_user')(context),false);
      assert.equal(contexts.get(child.id)?.text?.(),natural?undefined:'');
    } else if (turn === 2) {
      const context={agent:child,signal:new AbortController().signal};
      assert.equal(activation.get(child.id+'|carry_history')(context),true);
      assert.equal(activation.get(child.id+'|carry_tasks')(context),true);
      assert.equal(activation.get(child.id+'|carry_ask_user')(context),true);
      recentContext=contexts.get(child.id)?.text?.();
      const tool = tools.get(child.id).get('carry_history');
      assert.equal(tool.name, 'carry_history');
      const reply = await tool.execute({}, { signal: new AbortController().signal });
      historyReads.push(JSON.parse(reply.text));
      const taskList = await tools.get(child.id).get('carry_tasks').execute({}, { signal: new AbortController().signal });
      assert.ok(JSON.parse(taskList.text).tasks.some(item => item.commandId === (natural?naturalId:'carry-1')));
    }
    calls.push({ child: child.id, parent: child.session.header.parentSession, content, source });
    // 模拟 Carry 开始监听之前，这一轮已经结束。
    child.session.append('turn/start', { turn });
    emitter.emit('agent/inbox/claimed', { agent: child, message: { id }, turn });
    child.session.append('user/message', { id, content, source });
    if(stageWait&&turn===(stageWait==='plan'?6:2)){
      const signal=new AbortController().signal;
      const tool=tools.get(child.id).get('carry_ask_user');
      const exec={agent:child,signal,callId:'stage-block'};
      const args={question:'是否只使用测试数据？',blocksHandoff:stageWait!=='independent'};
      child.session.append('tool/call',{turn,step:1,callId:exec.callId,name:tool.name,arguments:JSON.stringify(args)});
      const receipt=await tool.execute(args,exec);
      child.session.append('tool/result',{turn,step:1,message:{toolCallId:exec.callId,isError:false,content:tool.output.render(args,receipt)}});
      if(stageWait==='plan'){
        const independent={question:'最终报告采用哪种标题？',blocksHandoff:false};
        const exec2={...exec,callId:'stage-independent'};
        child.session.append('tool/call',{turn,step:1,callId:exec2.callId,name:tool.name,arguments:JSON.stringify(independent)});
        const receipt2=await tool.execute(independent,exec2);
        child.session.append('tool/result',{turn,step:1,message:{toolCallId:exec2.callId,isError:false,content:tool.output.render(independent,receipt2)}});
      }
    }
    if(stageWait==='cognition-empty'&&turn===4)result='';
    if(stageWait==='race'&&turn===4){
      const q=parent.session.snapshotEvents().find(e=>e.type==='plugin:carry/question').data;
      const rawInput=q.id+' 只使用测试数据';
      parent.session.append('command/run',{commandId:'early-reply',name:'carry-answer',args:rawInput,source:{kind:'user'}});
      const reply=await definitions.get('carry-answer').handler({agent:parent,rawInput,commandId:'early-reply',attachments:[],signal:new AbortController().signal});
      assert.equal(reply.kind,'success');
    }
    if(questionMode&&turn===7){
      const signal=new AbortController().signal;
      const tool=tools.get(child.id).get('carry_ask_user');
      const args={question:'是否允许修改正式数据？其余调查已完成，建议先保持原数据。'};
      assert.equal(activation.get(child.id+'|carry_ask_user')({agent:child,signal}),true);
      const exec={agent:child,signal,callId:'question-call'};
      child.session.append('tool/call',{turn,step:1,callId:exec.callId,name:tool.name,arguments:JSON.stringify(args)});
      const receipt=await tool.execute(args,exec);
      assert.match(receipt.text,/等待真实用户答复/);
      await tool.execute(args,exec);
      assert.equal(parent.session.snapshotEvents().filter(e=>e.type==='plugin:carry/question').length,1);
      await assert.rejects(tool.execute({question:'其他问题'},exec),/内容不一致/);
      child.session.append('tool/result',{turn,step:1,message:{toolCallId:exec.callId,isError:false,content:tool.output.render(args,receipt)}});
    }
    if(questionMode&&turn===8){result='部分成果：调查已完成，正式数据尚未修改。';}
    else if(questionMode&&turn===9){result='已根据用户答复重新检视，保持正式数据不变。';}
    else if(natural&&turn===8){
      child.status='running';
      finalStarted.resolve();
      await finishOld.promise;
      child.status='idle';
      result='过时的验收结果';
    }else if(natural&&turn===9){result='按照最新纠正重新验收的结果';}
    if(maintenanceOnly){
      const when=activation.get(child.id);
      assert.ok(when);
      const context={agent:child,signal:new AbortController().signal,modelSelection:{provider:'fixture',model:'fixture'}};
      assert.equal(await when(context),source.step===3);
      if(source.step===3){
        const tool=tools.get(child.id).get('carry_memory_finish');
        const args={status:'completed',report:'实际核对完成'};
        child.session.append('tool/call',{turn,step:1,callId:'submit',name:tool.name,arguments:JSON.stringify(args)});
        let concluded=false;
        const value=await tool.execute(args,{agent:child,signal:context.signal,callId:'submit',concludeTurn(){concluded=true;}});
        assert.ok(concluded);
        child.session.append('tool/result',{turn,step:1,message:{toolCallId:'submit',isError:false,content:tool.output.render(args,value)},meta:tool.output.presentationMeta(args,value)});
        assert.equal(await when(context),false);
      }
    }
    if (turn === restartAt) {
      child.cancel = () => child.session.append('turn/end', { turn, reason: { kind: 'interrupted' } });
      suspended.resolve();
      return id;
    }
    if(deliveryFault==='empty'&&turn===8)result='';
    child.session.append('assistant/message', { turn, step: 1, message: { content: [
      { type: 'text', text: turn === 1 && !maintenanceOnly ? '' : result },
    ] } });
    child.session.append('step/end', { turn, step: 1 });
    child.session.append('turn/end', { turn, reason: { kind: 'completed' } });
    return id;
  }

  const writeRecord = (session, type, data) => session.append(type, data, true);
  const ctx = {
    sessionProjections: { async register(definition) { projections.set(definition.key, definition); } },
    logger: { warn(text) { if (maintenanceOnly) console.error(text); } },
    jobs,
    agents: {
      list: () => [...agents.values()],
      get: id => agents.get(id),
      async create({ sessionId, meta, setup }) {
        await firstAgent.promise;
        const context = scoped(sessionId);
        const session = makeSession(sessionId, meta.parentSession);
        Object.assign(session.header, meta);
        const child = { id: sessionId, session, ctx: context, options: {},status:'idle',inbox:{nextTurn:[],nextStep:[]} };
        child.inject=message=>injected.push({id:child.id,message});
        let activity=Promise.resolve();
        child.followup=message=>{child.status='running';activity=createRound(child,message.content,message.source,message.id).finally(()=>{child.status='idle';});};
        child.whenIdle=()=>activity;
        await setup(context, child);
        created.push({ id: sessionId, parent: meta.parentSession });
        cold.set(sessionId, child);
        agents.set(sessionId, child);
        emitter.emit('agent/created', { agent: child });
        return { agent: child, async dispose() { agents.delete(child.id); emitter.emit('agent/disposed', { agent: child }); } };
      },
      async resume({ resumeSessionId, setup }) {
        const child = cold.get(resumeSessionId);
        assert.ok(child);
        assert.equal(agents.has(resumeSessionId), false);
        let activity=Promise.resolve();
        child.status='idle';
        child.followup=message=>{child.status='running';activity=createRound(child,message.content,message.source,message.id).finally(()=>{child.status='idle';});};
        child.whenIdle=()=>activity;
        await setup?.(child.ctx, child);
        agents.set(resumeSessionId, child);
        emitter.emit('agent/created', { agent: child });
        return { agent: child, async dispose() { agents.delete(child.id); emitter.emit('agent/disposed', { agent: child }); } };
      },
    },
    commands: { register(value) { definitions.set(value.name, value); return () => definitions.delete(value.name); } },
    sessions: { list:()=>[...agents.values()].map(agent=>agent.session), get: id => agents.get(id)?.session, async flush(session) {
      if(deliveryFault==='flush'&&!failedDeliveryFlush&&session===parent.session&&session.snapshotEvents().some(e=>e.type==='plugin:carry/view'&&e.data.kind==='settled'&&e.data.status==='completed')){
        failedDeliveryFlush=true;return false;
      }
      return true;
    } },
    sessionPersistence: {
      async list(){return [...cold.values()].map(child=>({header:child.session.header}));},
      async stat(id) { return cold.has(id) ? { header: cold.get(id).session.header } : undefined; },
      async open(id) { return { async read() { return { events: cold.get(id).session.snapshotEvents() }; }, async close() {} }; },
    },
    subagents: {rootOf:agent=>agent,async waitForTreeWork(){return false;},async drainDescendants(){}, async startActivation() { assert.fail('新委托不应为了派工触发模型'); } },
    tools: {
      get(name) { if (name === 'brain_cat') return {}; },
      async execute({ agent, calls }) {
        const input = JSON.parse(calls[0].arguments);
        brainReads.set(agent.id, input.path);
        assert.equal(agent.session.header.cwd, parent.session.header.cwd);
        return { results: [{ result: { isError: false, content: [{ type: 'text', text: '来自 Brain 的当前项目记忆' }] } }] };
      },
    },
    on(event, listener) { emitter.on(event, listener); return () => emitter.off(event, listener); },
    effect(activate) { emitter.once('dispose', activate()); },
  };
  async function shutdown() {
    const close = emitter.listeners('dispose');
    emitter.removeAllListeners('dispose');
    await Promise.all(close.map(dispose => dispose()));
  }
  try {
    assert.equal(name, 'dsh-plugin-carry');
    await installCarry(ctx, { stateFile, memoryRoot, memoryMaintenancePreset:'fixture',memoryMaintenanceProvider:'fixture',memoryMaintenanceModel:'fixture' }, writeRecord);
    if (maintenanceOnly) {
      // Installed Carry must submit without owning the maintenance queue.
      const service=await openService(memoryRoot,{async run({record,scope}){
        assert.ok(record.native||record.kind==='automatic');
        await writeFile(join(scope.globalDir,'USER.md'),'已保存的长期偏好');
        return {session:'fixed-service',report:'实际核对完成'};
      }});
      try{
        parent.session.append('sandbox/mode',{mode});
        parent.session.append('turn/start',{turn:1});
        const message={id:'preference',source:{kind:'user'},content:[{type:'text',text:'明确长期偏好'}]};
        emitter.emit('agent/inbox/claimed',{agent:parent,message,turn:1});
        parent.session.append('user/message',message);
        const signal=new AbortController().signal;
        const tool=tools.get(parent.id).get('carry_remember');
        const reply=await tool.execute({},{agent:parent,signal});
        assert.match(reply.text,/pending/);
        assert.match((await tool.execute({note:'经过核对的长期认识'},{agent:parent,signal})).text,/pending/);
        const accepted=await definitions.get('carry-memory').handler({agent:parent});
        assert.match(accepted.text,/已受理/);
        const id=accepted.text.match(/[0-9a-f]{8}-[0-9a-f-]{27}/)[0];
        const scheduler=createScheduledCycle(memoryRoot,{service,settings:null,select:async()=>assert.fail('no authorized source')});
        await scheduler.tick();
        const status=await definitions.get('carry-memory-status').handler({agent:parent});
        assert.equal(status.kind,'success');assert.match(status.text,/completed/);assert.match(status.text,/rejected/);
        assert.equal(JSON.parse(await readFile(join(memoryRoot,'receipts',id+'.json'),'utf8')).state,'rejected');
        const deadline=Date.now()+5000;
        while(parent.session.snapshotEvents().filter(e=>e.type==='plugin:carry/memory-batch').length<2&&Date.now()<deadline)await new Promise(r=>setTimeout(r,50));
        const reports=parent.session.snapshotEvents().filter(e=>e.type==='plugin:carry/memory-batch');
        assert.equal(reports.length,2);assert.ok(reports.every(e=>e.data.report.includes('实际核对完成')));
        assert.equal(created.length,0);assert.equal(calls.length,0);
        assert.equal(await readFile(join(memoryRoot,'global','USER.md'),'utf8'),'已保存的长期偏好');
      }finally{service.close()}
      return;
    }
    if(natural){
      const signal=new AbortController().signal;
      const modelSelection={provider:'fixture',model:'fixture'};
      const input={agent:parent,signal,modelSelection};
      const tool=name=>tools.get(parent.id).get(name);
      const visible=name=>activation.get(parent.id+'|'+name)(input);
      const before=memoryContexts.get(parent.id).text();
      assert.match(before,/新记忆正文/);
      await writeFile(join(memoryRoot,'global','USER.md'),'后来维护的真实核心');
      assert.match(memoryContexts.get(parent.id).text(),/后来维护的真实核心/);
      await writeFile(join(memoryRoot,'global','USER.md'),'新记忆正文 {{literal}}');
      assert.equal(visible('carry_delegate'),false);
      parent.session.append('sandbox/mode',{mode});
      parent.session.append('turn/start',{turn:1});
      const message={id:'natural-user',source:{kind:'user'},content:[{type:'text',text:rawInput},...attachments]};
      emitter.emit('agent/inbox/claimed',{agent:parent,message,turn:1});
      assert.equal(visible('carry_delegate'),true);
      assert.equal(visible('carry_tasks'),false);
      const seq=parent.session.seq;
      parent.session.append('user/message',message);
      naturalId='carry-user-'+seq;
      const args={instruction:'助手整理的工作说明'};
      await assert.rejects(tool('carry_delegate').execute({...args,sourceSeq:999},{agent:parent,signal}),/不属于本轮/);
      const reply=await tool('carry_delegate').execute(args,{agent:parent,signal,callId:'natural-call'});
      assert.match(reply.text,/已受理/);
      const duplicate=await tool('carry_delegate').execute(args,{agent:parent,signal});
      assert.match(duplicate.text,/已受理/);
      assert.equal(jobs.records.size,1);
      assert.equal(visible('carry_delegate'),false);
      assert.equal(visible('carry_tasks'),true);
      parent.session.append('turn/end',{turn:1,reason:{kind:'completed'}});
      assert.equal(visible('carry_correct'),false);
      firstAgent.resolve();
      if(questionMode){
        const job=jobs.records.get('carry-stub-1');
        await job.done;
        const getEntry=()=>{const view=projections.get('carryView');return view.wire.view(parent.session.snapshotEvents().reduce(view.apply,view.init()))[naturalId];};
        assert.equal(getEntry().status,'waiting');
        assert.equal(getEntry().questions.length,1);
        assert.match(job.output,/等待用户决定/);
        assert.match(getEntry().text,/部分成果/);
        const question=getEntry().questions[0];
        assert.equal(question.role,'execution');
        if(questionMode==='cancel'){
          const stop=tools.get(parent.id).get('carry_cancel');
          assert.equal(visible('carry_cancel'),false);
          parent.session.append('turn/start',{turn:2});
          const cancel={id:'cancel',source:{kind:'user'},content:[{type:'text',text:'取消这件委托，不需要再继续。'}]};
          emitter.emit('agent/inbox/claimed',{agent:parent,message:cancel,turn:2});
          const cancelSeq=parent.session.seq;
          parent.session.append('user/message',cancel);
          assert.equal(visible('carry_cancel'),true);
          const response=await stop.execute({commandId:naturalId},{agent:parent,signal,callId:'cancel-call'});
          assert.match(response.text,/已取消/);
          assert.equal(getEntry().status,'killed');
          assert.equal(getEntry().cancelSource.seq,cancelSeq);
          assert.match(getEntry().text,/部分成果/);
          assert.equal(visible('carry_cancel'),false);
          parent.session.append('turn/end',{turn:2,reason:{kind:'completed'}});
          parent.session.append('turn/start',{turn:3});
          const answer={id:'late-answer',source:{kind:'user'},content:[{type:'text',text:'不允许修改'}]};
          emitter.emit('agent/inbox/claimed',{agent:parent,message:answer,turn:3});
          parent.session.append('user/message',answer);
          await assert.rejects(tool('carry_correct').execute({commandId:naturalId,questionId:question.id},{agent:parent,signal}),/委托已结束/);
          assert.equal(definitions.get('carry-continue').handler({agent:parent,rawInput:naturalId,signal}).kind,'error');
          assert.equal(jobs.records.size,1);
          return;
        }
        assert.equal(agents.size,1);
        await shutdown();
        await installCarry(ctx,{stateFile,memoryRoot,memoryMaintenancePreset:'fixture',memoryMaintenanceProvider:'fixture',memoryMaintenanceModel:'fixture'},writeRecord);
        assert.equal(getEntry().status,'waiting');
        const notReady=definitions.get('carry-continue').handler({agent:parent,rawInput:naturalId,signal});
        assert.equal(notReady.kind,'error');
        assert.equal(jobs.records.size,1);
        parent.session.append('turn/start',{turn:2});
        const answer={id:'answer',source:{kind:'user'},content:[{type:'text',text:'不允许修改正式数据。'}]};
        emitter.emit('agent/inbox/claimed',{agent:parent,message:answer,turn:2});
        const answerSeq=parent.session.seq;
        parent.session.append('user/message',answer);
        const actual=JSON.parse((await tool('carry_tasks').execute({commandId:naturalId},{agent:parent,signal})).text);
        assert.equal(actual.questions[0].question,question.question);
        await assert.rejects(tool('carry_correct').execute({commandId:naturalId,questionId:'foreign'},{agent:parent,signal}),/不属于本委托/);
        await assert.rejects(tool('carry_correct').execute({commandId:naturalId,questionId:question.id,target:'cognition'},{agent:parent,signal}),/不一致/);
        const reply=await tool('carry_correct').execute({commandId:naturalId,questionId:question.id},{agent:parent,signal,callId:'answer-call'});
        assert.match(reply.text,/实际用户答复已保存/);
        parent.session.append('turn/end',{turn:2,reason:{kind:'completed'}});
        assert.equal(jobs.records.size,2);
        await jobs.records.get('carry-stub-2').done;
        assert.equal(getEntry().status,'completed');
        assert.equal(getEntry().questions[0].answerSourceSeq,answerSeq);
        assert.equal(getEntry().text,'已根据用户答复重新检视，保持正式数据不变。');
        assert.deepEqual(calls.map(c=>c.source.step),[1,2,3,4,1,2,3,4,4]);
        assert.match(calls.at(-1).content.map(b=>b.text??'').join('\n'),/是否允许修改正式数据/);
        assert.match(calls.at(-1).content.map(b=>b.text??'').join('\n'),/不允许修改正式数据/);
        assert.equal(created.length,2);
        return;
      }
      await finalStarted.promise;
      parent.session.append('turn/start',{turn:2});
      const correction={id:'correction',source:{kind:'user'},content:[{type:'text',text:'最新纠正：保留原有功能'}]};
      emitter.emit('agent/inbox/claimed',{agent:parent,message:correction,turn:2});
      parent.session.append('user/message',correction);
      assert.equal(visible('carry_correct'),true);
      const update=await tool('carry_correct').execute({commandId:naturalId,target:'all'},{agent:parent,signal});
      assert.match(update.text,/纠正已保存/);
      assert.equal(injected.length,1);
      assert.equal(injected[0].id,created[1].id);
      parent.session.append('turn/end',{turn:2,reason:{kind:'completed'}});
      finishOld.resolve();
      const job=jobs.records.get('carry-stub-1');
      const result=await job.done;
      assert.equal(result.status,'completed',JSON.stringify(result));
      const view=projections.get('carryView');
      const entry=view.wire.view(parent.session.snapshotEvents().reduce(view.apply,view.init()))[naturalId];
      assert.equal(entry.rawInput,rawInput);
      assert.equal(entry.request.instruction,args.instruction);
      assert.equal(entry.request.sourceCallId,'natural-call');
      assert.equal(entry.corrections.length,1);
      assert.equal(entry.deliverySource.correctionSeq,entry.corrections[0].seq);
      assert.deepEqual(entry.content,attachments);
      assert.equal(created.length,2);
      assert.equal(calls.length,9);
      assert.deepEqual(calls.map(call=>call.source.step),[1,2,3,4,1,2,3,4,4]);
      assert.match(calls[1].content[0].text,/助手整理的工作说明/);
      assert.deepEqual(calls[1].content.slice(1),attachments);
      assert.match(calls.at(-1).content.map(b=>b.text??'').join('\n'),/最新纠正：保留原有功能/);
      assert.equal(entry.text,'按照最新纠正重新验收的结果');
      assert.equal(job.output,entry.text);
      assert.ok(!parent.session.snapshotEvents().some(e=>e.type==='plugin:carry/view'&&e.data.kind==='settled'&&e.data.text==='过时的验收结果'));
      return;
    }
    const definition = definitions.get('carry');
    assert.equal(definition.name, 'carry');
    assert.equal(definition.input.attachments, true);
    parent.session.append('sandbox/mode', { mode });
    parent.session.append('command/run', {
      commandId: 'before-1', name: 'carry', args: '较早前文', source: { kind: 'user' },
    });
    parent.session.append('command/run', {
      commandId: 'before-2', name: 'carry', args: '最近前文 {{literal}}', source: { kind: 'user' },
    });
    parent.session.append('command/run', {
      commandId: 'other', name: 'something-else', args: '其他命令', source: { kind: 'user' },
    });
    parent.session.append('command/run', { commandId: 'carry-1', name: 'carry', args: rawInput, source: { kind: 'user' } });
    const submitSignal = new AbortController();
    const invocation = { agent: parent, rawInput, commandId: 'carry-1', attachments, signal: submitSignal.signal };
    const response = await definition.handler(invocation);
    assert.equal(response.kind, 'success');
    if (attachments.length) {
      const saved = parent.session.snapshotEvents().find(event => event.type === 'plugin:carry/view' && event.data.kind === 'input');
      assert.deepEqual(saved?.data.content, attachments);
    }
    assert.match(response.text, /已受理.*carry-stub-1/);
    assert.equal(calls.length, 0);
    const duplicate = await definition.handler(invocation);
    assert.match(duplicate.text, /正在处理.*carry-stub-1/);
    assert.equal(jobs.records.size, 1);
    let job = jobs.records.get('carry-stub-1');
    assert.equal(job.owner, parent.id);
    submitSignal.abort();
    firstAgent.resolve();
    if (restartAt) {
      await suspended.promise;
      await shutdown();
      const view = projections.get('carryView');
      const state = parent.session.snapshotEvents().reduce(view.apply, view.init());
      assert.equal(view.wire.view(state)['carry-1'].status, 'interrupted');
      await installCarry(ctx, { stateFile, memoryRoot, memoryMaintenancePreset:'fixture',memoryMaintenanceProvider:'fixture',memoryMaintenanceModel:'fixture' }, writeRecord);
      assert.equal(calls.length, restartAt);
      const continued = definitions.get('carry-continue').handler({
        agent: parent, rawInput: 'all', signal: new AbortController().signal,
      });
      assert.equal(continued.kind, 'success');
      job = jobs.records.get('carry-stub-2');
    }
    const result = await job.done;
    if(stageWait){
      const getEntry=()=>{const view=projections.get('carryView');return view.wire.view(parent.session.snapshotEvents().reduce(view.apply,view.init()))['carry-1'];};
      assert.equal(result.status,'completed');
      if(stageWait==='race'){
        assert.equal(getEntry().status,'completed');
        assert.deepEqual(calls.map(c=>c.source.step),[1,2,3,4,4,1,2,3,4]);
        assert.match(calls[4].content.map(b=>b.text??'').join('\n'),/只使用测试数据/);
        return;
      }
      assert.equal(getEntry().status,'waiting');
      const expected=stageWait==='plan'?[1,2,3,4,1,2]:stageWait==='independent'?[1,2,3,4,1,2,3,4]:[1,2,3,4];
      assert.deepEqual(calls.map(c=>c.source.step),expected);
      assert.equal(created.length,stageWait==='plan'||stageWait==='independent'?2:1);
      if(stageWait==='cognition-empty')assert.equal(getEntry().text,'');
      else assert.ok(getEntry().text);
      const q=getEntry().questions[0];
      if(stageWait!=='independent')assert.deepEqual(getEntry().waitingFor,[q.id]);
      async function reply(question,commandId,text){
        const rawInput=question.id+' '+text;
        parent.session.append('command/run',{commandId,name:'carry-answer',args:rawInput,source:{kind:'user'}});
        const value=await definitions.get('carry-answer').handler({agent:parent,rawInput,commandId,attachments:[],signal:new AbortController().signal});
        assert.equal(value.kind,'success',JSON.stringify(value));
      }
      await reply(q,'stage-answer','只使用测试数据');
      assert.equal(jobs.records.size,2);
      assert.equal((await jobs.records.get('carry-stub-2').done).status,'completed');
      if(stageWait==='plan'){
        assert.equal(getEntry().status,'waiting');
        assert.deepEqual(calls.map(c=>c.source.step),[1,2,3,4,1,2,2,3,4]);
        const independent=getEntry().questions[1];
        assert.equal(independent.answerRecordSeq,undefined);
        assert.match(calls[6].content.map(b=>b.text??'').join('\n'),/只使用测试数据/);
        await reply(independent,'independent-answer','使用调查结果');
        assert.equal((await jobs.records.get('carry-stub-3').done).status,'completed');
        assert.deepEqual(calls.map(c=>c.source.step),[1,2,3,4,1,2,2,3,4,4]);
      }else if(stageWait==='independent'){
        assert.deepEqual(calls.map(c=>c.source.step),[1,2,3,4,1,2,3,4,4]);
      }else{
        assert.deepEqual(calls.map(c=>c.source.step),[1,2,3,4,4,1,2,3,4]);
        assert.match(calls[4].content.map(b=>b.text??'').join('\n'),/只使用测试数据/);
      }
      assert.equal(getEntry().status,'completed');
      assert.equal(getEntry().text,'已按执行确认原样交付');
      assert.equal(created.length,2);
      return;
    }
    if(deliveryFault){
      const getEntry=()=>{const view=projections.get('carryView');return view.wire.view(parent.session.snapshotEvents().reduce(view.apply,view.init()))['carry-1'];};
      assert.equal(result.status,'failed');
      const previous=getEntry();
      if(deliveryFault==='flush'){
        assert.equal(previous.status,'interrupted');
        assert.match(previous.statusDetail,/未确认保存/);
        assert.equal(previous.text,'已按执行确认原样交付');
        assert.ok(previous.deliverySource);
      }else{
        assert.equal(previous.status,'failed');
        assert.equal(previous.workResult.text,'本轮回复 7');
        assert.ok(previous.workResult.source);
      }
      assert.equal(definitions.get('carry-continue').handler({agent:parent,rawInput:'carry-1',signal:new AbortController().signal}).kind,'success');
      if(deliveryFault==='flush')assert.equal(getEntry().previousDelivery.text,previous.text);
      const retried=await jobs.records.get('carry-stub-2').done;
      assert.equal(retried.status,'completed',JSON.stringify(retried));
      assert.equal(getEntry().status,'completed');
      assert.equal(getEntry().text,'已按执行确认原样交付');
      assert.deepEqual(calls.map(c=>c.source.step),deliveryFault==='flush'?[1,2,3,4,1,2,3,4]:[1,2,3,4,1,2,3,4,4]);
      assert.equal(created.length,2);
      return;
    }
    assert.equal(result.status, 'completed', JSON.stringify(result));
    if(questionMode){
      const getEntry=()=>{const view=projections.get('carryView');return view.wire.view(parent.session.snapshotEvents().reduce(view.apply,view.init()))['carry-1'];};
      assert.equal(getEntry().status,'waiting');
      const q=getEntry().questions[0];
      assert.match(job.output,new RegExp('/carry-answer '+q.id));
      const definition=definitions.get('carry-answer');
      const rawInput=q.id+' 不允许修改正式数据。';
      const input={agent:parent,rawInput,commandId:'reply',attachments:[],signal:new AbortController().signal};
      assert.equal((await definition.handler(input)).kind,'error');
      parent.session.append('command/run',{commandId:'reply',name:'carry-answer',args:rawInput,source:{kind:'user'}});
      assert.equal((await definition.handler(input)).kind,'success');
      assert.equal(jobs.records.size,2);
      await jobs.records.get('carry-stub-2').done;
      assert.equal(getEntry().status,'completed');
      assert.equal(getEntry().text,'已根据用户答复重新检视，保持正式数据不变。');
      assert.match(calls.at(-1).content.map(b=>b.text??'').join('\n'),/不允许修改正式数据/);
      assert.deepEqual(calls.map(c=>c.source.step),[1,2,3,4,1,2,3,4,4]);
      assert.equal(created.length,2);
      return;
    }
    const view = projections.get('carryView');
    const state = parent.session.snapshotEvents().reduce(view.apply, view.init());
    const delegation = view.wire.view(state)['carry-1'];
    assert.equal(delegation.status, 'completed');
    assert.deepEqual(delegation.content, attachments);
    assert.deepEqual(delegation.tasks.map(task => task.role), ['cognition', 'execution']);
    assert.equal(created.length, 2);
    assert.deepEqual(inheritedDirectories, created.map(task => ({ id: task.id, path: effectiveCwd })));
    for (const task of delegation.tasks) {
      const child = cold.get(task.id).session;
      assert.equal(task.parentId, parent.id);
      assert.equal(child.header.parentSession, parent.id);
      assert.equal(child.header.isSeeded, false);
      assert.equal(child.header.origin, undefined);
      assert.equal(child.header.delegationDepth, 0);
      assert.ok(!child.snapshotEvents().some(event => event.type === 'subagent/descriptor'));
      assert.ok(child.snapshotEvents().some(event => event.type === 'plugin:carry/task-origin' && event.data.originId === parent.id));
    }
    const [cognition, execution] = created.map(task => calls.filter((call, index) => call.child === task.id && index !== restartAt - 1));
    if (restartAt) { assert.deepEqual(calls[restartAt].content.slice(0,-1), calls[restartAt - 1].content); assert.match(calls[restartAt].content.at(-1).text, /依据本阶段原始任务要求/); }
    assert.equal(brainReads.size, 0);
    assert.equal(memoryContexts.size, 3);
    for (const value of memoryContexts.values()) { const actual=typeof value.text==='function'?value.text():value.text;assert.ok(actual.includes('新记忆正文 {{literal}}')); assert.equal(value.interpolate, false); }
    const cognitionBoundary = sections.get(created[0].id);
    const executionBoundary = sections.get(created[1].id);
    assert.equal(cognitionBoundary?.order, 81);
    assert.equal(cognitionBoundary?.interpolate, false);
    assert.match(cognitionBoundary?.text ?? '', /Carry 认知工作/);
    assert.match(cognitionBoundary?.text ?? '', /用户不直接阅读；不在回复中向用户发问、寒暄或征询确认/);
    assert.equal(executionBoundary?.order, 81);
    assert.equal(executionBoundary?.interpolate, false);
    assert.match(executionBoundary?.text ?? '', /Carry 执行工作/);
    assert.match(executionBoundary?.text ?? '', /仅最终交付轮直接面向用户回复/);
    assert.equal(cognition.length, 4);
    assert.equal(execution.length, 4);
    assert.ok(calls.every(call => call.source.kind === 'carry-step'));
    assert.ok(cognition[1].content[0].text.startsWith('<stage_materials>\n## 用户原话\n\n' + rawInput + '\n</stage_materials>\n\n## 目标'));
    assert.deepEqual(cognition[1].content.slice(1), attachments);
    assert.deepEqual(calls.find(call => call.child === created[1].id && call.source.step === 1).content.slice(1), attachments);
    if (rawInput) {
      assert.equal(cognition.filter(call => call.content[0].text.includes(rawInput)).length, 2);
      assert.ok(cognition[3].content[0].text.includes('用户原话\n\n'+rawInput));
    }
    assert.match(cognition[2].content[0].text,/待检视的认知成果/);
    assert.match(cognition[3].content[0].text,/原认知成果/);
    assert.match(cognition[3].content[0].text,/认知检视及实际修订/);
    assert.match(execution[3].content[0].text,/认知确认形成的委托/);
    assert.match(execution[3].content[0].text,/本轮直接面向用户交付最终回复正文，用户是实际读者/);
    const planPrompt = calls.find(call => call.child === created[1].id && call.source.step === 1).content[0].text;
    assert.ok(planPrompt.startsWith('<stage_materials>\n## 用户原话\n\n' + rawInput + '\n\n## 认知确认形成的委托\n\n来源：会话 '));
    assert.ok(planPrompt.includes('\n\n认知定稿：精确交接\n保留换行\n</stage_materials>\n\n## 目标'));
    if (rawInput) { assert.ok(execution[0].content[0].text.includes(rawInput)); assert.ok(execution[3].content[0].text.includes(rawInput)); }
    assert.equal(recentContext, '最近一次 Carry 用户消息\n最近前文 {{literal}}\n\n委托状态：running；阶段：正在受理');
    assert.equal(contexts.get(created[0].id).interpolate, false);
    assert.equal(contexts.has(created[1].id), false);
    assert.deepEqual(historyReads[0].messages.map(item => item.text), ['较早前文', '最近前文 {{literal}}']);
    assert.equal(job.output, '已按执行确认原样交付');
    assert.equal(delegation.text, job.output);
    assert.deepEqual(job.progress.slice(1), [
      '认知准备', '认知', '认知自检', '认知确认',
      '计划', '计划自检', '计划确认并执行', '执行确认',
    ].slice(restartAt ? restartAt - 1 : 0));
    assert.equal(agents.size, 1);
  } finally {
    firstAgent.resolve();
    finishOld.resolve();
    await shutdown();
    await unlink(stateFile).catch(error => { if (error.code !== 'ENOENT') throw error; });
    await rm(memoryRoot, { recursive: true, force: true });
    await unlink(join(temp,'diagnostics.jsonl')).catch(error=>{if(error.code!=='ENOENT')throw error;});
    await rmdir(temp);
  }
}

test('默认 /carry 创建两个新会话，逐轮发送八条消息并直接交付', async () => {
  await runNativeEntry('workspace-write');
});

test('关闭后显示中断，手动继续沿用 DSH 会话且跳过已完成轮次', async () => {
  await runNativeEntry('workspace-write', [], '重启前的委托', 3);
});

test('执行轮中断时沿用原执行会话和原附件，其余已完成轮次不重发', async () => {
  await runNativeEntry('workspace-write', [{ type: 'file', attachment: { attachmentId: 'file-id', name: 'report.txt' } }], '重启前的委托', 5);
});

test('原会话只读时仍完成八轮，两个任务继承 DSH 只读权限', async () => {
  await runNativeEntry('read-only');
});

test('原生附件按顺序送到认知和执行会话', async () => {
  await runNativeEntry('workspace-write', [
    { type: 'image', attachment: { attachmentId: 'image-id', mediaType: 'image/png' } },
    { type: 'file', attachment: { attachmentId: 'file-id', name: 'report.txt' } },
  ]);
});

test('只有附件的委托也能送入两个会话', async () => {
  await runNativeEntry('workspace-write', [
    { type: 'file', attachment: { attachmentId: 'file-id', name: 'report.txt' } },
  ], '');
});

test('原生记忆入口向独立服务提交 explicit、note 及手动扫描，无本地维护者', {timeout:5000}, async () => {
  await runNativeEntry('workspace-write', [], '', 0, true);
});
test('自然委托保留原话和附件；末轮晚到纠正定向通知并只重做验收', {timeout:5000}, async()=>{
  await runNativeEntry('workspace-write',[{type:'file',attachment:{attachmentId:'file-id',name:'report.txt'}}],'自然委托的原始文字',0,false,true);
});
test('待决定问题持久保存，原助手重开后自然答复并仅重新验收', {timeout:5000}, async()=>{
  await runNativeEntry('workspace-write',[],'先调查，正式数据是否修改待决定',0,false,true,true);
});
test('未启用自然入口的显式委托可通过真实 /carry-answer 答复', {timeout:5000}, async()=>{
  await runNativeEntry('workspace-write',[],'先调查，正式数据是否修改待决定',0,false,false,true);
});
test('取消已等待的委托保留部分结果并拒绝迟到答复自动恢复', {timeout:5000}, async()=>{
  await runNativeEntry('workspace-write',[],'先调查，正式数据是否修改待决定',0,false,true,'cancel');
});
test('原助手最终交付flush失败，保留实际E4并继续时零额外模型轮', {timeout:5000}, async()=>{
  await runNativeEntry('workspace-write',[],'先调查再交付',0,false,false,false,'flush');
});
test('E4无正文时保留E3实际成果，明确继续只补最终验收', {timeout:5000}, async()=>{
  await runNativeEntry('workspace-write',[],'先调查再交付',0,false,false,false,'empty');
});
for(const scenario of ['cognition','cognition-empty','plan','independent','race']){
  test('阶段等待及答复恢复：'+scenario,{timeout:5000},async()=>{
    await runNativeEntry('workspace-write',[],'调查真实数据并据决定执行',0,false,false,false,false,scenario);
  });
}