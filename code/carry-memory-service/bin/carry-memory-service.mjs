#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { resolveBrainRoot } from '../../carry-memory-cli/src/scope.mjs';
import { loadConfig } from '../src/config.mjs';
import { createDshRunner, createDshSelector } from '../src/acp.mjs';
import { createScheduledCycle } from '../src/scheduled-cycle.mjs';
import { openService } from '../src/service.mjs';

const options = parseArgs({ options: {
  'brain-root': { type: 'string' }, config: { type: 'string' }, once: { type: 'boolean' },
  retry: { type: 'string' }, help: { type: 'boolean', short: 'h' },
}});
if (options.values.help) {
  console.log('carry-memory-service [--brain-root DIR] [--config FILE] [--once] [--retry SUBMISSION_ID]');
} else {
  const root = resolveBrainRoot(options.values['brain-root']);
  const config = await loadConfig(options.values.config ?? join(root, 'maintenance.dsh.patch.yml'));
  const controller = new AbortController();
  for (const sig of ['SIGINT','SIGTERM']) process.once(sig, () => controller.abort(new Error(sig)));
  const log = text => console.log(new Date().toISOString() + ' ' + text);
  const service = await openService(root, { run: createDshRunner(config, { log }), log, signal: controller.signal });
  const scheduled = createScheduledCycle(root, { service, settings: config.automatic,
    select: createDshSelector(config, {log}), signal: controller.signal, log });
  try {
    let retry = options.values.retry;
    do {
      const counts = await scheduled.tick({ retry });
      retry = undefined;
      if (options.values.once) { log(JSON.stringify(counts)); if (counts.failed) process.exitCode = 1; break; }
      await sleep(1500, undefined, { signal: controller.signal });
    } while (!controller.signal.aborted);
  } catch (error) {
    if (!controller.signal.aborted) { console.error(error.message); process.exitCode = 1; }
  } finally { service.close(); }
}
