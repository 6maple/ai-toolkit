import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import type { MemoryScope } from './memory-store.mts';
import type { SessionEvent } from '@deepseek-ai/dsh-session';
import type { MaintenanceReport } from './memory-finish.mts';
import { memoryPrompts } from './memory-prompts.mts';

type Snapshot = Map<string,string>;
export async function snapshotMemory(scope:MemoryScope):Promise<Snapshot> {
  const files:Snapshot=new Map();
  async function scan(dir:string) {
    for(const item of await readdir(dir,{withFileTypes:true})) {
      const path=join(dir,item.name);
      if(item.isSymbolicLink()) throw new Error('记忆目录存在无法确认归属的链接：'+path);
      if(item.isDirectory()) await scan(path);
      else if(item.isFile() && item.name.endsWith('.md')) files.set(relative(scope.root,path),await readFile(path,'utf8'));
    }
  }
  await scan(scope.globalDir);
  if(scope.project) await scan(scope.project.directory);
  return files;
}
function changes(before:Snapshot,after:Snapshot) {
  return [...new Set([...before.keys(),...after.keys()])].filter(path=>before.get(path)!==after.get(path));
}

export function knownToolFailures(events:readonly SessionEvent[]) {
  const names=new Map<string,string>();
  const failures:string[]=[];
  for(const event of events) {
    if(event.type==='tool/call') names.set(event.data.callId,event.data.name);
    if(event.type==='tool/result') {
      const {message}=event.data;
      const name=names.get(message.toolCallId)??'';
      const text=message.content.flatMap(block=>block.type==='text'?[block.text]:[]).join('\n');
      if(message.isError || (name==='apply_patch' && /Patch stopped after|Patch failed/u.test(text))) failures.push('事件 '+event.seq+'：'+name);
    }
  }
  return failures;
}

export function unresolvedWriteFailures(events:readonly SessionEvent[]) {
  const calls=new Map<string,{name:string;path?:string}>();
  const pending=new Map<string,string>();
  for(const event of events) {
    if(event.type==='tool/call') {
      const {name,arguments:args,callId}=event.data;
      let path:string|undefined;
      try {const value=JSON.parse(args); if(typeof value?.file_path==='string')path=value.file_path;} catch {}
      calls.set(callId,{name,path});
    }
    if(event.type==='tool/result') {
      const call=calls.get(event.data.message.toolCallId);
      if(!call||!['write','edit','apply_patch'].includes(call.name))continue;
      const text=event.data.message.content.flatMap(block=>block.type==='text'?[block.text]:[]).join('\n');
      const key=call.name==='apply_patch'||!call.path?'call:'+event.data.message.toolCallId:'path:'+call.path;
      if(event.data.message.isError||(call.name==='apply_patch'&&/Patch stopped after|Patch failed/u.test(text)))pending.set(key,'事件 '+event.seq+'：'+call.name);
      else if(call.name!=='apply_patch'&&call.path)pending.delete(key);
    }
  }
  return [...pending.values()];
}

export async function runMemoryRounds(options:{
  scope:MemoryScope; folder:string; materialsPath:string;evidenceGuidance?:string;
  investigation?:boolean;
  send(step:number,text:string):Promise<{text:string;events:readonly SessionEvent[];submission?:MaintenanceReport}>;
}) {
  const {scope,folder,materialsPath,send}=options;
  const { formMemory, maintainMemory, reviewMemory } = memoryPrompts(options.investigation);
  const before=await snapshotMemory(scope);
  const beforeDir=join(folder,'before');
  await mkdir(beforeDir,{recursive:true});
  // Preserve the original text for review, including a deleted or replaced file.
  for(const [path,text] of before) {
    const target=join(beforeDir,path);
    await mkdir(join(target,'..'),{recursive:true});
    await writeFile(target,text,'utf8');
  }
  const entry='本批工作材料文件：'+materialsPath+'\n使用原生文件工具完整读取本批交流；详细证据按实际会话和事件位置回查。'+(options.evidenceGuidance?'\n'+options.evidenceGuidance:'');
  const requireText=(result:{text:string},phase:string)=>{
    if(!result.text.trim()) throw new Error(phase+'没有实际正文');
    return result.text;
  };
  const first=await send(1,formMemory+'\n\n'+entry);
  const formed=requireText(first,'形成认识');
  if(changes(before,await snapshotMemory(scope)).length) throw new Error('形成认识阶段提前修改了长期记忆，保留待处理批次');
  const second=await send(2,maintainMemory+'\n\n## 本批待维护认识\n'+formed+'\n\n'+entry);
  const maintained=requireText(second,'实际维护');
  const afterWrite=await snapshotMemory(scope);
  const changed=changes(before,afterWrite);
  const evidence=join(folder,'review-materials.txt');
  await writeFile(evidence,JSON.stringify({beforeDir,root:scope.root,changed:changed.map(path=>({path,before:before.has(path),after:afterWrite.has(path)})),knownFailures:knownToolFailures(second.events)},null,2),'utf8');
  const third=await send(3,reviewMemory+'\n\n'+entry+'\n实际修改前正文及变更清单：'+evidence+'\n\n## 上轮实际报告\n'+maintained+
    '\n\n完成检视和修正后，调用 carry_memory_finish 提交本批维护结果。仍有影响的材料缺失、失败或未完成事项时提交未完成，并说明原因和影响；已实际完成维护，或核对确认无须修改时提交完成。');
  if(!third.submission)throw new Error('没有有效维护结果提交');
  const report=third.submission.report;
  const after=await snapshotMemory(scope);
  const actual=changes(before,after);
  const failures=unresolvedWriteFailures(third.events);
  if(third.submission.status!=='completed' || failures.length)
    throw new Error('本批尚未确认完成：'+report+(failures.length?'\n实际工具失败：'+failures.join('；'):''));
  const afterDir=join(folder,'after');
  for(const path of actual)if(after.has(path)){
    const target=join(afterDir,path);
    await mkdir(join(target,'..'),{recursive:true});
    await writeFile(target,after.get(path)!,'utf8');
  }
  await writeFile(join(folder,'result.txt'),JSON.stringify({report,changed:actual.map(path=>({path,before:before.has(path),after:after.has(path)})),beforeDir,afterDir,knownFailures:knownToolFailures(third.events)},null,2),'utf8');
  for(const path of before.keys()) if(!actual.includes(path)) await rm(join(beforeDir,path));
  await rm(materialsPath);
  return {report,changed:actual};
}
