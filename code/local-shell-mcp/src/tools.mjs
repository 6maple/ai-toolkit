import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import * as z from 'zod/v4';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { registerFileTools } from './file-tools.mjs';

const MAX_ACTIVE_JOBS = 4;
const MAX_JOBS = 32;
const MAX_CAPTURE_CHARS = 256 * 1024;
const MAX_RETURN_CHARS = 32 * 1024;
const MAX_RUNNING_TAIL_CHARS = 4000;
const MAX_COMMAND_CHARS = 16000;
const JOB_TTL_MS = 30 * 60 * 1000;
const AUDIT_MAX_BYTES = 5 * 1024 * 1024;
const KILL_WAIT_MS = 4000;

const SERVER_INSTRUCTIONS = `This server runs PowerShell on the owner's Windows 11 PC. Use wsh to run a command. If a command is still running after the wait window, wsh returns a job id; use wjob to wait for or inspect that job, and wstop to stop it. Commands run with the signed-in user's normal permissions, without elevation, and cannot receive interactive input. Prefer non-interactive commands and use cwd when working outside the user's home directory.`;
const SERVER_INSTRUCTIONS_WITH_FILES = `${SERVER_INSTRUCTIONS} This endpoint also provides read, write, edit, and read_image on the same PC. File tools accept absolute paths or paths relative to the same default working directory as wsh and run with the signed-in user's permissions. They are not restricted to a workspace.`;

function findPowerShell() {
  const configured = process.env.LOCAL_SHELL_MCP_PWSH;
  if (configured) return configured;
  if (process.platform === 'win32') {
    const windowsPowerShell7 = 'C:\\Program Files\\PowerShell\\7\\pwsh.exe';
    if (fs.existsSync(windowsPowerShell7)) return windowsPowerShell7;
  }
  return process.platform === 'win32' ? 'powershell.exe' : 'pwsh';
}

function defaultCwd() {
  return process.env.LOCAL_SHELL_MCP_CWD || os.homedir();
}

function resolveCwd(inputCwd) {
  let cwd = defaultCwd();
  if (inputCwd !== undefined && inputCwd !== null && inputCwd !== '') {
    if (typeof inputCwd !== 'string') throw new Error('cwd must be a string');
    if (inputCwd.startsWith('~')) {
      if (inputCwd === '~') cwd = os.homedir();
      else if (inputCwd.startsWith('~/') || inputCwd.startsWith('~\\')) cwd = path.join(os.homedir(), inputCwd.slice(2));
      else throw new Error('Unsupported use of ~ in cwd');
    } else {
      cwd = path.isAbsolute(inputCwd) ? inputCwd : path.resolve(os.homedir(), inputCwd);
    }
  }
  let stat;
  try {
    stat = fs.statSync(cwd);
  } catch {
    throw new Error(`Working directory does not exist: ${cwd}`);
  }
  if (!stat.isDirectory()) throw new Error(`Working directory is not a directory: ${cwd}`);
  return cwd;
}

class TailBuffer {
  constructor(maxChars) {
    this.maxChars = maxChars;
    this.decoder = new StringDecoder('utf8');
    this.text = '';
    this.totalBytes = 0;
    this.dropped = false;
  }

  push(chunk) {
    this.totalBytes += chunk.length;
    this.text += this.decoder.write(chunk);
    if (this.text.length > this.maxChars) {
      this.text = this.text.slice(-this.maxChars);
      this.dropped = true;
    }
  }

  end() {
    this.text += this.decoder.end();
    if (this.text.length > this.maxChars) {
      this.text = this.text.slice(-this.maxChars);
      this.dropped = true;
    }
  }

  snapshot(limit) {
    const text = this.text.length > limit ? this.text.slice(-limit) : this.text;
    return {
      text,
      bytes: this.totalBytes,
      truncated: this.dropped || this.text.length > limit,
    };
  }
}

class JobManager {
  constructor({ stateDir, logger = console, syncWaitMs = 45000 } = {}) {
    this.stateDir = stateDir;
    this.logger = logger;
    this.syncWaitMs = Number.isFinite(syncWaitMs) && syncWaitMs > 0 ? Math.floor(syncWaitMs) : 45000;
    this.pwsh = findPowerShell();
    this.jobs = new Map();
    this.auditPath = path.join(stateDir, 'audit.jsonl');
    this.auditQueue = Promise.resolve();
    fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  }

  audit(event) {
    const line = JSON.stringify({ at: new Date().toISOString(), ...event });
    this.auditQueue = this.auditQueue.then(() => {
      try {
        if (fs.existsSync(this.auditPath)) {
          const size = fs.statSync(this.auditPath).size;
          if (size > AUDIT_MAX_BYTES) {
            const rotated = `${this.auditPath}.1`;
            if (fs.existsSync(rotated)) fs.rmSync(rotated, { force: true });
            fs.renameSync(this.auditPath, rotated);
          }
        }
        fs.appendFileSync(this.auditPath, `${line}\n`, { encoding: 'utf8', mode: 0o600 });
      } catch (error) {
        this.logger.error?.(`[local-shell-mcp] could not write audit log: ${error.message}`);
      }
    });
    return this.auditQueue;
  }

  newJobId() {
    return `j${crypto.randomBytes(4).toString('hex')}`;
  }

  pruneJobs() {
    const now = Date.now();
    for (const [id, job] of this.jobs) {
      if (job.finishedAt && now - job.finishedAt > JOB_TTL_MS) this.jobs.delete(id);
    }
  }

  activeCount() {
    let count = 0;
    for (const job of this.jobs.values()) if (!job.finishedAt) count += 1;
    return count;
  }

  ensureCapacity() {
    this.pruneJobs();
    if (this.activeCount() >= MAX_ACTIVE_JOBS) {
      throw new Error(`Too many running jobs (limit ${MAX_ACTIVE_JOBS}); stop one before starting another.`);
    }
    if (this.jobs.size >= MAX_JOBS) {
      const finished = [...this.jobs.values()]
        .filter((job) => job.finishedAt)
        .sort((a, b) => a.finishedAt - b.finishedAt);
      while (this.jobs.size >= MAX_JOBS && finished.length > 0) {
        const oldest = finished.shift();
        this.jobs.delete(oldest.id);
      }
      if (this.jobs.size >= MAX_JOBS) {
        throw new Error(`Too many retained jobs (limit ${MAX_JOBS}); no finished job is available to evict.`);
      }
    }
  }

  finishJob(job, code, signal) {
    if (job.finishedAt) return;
    job.finishedAt = Date.now();
    job.exitCode = typeof code === 'number' ? code : null;
    job.signal = signal || null;
    job.stdout.end();
    job.stderr.end();
    if (job.stopRequested) job.status = 'stopped';
    else if (job.error) job.status = 'error';
    else job.status = code === 0 ? 'done' : 'failed';
    job.child = null;
    void this.audit({
      event: 'finish',
      job: job.id,
      client_id: job.clientId || null,
      exit_code: job.exitCode,
      signal: job.signal,
      status: job.status,
      duration_ms: job.finishedAt - job.startedAt,
      stdout_bytes: job.stdout.totalBytes,
      stderr_bytes: job.stderr.totalBytes,
    });
    for (const wake of job.waiters) wake();
    job.waiters.clear();
  }

  start(command, cwdInput, clientId) {
    if (typeof command !== 'string' || command.trim().length === 0) throw new Error('cmd must be a non-empty string');
    if (command.length > MAX_COMMAND_CHARS) throw new Error(`cmd is too long (limit ${MAX_COMMAND_CHARS} characters)`);
    const cwd = resolveCwd(cwdInput);
    this.ensureCapacity();
    const id = this.newJobId();
    const job = {
      id,
      command,
      cwd,
      clientId: clientId || null,
      status: 'running',
      startedAt: Date.now(),
      finishedAt: null,
      exitCode: null,
      signal: null,
      error: null,
      stopRequested: false,
      child: null,
      stdout: new TailBuffer(MAX_CAPTURE_CHARS),
      stderr: new TailBuffer(MAX_CAPTURE_CHARS),
      waiters: new Set(),
    };
    this.jobs.set(id, job);
    void this.audit({ event: 'start', job: id, client_id: job.clientId, cwd, command: command.slice(0, 2000) });

    let child;
    try {
      child = spawn(this.pwsh, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', command], {
        cwd,
        env: process.env,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (error) {
      job.error = error.message;
      job.status = 'error';
      job.finishedAt = Date.now();
      void this.audit({ event: 'error', job: id, client_id: job.clientId, message: error.message });
      throw error;
    }
    job.child = child;

    child.stdout.on('data', (chunk) => job.stdout.push(chunk));
    child.stderr.on('data', (chunk) => job.stderr.push(chunk));
    child.on('error', (error) => {
      job.error = error.message;
      // A spawn error does not always produce a usable close code.
      if (!job.finishedAt) {
        const code = typeof error.code === 'number' ? error.code : null;
        job.exitCode = code;
        job.stdout.end();
        job.stderr.end();
        job.status = 'error';
        job.finishedAt = Date.now();
        job.child = null;
        void this.audit({ event: 'error', job: id, client_id: job.clientId, message: error.message });
        for (const wake of job.waiters) wake();
        job.waiters.clear();
      }
    });
    child.on('close', (code, signal) => this.finishJob(job, code, signal));
    return job;
  }

  waitFor(job, waitMs) {
    if (job.finishedAt) return Promise.resolve();
    return new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        job.waiters.delete(done);
        resolve();
      };
      const timer = setTimeout(done, Math.max(0, waitMs));
      job.waiters.add(done);
      if (job.finishedAt) done();
    });
  }

  get(id) {
    return this.jobs.get(id) || null;
  }

  async stop(job, clientId) {
    if (job.finishedAt) return;
    job.stopRequested = true;
    void this.audit({ event: 'stop', job: job.id, client_id: clientId || null });
    const child = job.child;
    if (child && typeof child.pid === 'number') {
      if (process.platform === 'win32') {
        spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
      } else {
        try {
          child.kill('SIGTERM');
        } catch {
          // ignore
        }
      }
    }
    await this.waitFor(job, KILL_WAIT_MS);
    if (!job.finishedAt && job.child) {
      try {
        job.child.kill('SIGKILL');
      } catch {
        // ignore
      }
      await this.waitFor(job, 1000);
    }
  }

  jobSummary(job) {
    return {
      id: job.id,
      status: job.finishedAt ? job.status : 'running',
      command: job.command.length > 500 ? `${job.command.slice(0, 500)}…` : job.command,
      cwd: job.cwd,
      pid: job.child?.pid ?? null,
      started_at: new Date(job.startedAt).toISOString(),
      duration_ms: (job.finishedAt || Date.now()) - job.startedAt,
      exit_code: job.exitCode,
      signal: job.signal,
      error: job.error,
    };
  }

  jobPayload(job, outputLimit = MAX_RETURN_CHARS) {
    const running = !job.finishedAt;
    const stdout = job.stdout.snapshot(outputLimit);
    const stderr = job.stderr.snapshot(outputLimit);
    return {
      id: job.id,
      status: running ? 'running' : job.status,
      command: job.command,
      cwd: job.cwd,
      pid: job.child?.pid ?? null,
      started_at: new Date(job.startedAt).toISOString(),
      finished_at: job.finishedAt ? new Date(job.finishedAt).toISOString() : null,
      duration_ms: (job.finishedAt || Date.now()) - job.startedAt,
      exit_code: job.exitCode,
      signal: job.signal,
      error: job.error,
      stdout: stdout.text,
      stdout_truncated: stdout.truncated,
      stdout_bytes: stdout.bytes,
      stderr: stderr.text,
      stderr_truncated: stderr.truncated,
      stderr_bytes: stderr.bytes,
    };
  }

  listSummaries(limit = 20) {
    this.pruneJobs();
    return [...this.jobs.values()]
      .sort((a, b) => b.startedAt - a.startedAt)
      .slice(0, limit)
      .map((job) => this.jobSummary(job));
  }

  killAll() {
    for (const job of this.jobs.values()) {
      if (job.finishedAt || !job.child || typeof job.child.pid !== 'number') continue;
      job.stopRequested = true;
      if (process.platform === 'win32') {
        spawnSync('taskkill', ['/PID', String(job.child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
      } else {
        try {
          job.child.kill('SIGKILL');
        } catch {
          // ignore
        }
      }
    }
  }
}

function textResult(payload, isError = false) {
  return {
    content: [{ type: 'text', text: JSON.stringify(payload) }],
    ...(isError ? { isError: true } : {}),
  };
}

function toolError(message) {
  return textResult({ error: message }, true);
}

function createMcpServer(manager, authInfo, { includeFileTools = false } = {}) {
  const waitSeconds = Math.max(1, Math.round(manager.syncWaitMs / 1000));
  const server = new McpServer(
    {
      name: 'local-shell-mcp',
      title: 'Local Shell',
      version: '1.0.0',
      description: "PowerShell shell on the owner's Windows 11 PC.",
    },
    { instructions: includeFileTools ? SERVER_INSTRUCTIONS_WITH_FILES : SERVER_INSTRUCTIONS },
  );
  const clientId = authInfo?.clientId || null;

  server.registerTool(
    'wsh',
    {
      title: 'Run PowerShell',
      description:
        `Run a PowerShell command on the owner's Windows 11 PC. It runs as the signed-in user without elevation; stdin is closed. cwd defaults to the user's home directory. Returns JSON with status, exit code, stdout, stderr, duration, and a job id if the command is still running after the wait (about ${waitSeconds}s).`,
      inputSchema: {
        cmd: z.string().describe('PowerShell command or script to run.'),
        cwd: z.string().optional().describe("Working directory. Defaults to the user's home directory."),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async (args) => {
      try {
        const job = manager.start(args.cmd, args.cwd, clientId);
        await manager.waitFor(job, manager.syncWaitMs);
        const running = !job.finishedAt;
        return textResult(manager.jobPayload(job, running ? MAX_RUNNING_TAIL_CHARS : MAX_RETURN_CHARS));
      } catch (error) {
        return toolError(error.message);
      }
    },
  );

  server.registerTool(
    'wjob',
    {
      title: 'Check shell job',
      description:
        `Inspect a command started by wsh. Omit id to list recent jobs. With id, return status and captured output; set wait to wait up to about ${waitSeconds}s for completion. Read-only.`,
      inputSchema: {
        id: z.string().optional().describe('Job id returned by wsh. Omit to list recent jobs.'),
        wait: z.boolean().optional().describe('Wait for the job to finish (up to the wait window).'),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => {
      try {
        if (!args.id) return textResult({ jobs: manager.listSummaries() });
        const job = manager.get(args.id);
        if (!job) return toolError(`Unknown job id: ${args.id}`);
        if (args.wait && !job.finishedAt) await manager.waitFor(job, manager.syncWaitMs);
        const running = !job.finishedAt;
        return textResult(manager.jobPayload(job, running ? 8000 : MAX_RETURN_CHARS));
      } catch (error) {
        return toolError(error.message);
      }
    },
  );

  server.registerTool(
    'wstop',
    {
      title: 'Stop shell job',
      description:
        'Stop a running wsh job and all of its child processes. Use only when the job must be cancelled or is clearly stuck.',
      inputSchema: {
        id: z.string().describe('Job id to stop.'),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => {
      try {
        const job = manager.get(args.id);
        if (!job) return toolError(`Unknown job id: ${args.id}`);
        await manager.stop(job, clientId);
        return textResult(manager.jobPayload(job, MAX_RUNNING_TAIL_CHARS));
      } catch (error) {
        return toolError(error.message);
      }
    },
  );

  if (includeFileTools) registerFileTools(server);

  return server;
}

export { JobManager, createMcpServer, SERVER_INSTRUCTIONS, SERVER_INSTRUCTIONS_WITH_FILES, findPowerShell };
