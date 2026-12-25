import type { Agent } from '@deepseek-ai/dsh-agent';
import type { Context } from '@deepseek-ai/cordis';
import type { SessionEvent } from '@deepseek-ai/dsh-session';
import { isWorkEvent } from './memory-evidence.mts';
import { pluginRecordOf } from '@deepseek-ai/dsh-session-store';
import { buildMemoryBatch } from './memory-materials.mts';
import { memorySourceText } from './memory-maintenance.mts';
import { isOriginalAssistant } from './work-role.mts';
import { nativeSubmissionStatus, submitNativeMemory } from '../../carry-memory-cli/src/native-submission.mjs';

type NativeImage={type:'image';data:string;mimeType:string};

// Reuse the original host's evidence and source validation. Attachments
// are obtained through the host's attachment service, before acknowledging.
export function createNativeExplicitIngress(ctx:Context,root:string,signal:AbortSignal,
  readImage?:(ref:unknown)=>Promise<{data:Uint8Array;ref:{mediaType:string}}>) {
  function explicitRequest(owner:string,seq:number) {
    return nativeSubmissionStatus(root,JSON.stringify(['dsh',owner,seq]));
  }
  async function submitExplicit(agent:Agent,sourceKey:string,sourceText:string,note?:string) {
    signal.throwIfAborted();
    if(!isOriginalAssistant(agent.session)||ctx.agents.get(agent.id)!==agent)throw Error('Invalid original assistant');
    const events=agent.session.snapshotEvents();
    if(!await ctx.sessions.flush(agent.session))throw Error('Original session not durably saved');
    signal.throwIfAborted();
    const [owner,seq]=JSON.parse(sourceKey) as [string,number];
    const event=events[seq];
    if(owner!==agent.id||JSON.stringify([owner,seq])!==sourceKey||!Number.isSafeInteger(seq)||
        seq<agent.session.inheritedEventCount||event?.seq!==seq||
        memorySourceText(event)!==sourceText||!sourceText.trim())throw Error('Invalid original user message');
    const cwd=agent.session.header.cwd;
    if(!cwd)throw Error('Original workspace missing');
    let from=seq;
    for(let i=seq-1;i>=agent.session.inheritedEventCount;i--){
      if(memorySourceText(events[i])!==undefined){from=i;break;}
    }
    const related=events.find(e=>{
      if(e.seq<=seq||event.type!=='command/run')return false;
      const record=pluginRecordOf(e);
      if(record?.type!=='plugin:carry/view'||!record.data||typeof record.data!=='object')return false;
      const data=record.data as {kind?:string;commandId?:string;request?:{seq?:number}};
      return data.kind==='input'&&data.commandId===event.data.commandId&&data.request?.seq===seq;
    });
    const before=note===undefined?(related?related.seq+1:seq+1):events.length;
    const source={id:owner,cwd,origin:true,events:events.slice(0,before),inheritedEventCount:agent.session.inheritedEventCount};
    const batch=buildMemoryBatch([source],{[owner]:{seq:from,offset:0}},Number.MAX_SAFE_INTEGER);
    const images:NativeImage[]=[];
    const refs=new Set<string>();
    async function capture(blocks:readonly unknown[]) {
      for(const value of blocks){
        if(!value||typeof value!=='object'||!('type' in value))continue;
        if(value.type==='file'||value.type==='audio')throw Error('Original attachment requires a supported native transfer');
        if(value.type!=='image')continue;
        if(!('attachment' in value)||!readImage)throw Error('Original image cannot be obtained');
        const ref=JSON.stringify(value.attachment);
        if(refs.has(ref))continue;
        const image=await readImage(value.attachment);
        images.push({type:'image',data:Buffer.from(image.data).toString('base64'),mimeType:image.ref.mediaType});
        refs.add(ref);
      }
    }
    // The explicit request and its preceding user exchange are the material.
    // Other event bodies in this range remain separately identifiable evidence.
    for(const e of events.slice(from,before)){
      if(e.type==='user/message')await capture(e.data.content);
      const r=pluginRecordOf(e);
      if(r?.type==='plugin:carry/view'&&r.data&&typeof r.data==='object'&&
         'kind' in r.data&&r.data.kind==='input'&&'content' in r.data&&Array.isArray(r.data.content))await capture(r.data.content);
    }
    const evidence=events.slice(agent.session.inheritedEventCount,before).filter(isWorkEvent)
      .map((e:SessionEvent)=>({seq:e.seq,text:JSON.stringify(e,null,2)}));
    const material='Original session '+owner+'; requested event '+seq+'; preceding exchange '+from+'..'+(before-1)+'\n\n'+batch.text;
    signal.throwIfAborted();
    return submitNativeMemory(root,{host:'dsh',sourceKey:JSON.stringify(['dsh',owner,seq]),cwd,text:note??sourceText,originalText:sourceText,kind:note===undefined?'explicit':'note',material,images,evidence});
  }
  return {explicitRequest,submitExplicit};
}
