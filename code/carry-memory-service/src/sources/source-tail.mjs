import { createHash } from 'node:crypto';

// A fixed-size sample at the end of the previously observed physical extent
// catches ordinary rewrites that also grow. No full-prefix hashing/re-reading.
// The file handle is already checked against discovery by the source reader.
export async function physicalTail(file,end){
  if(!Number.isSafeInteger(end)||end<0)throw Error('Invalid source tail extent');
  const length=Math.min(4096,end),buffer=Buffer.alloc(length);
  let count=0;
  while(count<length){
    const {bytesRead}=await file.read(buffer,count,length-count,end-length+count);
    if(!bytesRead)throw Error('Source shrank during tail check');
    count+=bytesRead;
  }
  return {end,hash:createHash('sha256').update(buffer).digest('hex')};
}
export async function matchesPhysicalTail(file,position){
  const tail=position?.tail;
  if(!tail)return true; // Older positions have no sample.
  if(tail.end!==position.size||!Number.isSafeInteger(tail.end)||tail.end<0||!/^[0-9a-f]{64}$/.test(tail.hash))
    throw Error('Invalid stored source tail');
  return (await physicalTail(file,tail.end)).hash===tail.hash;
}
