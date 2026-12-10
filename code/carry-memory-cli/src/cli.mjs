import { randomUUID } from 'node:crypto';
import { appendFile, mkdir, readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { normalizeWorkspacePath, resolveMemoryScope } from './scope.mjs';
import { publishSubmission, submitScan } from './inbox.mjs';

export const CLI_VERSION = '0.1.0';

const HELP_TEXT = `Usage:
  carry-memory explicit [text] [options]
  carry-memory note [text] [options]
  carry-memory scan [--brain-root DIR]
  carry-memory paths [options]
  carry-memory status <submission-id> [options]

Subcommands:
  explicit    Submit an explicit user request to remember, update, or forget
  note        Submit an assistant-discovered durable observation or clue
  scan        Request one scan of authorized history sources
  paths       Print resolved Carry memory paths for the current workspace
  status      Read the last recorded state of a submitted request

Input options (explicit / note):
  --stdin                 Read submission text from standard input
  --file <path>           Read submission text from a UTF-8 file

Common options:
  --workspace <dir>       Target workspace directory (defaults to current working directory)
  --no-project            Use global memory only; cannot be combined with --workspace
  --brain-root <dir>      Carry memory root directory (overrides CARRY_BRAIN_ROOT)
  --host <name>           Host identifier (e.g. codex, claude-code, agy)
  --log <path>            Diagnostic JSONL output only; does not queue a submission
  --json                  Output JSON (for paths or status)
  -h, --help              Show this help message
  -v, --version           Show CLI version
`;

class UsageError extends Error {}

function detectHost(env = process.env) {
  if (!env) return 'unknown';
  if (env.CODEX_THREAD_ID || env.CODEX_SANDBOX || env.CODEX_CI) return 'codex';
  if (env.CLAUDECODE || env.CLAUDE_CODE || env.CLAUDE_CODE_ENTRYPOINT) return 'claude-code';
  if (env.ANTIGRAVITY_AGENT || env.AGY_SESSION_ID || env.AGY_CONVERSATION_ID) return 'agy';
  return 'unknown';
}

async function readStreamUtf8(stream) {
  const chunks = [];
  for await (const chunk of stream) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function resolveSubmissionText(positionals, values, stdin) {
  const hasPositional = positionals.length > 0;
  const hasStdin = Boolean(values.stdin);
  const hasFile = typeof values.file === 'string';
  const sourceCount = Number(hasPositional) + Number(hasStdin) + Number(hasFile);

  if (sourceCount === 0) {
    throw new UsageError('Missing submission text: provide text argument, --stdin, or --file <path>.');
  }
  if (sourceCount > 1) {
    throw new UsageError('Provide only one text source among positional text, --stdin, and --file.');
  }

  let raw;
  if (hasPositional) {
    raw = positionals.join(' ');
  } else if (hasStdin) {
    raw = await readStreamUtf8(stdin);
  } else {
    raw = await readFile(values.file, 'utf8');
  }

  const trimmed = raw.trim();
  if (!trimmed) {
    throw new UsageError('Submission text must not be empty.');
  }
  return trimmed;
}

function formatPathsText(scope) {
  const lines = [
    `brainRoot: ${scope.root}`,
    `globalCore: ${scope.globalCore}`,
    `globalTopics: ${scope.globalTopics}`,
  ];
  if (scope.project) {
    lines.push(
      `workspace: ${scope.project.workspace}`,
      `workspaceId: ${scope.project.id}`,
      `projectCore: ${scope.project.core}`,
      `projectTopics: ${scope.project.topics}`,
    );
  } else if (scope.workspaceError) {
    lines.push(`workspaceError: ${scope.workspaceError}`);
  }
  return lines.join('\n') + '\n';
}

export async function runCli(argv, io = {}) {
  const stdout = io.stdout ?? process.stdout;
  const stderr = io.stderr ?? process.stderr;
  const stdin = io.stdin ?? process.stdin;
  const env = io.env ?? process.env;
  const cwd = io.cwd ?? process.cwd();

  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      strict: true,
      options: {
        stdin: { type: 'boolean', default: false },
        file: { type: 'string' },
        workspace: { type: 'string' },
        'no-project': { type: 'boolean', default: false },
        'brain-root': { type: 'string' },
        host: { type: 'string' },
        log: { type: 'string' },
        json: { type: 'boolean', default: false },
        help: { type: 'boolean', short: 'h', default: false },
        version: { type: 'boolean', short: 'v', default: false },
      },
    });
  } catch (error) {
    stderr.write(`Error: ${error instanceof Error ? error.message : String(error)}\n`);
    stderr.write('Run "carry-memory --help" for usage.\n');
    return 2;
  }

  const { values, positionals } = parsed;

  if (values.help || positionals[0] === 'help' || (positionals.length === 0 && !values.version)) {
    stdout.write(HELP_TEXT);
    return 0;
  }

  if (values.version) {
    stdout.write(`${CLI_VERSION}\n`);
    return 0;
  }

  const [command, ...rest] = positionals;

  if (command !== 'explicit' && command !== 'note' && command !== 'paths' && command !== 'status' && command !== 'scan') {
    stderr.write(`Error: Unknown subcommand "${command}".\n`);
    stderr.write('Run "carry-memory --help" for usage.\n');
    return 2;
  }

  if (values['no-project'] && values.workspace !== undefined) {
    stderr.write('Error: --no-project and --workspace are mutually exclusive.\n');
    return 2;
  }
  const workspaceInput = command === 'status' || command === 'scan' || values['no-project'] ? null : values.workspace ? resolve(cwd, values.workspace) : cwd;
  const scope = await resolveMemoryScope(workspaceInput, {
    brainRoot: values['brain-root'],
    env,
  });

  if (scope.workspaceError) {
    stderr.write(`Error: Invalid workspace "${workspaceInput}": ${scope.workspaceError}\n`);
    return 2;
  }

  if (command === 'scan') {
    if(rest.length||values.stdin||values.file||values.log||values.workspace!==undefined||values['no-project']||values.host!==undefined||values.json){stderr.write('Error: scan accepts only --brain-root.\n');return 2;}
    try{const id=await submitScan(scope.root);stdout.write('queued scan submission '+id+' (not yet maintained)\n');return 0;}
    catch(error){stderr.write('Error: '+error.message+'\n');return 1;}
  }
  if (command === 'status') {
    const id = rest[0];
    if (rest.length !== 1 || !/^[0-9a-f]{8}-[0-9a-f]{4}-[45][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id) ||
        values.stdin || values.file || values.log || values.workspace !== undefined || values['no-project']) {
      stderr.write('Error: status requires one submission ID.\n');
      return 2;
    }
    try {
      let state;
      try {
        state = JSON.parse(await readFile(join(scope.root, 'receipts', id + '.json'), 'utf8'));
        if (state.id !== id || !['queued','running','completed','failed','rejected'].includes(state.state)) throw new Error('Invalid status receipt');
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        for (const dir of ['accepted', 'submissions']) {
          try {
            await readFile(join(scope.root, dir, id + '.json'), 'utf8');
            state = { id, state: 'queued' };
            break;
          } catch (error) { if (error.code !== 'ENOENT') throw error; }
        }
      }
      if (!state) { stderr.write('Error: Submission not found.\n'); return 1; }
      stdout.write(values.json ? JSON.stringify(state) + '\n' : id + ': ' + state.state + (state.report ? '\n' + state.report : '') + '\n');
      return 0;
    } catch (error) { stderr.write('Error: ' + error.message + '\n'); return 1; }
  }

  if (command === 'paths') {
    if (rest.length > 0 || values.stdin || values.file || values.log) {
      stderr.write('Error: "paths" does not accept positional text, --stdin, --file, or --log.\n');
      return 2;
    }
    if (values.json) {
      const payload = {
        brainRoot: scope.root,
        globalCore: scope.globalCore,
        globalTopics: scope.globalTopics,
        workspace: scope.project?.workspace ?? null,
        workspaceId: scope.project?.id ?? null,
        projectCore: scope.project?.core ?? null,
        projectTopics: scope.project?.topics ?? null,
      };
      stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
    } else {
      stdout.write(formatPathsText(scope));
    }
    return 0;
  }

  if (values.json) {
    stderr.write(`Error: --json is only supported with "paths" or "status".\n`);
    return 2;
  }

  try {
    const text = await resolveSubmissionText(rest, values, stdin);
    const id = randomUUID();

    const record = {
      id,
      kind: command,
      timestamp: new Date().toISOString(),
      cwd: normalizeWorkspacePath(cwd),
      workspace: scope.project?.workspace ?? null,
      workspaceId: scope.project?.id ?? null,
      host: values.host?.trim() || detectHost(env),
      text,
    };

    if (values.log) {
      const logPath = normalizeWorkspacePath(resolve(cwd, values.log));
      await mkdir(dirname(logPath), { recursive: true });
      await appendFile(logPath, `${JSON.stringify(record)}\n`, 'utf8');
      stdout.write(`logged ${command} submission ${id} (diagnostic only; not queued)\n`);
      return 0;
    }
    await publishSubmission(scope.root, record);

    if (command === 'explicit') {
      stdout.write(`accepted explicit submission ${id} (queued; not yet saved to memory files)\n`);
    } else {
      stdout.write(`accepted note submission ${id}\n`);
    }
    return 0;
  } catch (error) {
    if (error instanceof UsageError) {
      stderr.write(`Error: ${error.message}\n`);
      return 2;
    }
    stderr.write(`Error: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}
