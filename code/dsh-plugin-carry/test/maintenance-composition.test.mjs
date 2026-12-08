import assert from 'node:assert/strict';
import {test} from 'node:test';
import {resolveMaintenanceComposition} from '../src/memory-agent.mts';

test('maintenance uses current native default preset and model, including reasoning, without a copied preset',async()=>{
  let chosen='standard',model='native-model';
  const services={
    agentPresets:{async resolve(id){assert.equal(id,undefined);return {id:chosen};}},
    agentDefaultModel:{currentSelection(){return {provider:'native-provider',model,reasoningEffort:'high'};}}
  };
  const ctx={get:name=>services[name]};
  assert.deepEqual(await resolveMaintenanceComposition(ctx,undefined,{}),{preset:'standard',agentOptions:{provider:'native-provider',model:'native-model',reasoningEffort:'high'}});
  chosen='new-native-default';model='new-model';
  assert.equal((await resolveMaintenanceComposition(ctx,undefined,{})).preset,'new-native-default');
  assert.equal((await resolveMaintenanceComposition(ctx,undefined,{})).agentOptions.model,'new-model');
  assert.deepEqual(await resolveMaintenanceComposition({get(){assert.fail('explicit selection must not require defaults');}},'existing-native',{provider:'p',model:'m'}),{preset:'existing-native',agentOptions:{provider:'p',model:'m'}});
  await assert.rejects(resolveMaintenanceComposition(ctx,'standard',{provider:'p'}),/同时指定/);
  await assert.rejects(resolveMaintenanceComposition({get(){return undefined;}},undefined,{}),/预设服务/);
  await assert.rejects(resolveMaintenanceComposition({get(){return undefined;}},'standard',{}),/默认模型/);
  await assert.rejects(resolveMaintenanceComposition({get(){return {async resolve(){return {id:'standard',broken:'activation failed'};}};}},undefined,{}),/activation failed/);
});
