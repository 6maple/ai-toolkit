import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { pluginRecordOf } from '@deepseek-ai/dsh-session-store';
import { createNativeExplicitIngress } from './memory-native-submission.mts';
import { isOriginalAssistant } from './work-role.mts';
import type { CarryLogWriter } from './carry-view.mts';
import { submitScan } from '../../carry-memory-cli/src/inbox.mjs';
import { createReceiptReader, recentReceipts } from '../../carry-memory-cli/src/receipts.mjs';

export function createExternalMemoryRuntime({ctx,root,signal,writeRecord,readImage,intervalMs=3000}:{
  ctx:Context;root:string;signal:AbortSignal;writeRecord:CarryLogWriter;
  readImage?:Parameters<typeof createNativeExplicitIngress>[3];intervalMs?:number;
}){
  const explicit=createNativeExplicitIngress(ctx,root,signal,readImage);
  const readReceipts=createReceiptReader(root,'dsh');
  let active:Promise<void>|undefined,stopped=false;
  const pendingFlush=new WeakSet<Agent>();
  function assertRoot(agent:Agent){
    signal.throwIfAborted();
    if(!isOriginalAssistant(agent.session)||ctx.agents.get(agent.id)!==agent)throw Error('Not the original assistant');
  }
  async function maintain(agent:Agent){
    assertRoot(agent);
    if(!await ctx.sessions.flush(agent.session))throw Error('Original session not durably saved');
    const id=await submitScan(root);
    return '已受理手动扫描请求 '+id+'，实际结果请通过 /carry-memory-status 或 carry-memory status '+id+' 查询。';
  }
  async function submitExplicit(agent:Agent,key:string,text:string,note?:string){
    const result=await explicit.submitExplicit(agent,key,text,note);void kick();return result;
  }
  function kick(){
    if(stopped||signal.aborted)return Promise.resolve();
    if(active)return active;
    active=(async()=>{
      const rows=await readReceipts();
      for(const agent of ctx.agents.list()){
        if(!isOriginalAssistant(agent.session))continue;
        if(pendingFlush.has(agent)){
          if(!await ctx.sessions.flush(agent.session))continue;
          pendingFlush.delete(agent);
        }
        const seen=new Set(agent.session.snapshotEvents().flatMap(e=>{
          const r=pluginRecordOf(e);
          if(r?.type!=='plugin:carry/memory-batch'||!r.data||typeof r.data!=='object')return [];
          const data=r.data as {requestId?:string;receiptUpdatedAt?:string};
          return data.requestId&&data.receiptUpdatedAt?[data.requestId+':'+data.receiptUpdatedAt]:[];
        }));
        for(const row of rows){
          if(signal.aborted||stopped)return;
          if(row.owner!==agent.id||seen.has(row.id+':'+row.updatedAt))continue;
          writeRecord(agent.session,'plugin:carry/memory-batch',{
            positions:{},maintenanceSession:row.maintenanceSession??'',report:(row.state==='completed'?'':'记忆维护未完成：')+(row.report??row.state),
            remaining:row.state!=='completed',finishedAt:Date.parse(row.updatedAt),requestId:row.id,receiptUpdatedAt:row.updatedAt,
          });
          pendingFlush.add(agent);
          if(!await ctx.sessions.flush(agent.session))break;
          pendingFlush.delete(agent);
        }
      }
    })().catch(error=>{ctx.logger?.warn('Carry memory receipt: '+String(error))}).finally(()=>{active=undefined});
    return active;
  }
  const timer=setInterval(()=>{void kick()},intervalMs).unref();
  return {maintain,submitExplicit,explicitRequest:explicit.explicitRequest,supportsNotes:true,kick,status:()=>recentReceipts(root),async stop(){stopped=true;clearInterval(timer);await active}};
}
