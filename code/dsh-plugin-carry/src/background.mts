import type { JobId, JobOutcome, JobRegistry } from '@deepseek-ai/dsh-jobs';
import type { CommandResult } from '@deepseek-ai/dsh-commands';
import type { CarryCommand, RunCarry } from './types.mts';
import { publishCarryView,readCarryEntries, type CarryLogWriter } from './carry-view.mts';
import { correctionWatermark } from './corrections.mts';
import { pendingQuestions,questionsBlockingWait } from './questions.mts';

declare module '@deepseek-ai/dsh-jobs' {
  interface JobKindMap {
    carry: 'carry';
  }
}

const oneDay = 24 * 60 * 60 * 1000;

export function createCarryJobs(jobs: JobRegistry, runCarry: RunCarry, lifetime: AbortSignal, writeRecord: CarryLogWriter, flush?: (command:CarryCommand)=>Promise<boolean>) {
  const active = new Map<string, JobId>();
  const running = new Set<Promise<JobOutcome>>();
  const runningById=new Map<JobId,Promise<JobOutcome>>();

  function submit(command: CarryCommand): CommandResult {
    command.signal.throwIfAborted();
    lifetime.throwIfAborted();
    // 同一次提交的重试复用任务；不同提交保留各自的原话和附件。
    const key = JSON.stringify([command.sessionId, command.commandId]);
    const existing = active.get(key);
    if (existing) return { kind: 'success', text: '这件委托正在处理。' + existing };

    // 在插件的 DSH 服务上挂载本次控制器；任务本身由原会话持有。
    const detach = jobs.attachController('carry');
    // 用 DSH 后台任务的所有权、进度、取消和输出。
    const spec: Parameters<typeof jobs.start>[0] = {
      kind: 'carry',
      owner: command.sessionId,
      label: '/carry ' + command.rawInput.trim().replace(/\s+/g, ' ').slice(0, 100),
      run(job) {
        const cancellation = new AbortController();
        let hostTeardown = false, userStopped=false;
        const signal = AbortSignal.any([lifetime, cancellation.signal]);
        const progress = (phase: string) => {
          job.updateProgress(phase);
          publishCarryView(command, { kind: 'phase', phase }, writeRecord);
        };
        if (command.taskIds) publishCarryView(command, { kind: 'job', jobId: job.id }, writeRecord);
        progress('正在委派');
        const done = Promise.resolve().then(async (): Promise<JobOutcome> => {
          let finalResult:Extract<Awaited<ReturnType<RunCarry>>,{status:'completed'}>|undefined; let deliveryConfirmed=false;
          let earlyWait:Extract<Awaited<ReturnType<RunCarry>>,{status:'waiting'}>|undefined;
          try {
            signal.throwIfAborted();
            let result=await runCarry({...command,signal,onProgress:progress});
            // Recheck the actual affected phase for a newly saved reply or
            // late correction. Each retry must make observable source progress.
            const rechecked=new Set<string>();
            while(true){
              signal.throwIfAborted();
              let key:string;
              if(result.status==='completed'&&command.taskIds&&correctionWatermark(command)>(result.source.correctionSeq??-1)){
                key=JSON.stringify(['delivery',result.source.correctionSeq??-1,correctionWatermark(command)]);
                progress('根据最新纠正重新验收');
              }else if(result.status==='waiting'&&result.questionIds?.length&&
                !questionsBlockingWait(command.parent.session.snapshotEvents(),command.commandId,result.questionIds).length){
                key=JSON.stringify([result.step,result.questionIds,result.partial?.source.correctionSeq??-1]);
              }else break;
              if(rechecked.has(key))throw new Error('已取得答复或纠正但尚未形成新的阶段成果，可继续核对');
              rechecked.add(key);
              result=await runCarry({...command,signal,onProgress:progress});
            }
            signal.throwIfAborted();
            if(result.status==='waiting'&&result.questionIds?.length){
              earlyWait=result;
              const waitingFor=[...result.questionIds];
              const pending=questionsBlockingWait(command.parent.session.snapshotEvents(),command.commandId,waitingFor);
              const detail=result.reason;
              const text=result.partial?.text??'';
              publishCarryView(command,{kind:'settled',status:'waiting',text,source:result.partial?.source,detail,waitingFor},writeRecord);
              if(flush&&!await flush(command))throw new Error('等待状态未确认保存'); deliveryConfirmed=true;
              if(readCarryEntries(command.parent.session.snapshotEvents())[command.commandId]?.status==='killed')return {status:'killed',detail:'委托已取消'};
              job.append([detail,text,...pending.map(q=>q.question+'\n/carry-answer '+q.id+' <实际答复>')].filter(Boolean).join('\n\n'),{channel:'stdout'});
              return {status:'completed',detail:'本次运行已结束，委托等待用户决定'};
            }
            if (result.status === 'completed') {
              finalResult=result;
              const pending=command.taskIds?pendingQuestions(command.parent.session.snapshotEvents(),command.commandId):[];
              if(pending.length){
                // The execution has settled; the user task remains open.
                // Preserve actual partial delivery and wait in durable history.
                publishCarryView(command,{kind:'settled',status:'waiting',text:result.text,source:result.source},writeRecord);
                if(flush&&!await flush(command))throw new Error('等待状态未确认保存'); deliveryConfirmed=true;
                // Cancellation can arrive while the waiting record is flushed.
                if(readCarryEntries(command.parent.session.snapshotEvents())[command.commandId]?.status==='killed'){
                  job.append(result.text,{channel:'stdout'});
                  return {status:'killed',detail:'委托已取消，保留实际已有成果'};
                }
                const detail='等待用户决定：\n'+pending.map(q=>q.question+'\n/carry-answer '+q.id+' <实际答复>').join('\n\n');
                job.append(result.text+'\n\n'+detail,{channel:'stdout'});
                return {status:'completed',detail:'本次运行已结束，委托等待用户决定'};
              }
              // 输出写入原会话的后台任务详情，供桌面端展开查看。
              publishCarryView(command, { kind: 'settled', status: 'completed', text: result.text,source:result.source }, writeRecord);
              if(flush&&!await flush(command))throw new Error('交付状态未确认保存'); deliveryConfirmed=true;
              job.append(result.text, { channel: 'stdout' });
              return { status: 'completed', detail: '已完成，展开任务查看结果' };
            }
            const detail = result.step + '：' + result.reason;
            publishCarryView(command, { kind: 'settled', status: 'failed', text: detail }, writeRecord);
            job.append(detail, { channel: 'stderr' });
            return { status: 'failed', detail };
          } catch (error) {
            if(earlyWait&&deliveryConfirmed)return {status:'failed',detail:'原助手阶段等待已保存，后台输出异常：'+String(error)};
            if(earlyWait){
              const current=readCarryEntries(command.parent.session.snapshotEvents())[command.commandId];
              if(current?.status==='killed')return {status:'killed',detail:'委托已取消'};
              const detail='阶段等待状态未确认保存，可继续核对：'+String(error);
              try{
                publishCarryView(command,{kind:'settled',status:'interrupted',text:earlyWait.partial?.text??'',source:earlyWait.partial?.source,detail,waitingFor:[...(earlyWait.questionIds??[])]},writeRecord);
                if(flush&&!await flush(command))job.append('中断记录也尚未确认保存',{channel:'stderr'});
              }catch(persistError){job.append('中断记录也尚未确认保存：'+String(persistError),{channel:'stderr'});}
              job.append(detail,{channel:'stderr'});return {status:'failed',detail};
            }
            if(finalResult&&deliveryConfirmed)return {status:'failed',detail:'原助手交付已保存，后台运行输出发生错误：'+String(error)};
            if(finalResult&&command.taskIds){
              // The final child output is already durable. A parent flush failure
              // must not erase it or claim that delivery was confirmed.
              const current=readCarryEntries(command.parent.session.snapshotEvents())[command.commandId];
              if(current?.status==='killed')return {status:'killed',detail:'委托已取消，保留实际已有成果'};
              const detail='原助手交付状态未确认保存，可继续核对并交付原成果：'+String(error);
              try{
                publishCarryView(command,{kind:'settled',status:'interrupted',text:finalResult.text,source:finalResult.source,detail},writeRecord);
                if(flush&&!await flush(command))job.append('中断记录也尚未确认保存。\n',{channel:'stderr'});
              }catch(persistError){job.append('中断记录也尚未确认保存：'+String(persistError)+'\n',{channel:'stderr'});}
              job.append(detail+'\n\n'+finalResult.text,{channel:'stderr'});
              return {status:'failed',detail};
            }
            if (signal.aborted) {
              const interrupted = !!command.taskIds && (hostTeardown || (lifetime.aborted && !cancellation.signal.aborted));
              const stopped=!!command.taskIds&&userStopped;
              const detail = stopped ? 'Carry 委托已停止，可以继续' : interrupted ? 'Carry 委托已中断，可以继续' : 'Carry 委托已取消';
              const current=readCarryEntries(command.parent.session.snapshotEvents())[command.commandId];
              publishCarryView(command, { kind: 'settled', status: stopped?'stopped':interrupted?'interrupted':'killed', text:current?.text??'', source:current?.deliverySource, detail }, writeRecord);
              if(flush&&!await flush(command))throw new Error('停止或中断状态未确认保存');
              return { status: 'killed', detail };
            }
            const detail = error instanceof Error ? error.message : String(error);
            publishCarryView(command, { kind: 'settled', status: 'failed', text: detail }, writeRecord);
            job.append(detail, { channel: 'stderr' });
            return { status: 'failed', detail };
          }
        });
        running.add(done);
        runningById.set(job.id,done);
        const forget = () => {
          running.delete(done);
          runningById.delete(job.id);
          if (active.get(key) === job.id) active.delete(key);
        };
        void done.then(forget, forget);
        return { done, cancel(reason) {
          // DSH 会注明宿主或原会话正在关闭，和用户主动取消区分。
          userStopped=reason==='carry-stop';
          hostTeardown = reason === 'owner disposed' || reason === 'jobs service disposed';
          cancellation.abort();
        } };
      },
    };
    let id: JobId;
    try {
      id = jobs.start(spec);
    } catch (error) {
      detach();
      throw error;
    }
    active.set(key, id);

    // 告诉 DSH 完成状态由后台任务这一侧收集，避免额外唤醒原聊天的模型。
    void (async () => {
      while (!lifetime.aborted) {
        const status = await jobs.wait(id, oneDay, command.sessionId, lifetime);
        if (status.status !== 'running' && status.status !== 'stopping') return;
      }
    })().then(detach, detach);

    return { kind: 'success', text: 'Carry 已受理。可在助手和工作台查看进度 ' + id };
  }

  async function resumeWaiting(command:CarryCommand,canResume:()=>boolean):Promise<CommandResult>{
    const key=JSON.stringify([command.sessionId,command.commandId]);
    const previous=active.get(key);
    if(previous){
      // A reply can arrive while the previous waiting result is still being
      // flushed. Do not mistake that live job for the next execution.
      const done=runningById.get(previous);
      if(done)await done;
      else return {kind:'success',text:'已有运行正在结算，请在状态更新后继续'};
    }
    command.signal.throwIfAborted();lifetime.throwIfAborted();
    if(!canResume())return {kind:'success',text:'已保存，等待其他答复或已有工作正在处理'};
    return submit(command);
  }
  function stop(sessionId:CarryCommand['sessionId'],commandId:string):CommandResult{
    const id=active.get(JSON.stringify([sessionId,commandId]));
    if(!id)return {kind:'error',text:'当前没有正在运行的委托'};
    const result=jobs.kill(id,sessionId,'carry-stop');
    return result==='requested'?{kind:'success',text:'已请求停止，正在收尾并保留已有成果。'}:{kind:'error',text:'当前运行已经结束，请查看任务状态。'};
  }
  return { submit,resumeWaiting, stop, isActive: (sessionId: string, commandId: string) => active.has(JSON.stringify([sessionId, commandId])),
    drain: () => Promise.allSettled(running) };
}
