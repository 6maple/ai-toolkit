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

test('actual 0.3.0-rc.4 tool registry admits finish only in its scoped M3 step',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'carry-native-tool-'));
  const root=new Context();
  const prompt=root.plugin(ctx=>{ctx.reflect.provide('systemPrompt',{tools(){}});});
  let toolFiber,dependencyFiber,scope,otherScope,controller,unsetRoot;
  const makeRoot=()=>{const inc=new Set(),ent=new Map();return {register(tool){ent.set(tool.name,tool);return()=>ent.delete(tool.name);},include(r){inc.add(r);return()=>inc.delete(r);},get(n,s){if(ent.has(n))return ent.get(n);for(const r of inc){const x=r.get(n,s);if(x)return x;}},getAll(s){const m=new Map(ent);for(const r of inc)for(const t of r.getAll(s))m.set(t.name,t);return [...m.values()];}};};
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
    unsetRoot=injected.tools.setRoot(makeRoot());
    scope=createScope(injected,agent);otherScope=createScope(injected,other);
    const memory=await resolveMemoryScope(undefined,directory);await prepareMemoryDirectories(memory);
    controller=registerMemoryFinish(scope.ctx,agent,memory);
    const signal=new AbortController().signal;
    const visible=current=>injected.tools.getAll(current).some(s=>s.name==='carry_memory_finish');
    assert.equal(visible(agent),true);
    assert.equal(visible(other),false);
    const def=injected.tools.get('carry_memory_finish',agent);
    controller.enter(1);await assert.rejects(def.execute({status:'completed',report:'早'},{agent,signal,callId:'c1',concludeTurn(){}}),/不能提交/);
    controller.enter(2);await assert.rejects(def.execute({status:'completed',report:'早'},{agent,signal,callId:'c2',concludeTurn(){}}),/不能提交/);
    controller.enter(3);
    await assert.rejects(def.execute({status:'completed',report:'越权'},{agent:other,signal,callId:'c3',concludeTurn(){}}),/不能提交/);
    controller.dispose();controller=undefined;
    assert.equal(visible(agent),false);
  }finally{
    controller?.dispose();unsetRoot?.();await scope?.dispose();await otherScope?.dispose();
    await dependencyFiber?.dispose();await toolFiber?.dispose();await prompt.dispose();await rm(directory,{recursive:true,force:true});
  }
});
