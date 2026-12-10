import { createHash } from 'node:crypto';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { publishSubmission, validateSubmission } from './inbox.mjs';
import { resolveMemoryScope } from './scope.mjs';

// UUID v5, with a fixed namespace for native source identities.
// The same original host message gets the same public submission ID.
export function nativeSubmissionId(sourceKey) {
  const namespace=Buffer.from('16ee9b09172043a58a883c38ece841e5','hex');
  const id=createHash('sha1').update(namespace).update(sourceKey,'utf8').digest().subarray(0,16);
  id[6]=(id[6]&0x0f)|0x50; id[8]=(id[8]&0x3f)|0x80;
  const h=id.toString('hex');
  return [h.slice(0,8),h.slice(8,12),h.slice(12,16),h.slice(16,20),h.slice(20)].join('-');
}

function optional(path) {
  try{return JSON.parse(readFileSync(path,'utf8'))}
  catch(error){if(error.code==='ENOENT')return undefined;throw error}
}

export function nativeSourceDigest(record) {
  return createHash('sha256').update(JSON.stringify([record.host,record.native.sourceKey,
    record.workspace,record.workspaceId,record.kind,record.text,record.native.originalText,record.native.images]),'utf8').digest('hex');
}
export function sameNativeSource(a,b) {
  return !!a?.native&&!!b?.native&&a.id===b.id&&nativeSourceDigest(a)===nativeSourceDigest(b);
}
export function matchesNativeReceipt(receipt,record) {
  return !!record?.native&&receipt?.id===record.id&&receipt.nativeSourceKey===record.native.sourceKey&&
    receipt.nativeSourceDigest===nativeSourceDigest(record);
}

// Synchronous lookup is needed by the existing DSH tool visibility check.
// It reads receipts/inbox files only, never opens the worker's SQLite queue.
export function nativeSubmissionStatus(root,sourceKey) {
  const id=nativeSubmissionId(sourceKey);
  const receipt=optional(join(root,'receipts',id+'.json'));
  if(receipt){
    if(receipt.id!==id||receipt.nativeSourceKey!==sourceKey||!['queued','running','failed','completed','rejected'].includes(receipt.state))
      throw Error('Invalid native memory receipt');
    return {...receipt,id,state:receipt.state==='queued'?'pending':receipt.state};
  }
  for(const dir of ['accepted','submissions']){
    if(existsSync(join(root,dir,id+'.json')))return {id,state:'pending',report:null};
  }
  // Admission can move the payload while this lookup is in progress.
  const latest=optional(join(root,'receipts',id+'.json'));
  if(latest){
    if(latest.id!==id||latest.nativeSourceKey!==sourceKey)throw Error('Invalid native memory receipt');
    return {...latest,id,state:latest.state==='queued'?'pending':latest.state};
  }
}

export async function submitNativeMemory(root,{host,sourceKey,cwd,text,material,images=[],evidence=[],kind="explicit",originalText=text}) {
  const scope=await resolveMemoryScope(cwd,{brainRoot:root});
  if(scope.workspaceError||!scope.project)throw Error('Native memory workspace is unresolved');
  if(kind==='note'){sourceKey=JSON.stringify([...JSON.parse(sourceKey),createHash('sha256').update(text).digest('hex')]);}
  const id=nativeSubmissionId(sourceKey);
  const record=validateSubmission({id,kind,timestamp:new Date().toISOString(),
    cwd:scope.project.workspace,workspace:scope.project.workspace,workspaceId:scope.project.id,
    host,text,native:{sourceKey,originalText,material,images,evidence}});
  async function existing() {
    const receipt=optional(join(scope.root,'receipts',id+'.json'));
    if(receipt?.state==='completed'){
      if(!matchesNativeReceipt(receipt,record))throw Error('Conflicting native memory source');
      return nativeSubmissionStatus(scope.root,sourceKey);
    }
    for(const dir of ['accepted','submissions']){
      const original=optional(join(scope.root,dir,id+'.json'));
      if(!original)continue;
      validateSubmission(original,id);
      if(!sameNativeSource(original,record))throw Error('Conflicting native memory source');
      return nativeSubmissionStatus(scope.root,sourceKey)??{id,state:'pending',report:null};
    }
    const latest=optional(join(scope.root,'receipts',id+'.json'));
    if(latest?.state==='completed'){
      if(!matchesNativeReceipt(latest,record))throw Error('Conflicting native memory source');
      return nativeSubmissionStatus(scope.root,sourceKey);
    }
  }
  const old=await existing();
  if(old)return old;
  try{await publishSubmission(scope.root,record)}
  catch(error){
    if(error.code!=='EEXIST')throw error;
    const prior=await existing();
    if(!prior)throw error;
    return prior;
  }
  return nativeSubmissionStatus(scope.root,sourceKey)??{id,state:'pending',report:null};
}
