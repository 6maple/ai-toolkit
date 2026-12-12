import { readFile, access } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { automaticSettings } from './scheduled-cycle.mjs';

export async function loadConfig(path, env = process.env) {
  const rows = parse(await readFile(path, 'utf8'));
  if (!Array.isArray(rows)) throw new Error('Expected a DSH patch list in ' + path);
  const selected = rows.filter(row => row?.id === 'dsh-plugin-carry');
  if (selected.length !== 1) throw new Error('Expected exactly one dsh-plugin-carry configuration');
  const c = selected[0].config ?? {};
  const provider = c.memoryMaintenanceProvider, model = c.memoryMaintenanceModel;
  if (typeof provider !== 'string' || !provider.trim() || typeof model !== 'string' || !model.trim()) throw new Error('Configure both memoryMaintenanceProvider and memoryMaintenanceModel');
  const command = env.CARRY_DSH_COMMAND || c.memoryMaintenanceCommand || 'dsh';
  const permission = c.memoryMaintenancePermissionPreset ?? 'auto';
  const timeoutMs = c.memoryMaintenanceTimeoutMs ?? 30 * 60 * 1000;
  if (typeof command !== 'string' || !command || typeof permission !== 'string' || !permission ||
    !Number.isSafeInteger(timeoutMs) || timeoutMs < 1000) throw new Error('Invalid DSH maintenance settings');
  const patches = rows.filter(row => row !== selected[0]);
  const dshHome = resolve(env.DSH_HOME || join(homedir(), '.dsh'));
  const credentialPath = join(dshHome, '.credentials.yaml');
  if (!patches.some(row => row?.id === 'credentials')) {
    try { await access(credentialPath); patches.unshift({ id: 'credentials', config: { path: credentialPath, watch: false } }); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  return { provider, model, command, permission, timeoutMs, patches, env, automatic: automaticSettings(c.memoryMaintenanceAutoScan) };
}
