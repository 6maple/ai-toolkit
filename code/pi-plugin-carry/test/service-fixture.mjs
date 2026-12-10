import {openService} from '../../carry-memory-service/src/service.mjs';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import assert from 'node:assert/strict';
const root=process.argv[2];
const service=await openService(root,{async run({record,scope,materialsPath}){
  assert.equal(record.host,'pi');assert.ok(record.native);
  const text=record.native.originalText;
  if(text.includes('刚才那个')){
    assert.match(record.native.evidence.map(e=>e.text).join('\n'),/排班/);
    await writeFile(join(scope.project.directory,'topics','schedule.md'),'排班工具只做确认页。\n');
  }else if(text.includes('以后都用中文')){
    await writeFile(join(scope.globalDir,'USER.md'),'以后都用中文。\n');
  }else if(text.includes('站会时间为九点')||text.includes('站会时间为十点')){
    await writeFile(join(scope.project.directory,'MEMORY.md'),text.includes('九点')?'站会时间为九点。\n':'站会时间为十点。\n');
  }else throw Error('Unexpected fixture material: '+text);
  return {session:'fixture',report:'已保存长期记忆 fixture'};
}});
console.log('READY');
let done=false;process.stdin.resume();process.stdin.on('end',()=>done=true);
try{while(!done){await service.cycle();await sleep(100)}}finally{service.close()}
