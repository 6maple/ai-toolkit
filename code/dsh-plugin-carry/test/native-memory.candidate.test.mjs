import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { Context } from '@deepseek-ai/cordis';
import { ToolsService } from '@deepseek-ai/dsh-tools';
import { CarryMemoryService } from '../src/memory-maintenance.mts';
import { registerMemoryFinish } from '../src/memory-finish.mts';
import { resolveMemoryScope,prepareMemoryDirectories } from '../src/memory-store.mts';

test('actual Cordis service is exposed and removed with its owning fiber', async()=>{
  const root=new Context(),runtime={marker:'test'};
  const fiber=root.plugin(ctx=>{new CarryMemoryService(ctx,runtime)});
  try{await fiber;assert.equal(root.carryMemory.runtime,runtime);}
  finally{await fiber.dispose();}
  assert.equal(root.carryMemory,undefined);
});

test('actual rc5 tool registry admits finish only in its scoped M3 step',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'carry-native-tool-'));
  const root=new Context();
  const prompt=root.plugin(ctx=>{ctx.reflect.provide('systemPrompt',{tools(){}});});
  let toolFiber,dependencyFiber,scope,otherScope,controller;
  try{
    await prompt;
    toolFiber=root.plugin(ToolsService);
    await toolFiber;
    const require=createRequire(import.meta.url);
    const resolveScope=createRequire(require.resolve('@deepseek-ai/dsh-tools')).resolve('@deepseek-ai/dsh-scope');
    const {createScope}=await import(pathToFileURL(resolveScope).href);
    const agent={id:'maintenance'},other={id:'other'};
    let injected;
    dependencyFiber=root.inject(['tools'],ctx=>{injected=ctx;});
    await dependencyFiber;
    scope=createScope(injected,agent);otherScope=createScope(injected,other);
    const memory=await resolveMemoryScope(undefined,directory);await prepareMemoryDirectories(memory);
    controller=registerMemoryFinish(scope.ctx,agent,memory);
    const signal=new AbortController().signal;
    async function visible(current){
      const set=await injected.tools.resolve({agent:current,signal,modelSelection:{provider:'fixture',model:'fixture'}});
      try{
        const has=set.view(current).has('carry_memory_finish');
        assert.equal(injected.tools.schemas(current,set).some(s=>s.name==='carry_memory_finish'),has);
        return has;
      }finally{set.dispose();}
    }
    controller.enter(1);assert.equal(await visible(agent),false);
    controller.enter(2);assert.equal(await visible(agent),false);
    controller.enter(3);assert.equal(await visible(agent),true);
    assert.equal(await visible(other),false);
    controller.dispose();controller=undefined;
    assert.equal(await visible(agent),false);
  }finally{
    controller?.dispose();await scope?.dispose();await otherScope?.dispose();
    await dependencyFiber?.dispose();await toolFiber?.dispose();await prompt.dispose();await rm(directory,{recursive:true,force:true});
  }
});
