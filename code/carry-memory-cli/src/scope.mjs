import { createHash } from 'node:crypto';
import { realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

/**
 * Normalize Windows drive-letter prefix (e.g. `d:\...` -> `D:\...`) so that
 * SHA-256 workspace IDs stay identical across hosts and shells on Windows.
 */
export function normalizeWorkspacePath(inputPath) {
  if (typeof inputPath !== 'string') return inputPath;
  return inputPath.replace(/^([a-z])(:[\\/])/, (_, drive, rest) => drive.toUpperCase() + rest);
}

export function resolveBrainRoot(configuredRoot, env = process.env) {
  const fromFlag = typeof configuredRoot === 'string' ? configuredRoot.trim() : '';
  const fromEnv = typeof env?.CARRY_BRAIN_ROOT === 'string' ? env.CARRY_BRAIN_ROOT.trim() : '';
  const raw = fromFlag || fromEnv || join(homedir(), '.carry-brain');
  return normalizeWorkspacePath(resolve(raw));
}

export function hashWorkspaceId(canonicalWorkspace) {
  const normalized = normalizeWorkspacePath(canonicalWorkspace);
  return createHash('sha256').update(normalized, 'utf8').digest('hex');
}

export async function resolveMemoryScope(workspace, options = {}) {
  const root = resolveBrainRoot(options.brainRoot, options.env);
  const globalDir = join(root, 'global');
  const scope = {
    root,
    globalDir,
    globalCore: join(globalDir, 'USER.md'),
    globalTopics: join(globalDir, 'topics'),
  };

  if (!workspace) return scope;

  try {
    const abs = resolve(workspace);
    const canonical = normalizeWorkspacePath(await realpath(abs));
    const info = await stat(canonical);
    if (!info.isDirectory()) {
      throw new Error('工作区不是目录');
    }
    const id = hashWorkspaceId(canonical);
    const directory = join(root, 'projects', id);
    scope.project = {
      id,
      workspace: canonical,
      directory,
      core: join(directory, 'MEMORY.md'),
      topics: join(directory, 'topics'),
    };
  } catch (error) {
    scope.workspaceError = error instanceof Error ? error.message : String(error);
  }

  return scope;
}
