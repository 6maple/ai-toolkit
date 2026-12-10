import { readdir,readFile,stat } from 'node:fs/promises';
import { join } from 'node:path';
import { idPattern } from './inbox.mjs';

export function createReceiptReader(root,host){
 const seen=new Map();
 return async function receipts(){
  const dir=join(root,'receipts');let names;
  try{names=await readdir(dir)}catch(e){if(e.code==='ENOENT')return [];throw e}
  const present=new Set(names);for(const name of seen.keys())if(!present.has(name))seen.delete(name);
  for(const name of names){
   if(!name.endsWith('.json')||!idPattern.test(name.slice(0,-5)))continue;
   const p=join(dir,name);let st;try{st=await stat(p)}catch(e){if(e.code==='ENOENT')continue;throw e}
   const old=seen.get(name);if(old?.mtime===st.mtimeMs&&old.size===st.size&&old.ctime===st.ctimeMs&&old.ino===st.ino)continue;
   let r;try{r=JSON.parse(await readFile(p,'utf8'))}catch(e){if(e.code==='ENOENT')continue;throw e}
   if(r.id!==name.slice(0,-5))throw Error('Invalid receipt identity');
   let owner;try{const k=JSON.parse(r.nativeSourceKey);if(k[0]===host)owner=k[1]}catch{}
   seen.set(name,{mtime:st.mtimeMs,size:st.size,ctime:st.ctimeMs,ino:st.ino,record:owner&&['completed','failed','rejected'].includes(r.state)?{...r,owner}:null});
  }
  return [...seen.values()].map(v=>v.record).filter(Boolean).sort((a,b)=>a.updatedAt.localeCompare(b.updatedAt)||a.id.localeCompare(b.id));
 };
}
export async function recentReceipts(root){
 const results=new Map();
 for(const dir of ['submissions','receipts']){
  let names;try{names=await readdir(join(root,dir))}catch(e){if(e.code==='ENOENT')continue;throw e}
  for(const name of names){
   if(!name.endsWith('.json')||!idPattern.test(name.slice(0,-5)))continue;
   let r;try{r=JSON.parse(await readFile(join(root,dir,name),'utf8'))}catch(e){if(e.code==='ENOENT')continue;throw e}
   if(r.id!==name.slice(0,-5))continue;
   results.set(r.id,dir==='submissions'?{id:r.id,kind:r.kind,state:'queued',updatedAt:r.timestamp}:r);
  }
 }
 return [...results.values()].sort((a,b)=>String(b.updatedAt).localeCompare(String(a.updatedAt))).slice(0,10);
}
