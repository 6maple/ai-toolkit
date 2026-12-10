import type { Material } from './memory.ts';
import { nativeSubmissionStatus, submitNativeMemory } from '../carry-memory-cli/src/native-submission.mjs';

// The Pi runtime still verifies that raw is the actual observed user message.
export function submitPiNativeMemory(root:string,material:Material,raw:string,note?:string) {
  const {source,preceding,answers=[]}=material;
  if(!raw.trim()||source.text!==raw)throw Error('Original Pi user message does not match');
  return submitNativeMemory(root,{host:'pi',sourceKey:JSON.stringify(['pi',source.owner,source.id]),
    cwd:source.cwd,text:note??source.text,originalText:source.text,kind:note===undefined?'explicit':'note',material:JSON.stringify({source:{owner:source.owner,id:source.id},
      preceding,answers},null,2),images:source.images??[],evidence:material.evidence??[]});
}
export function piNativeMemoryStatus(root:string,owner:string,id:string) {
  return nativeSubmissionStatus(root,JSON.stringify(['pi',owner,id]));
}
