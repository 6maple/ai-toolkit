import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { prepareScreeningMaterials } from '../src/screening-materials.mjs';
test('selection receives original records through real file paths and explicit skip contract', async t => {
 const folder = await mkdtemp(join(tmpdir(),'carry-screen-materials-'));
 t.after(()=>rm(folder,{recursive:true,force:true}));
 const records=[{origin:'user-candidate',record:{text:'important earlier correction'}},{origin:'compaction',record:{text:'summary'}}];
 const prompt=await prepareScreeningMaterials(folder,[{id:'fixture',host:'claude-code',source:'source',complete:false,records}]);
 const [c]=JSON.parse(await readFile(join(folder,'candidates.json'),'utf8')).auto_transcript_reflection_candidates;
 assert.equal(c.conversation_id,'fixture');assert.equal(c.complete,false);
 assert.deepEqual(JSON.parse(await readFile(c.path,'utf8')),records);
  assert.match(prompt,/skipped_conversations/);assert.match(prompt,/compacted history/);assert.match(prompt,/single explicit long-term user requirement/);
  assert.match(prompt,/carry_memory_screen/);
 assert.ok(prompt.includes(join(folder,'candidates.json')));
 assert.ok(!prompt.includes('important earlier correction'));
});
