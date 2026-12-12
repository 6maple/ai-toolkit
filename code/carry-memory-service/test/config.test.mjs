import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { loadConfig } from '../src/config.mjs';

test('maintenance prompts default to a fixed 30-minute limit and respect explicit overrides', async t => {
  const root = await mkdtemp(join(tmpdir(), 'carry-timeout-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, 'maintenance.dsh.patch.yml');
  async function load(memoryMaintenanceTimeoutMs) {
    const config = { memoryMaintenanceProvider: 'fixture', memoryMaintenanceModel: 'fixed', memoryMaintenanceTimeoutMs };
    await writeFile(path, JSON.stringify([{ id: 'dsh-plugin-carry', config }]));
    return loadConfig(path, { DSH_HOME: root });
  }
  assert.equal((await load()).timeoutMs, 1_800_000);
  assert.equal((await load(240_000)).timeoutMs, 240_000);
  await assert.rejects(load(0), /Invalid DSH maintenance settings/u);
});
