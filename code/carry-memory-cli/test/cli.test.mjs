import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { access, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { CLI_VERSION, runCli } from '../src/cli.mjs';
import { hashWorkspaceId, normalizeWorkspacePath, resolveMemoryScope } from '../src/scope.mjs';
import { listSubmissionFiles, readSubmission } from '../src/inbox.mjs';

function makeIo(overrides = {}) {
  let out = '';
  let err = '';
  return {
    stdout: { write(chunk) { out += String(chunk); } },
    stderr: { write(chunk) { err += String(chunk); } },
    stdin: Readable.from([]),
    env: {},
    ...overrides,
    get out() { return out; },
    get err() { return err; },
  };
}

async function exists(target) {
  try {
    await access(target);
    return true;
  } catch {
    return false;
  }
}

test('--help and --version return 0 without side effects', async () => {
  const helpIo = makeIo();
  assert.equal(await runCli(['--help'], helpIo), 0);
  assert.match(helpIo.out, /carry-memory explicit/);
  assert.match(helpIo.out, /carry-memory note/);
  assert.match(helpIo.out, /carry-memory paths/);

  const verIo = makeIo();
  assert.equal(await runCli(['--version'], verIo), 0);
  assert.equal(verIo.out.trim(), CLI_VERSION);
});

test('explicit and note publish complete structured submissions and never touch memory files', async () => {
  const root = await mkdtemp(join(tmpdir(), 'carry-mem-cli-'));
  const workspace = await mkdtemp(join(tmpdir(), 'carry-mem-ws-'));
  try {
    const io1 = makeIo({ cwd: workspace, env: { CARRY_BRAIN_ROOT: root } });
    const code1 = await runCli(['explicit', '以后默认用中文回复，结论先行。', '--host', 'agy'], io1);
    assert.equal(code1, 0);
    assert.equal(io1.err, '');
    assert.match(io1.out, /^accepted explicit submission [0-9a-f-]+ \(queued; not yet saved to memory files\)\n$/);
    assert.doesNotMatch(io1.out, /stub/i);

    const io2 = makeIo({ cwd: workspace, env: { CARRY_BRAIN_ROOT: root } });
    const code2 = await runCli(['note', '实测：Windows 沙箱内执行 node 报拒绝访问，需沙箱外运行。', '--host', 'codex'], io2);
    assert.equal(code2, 0);
    assert.match(io2.out, /^accepted note submission [0-9a-f-]+\n$/);
    assert.doesNotMatch(io2.out, /stub/i);

    const files = await listSubmissionFiles(root);
    assert.equal(files.length, 2);
    const lines = await Promise.all(files.map(file => readSubmission(root, file)));
    lines.sort((a,b) => a.kind.localeCompare(b.kind));

    const canonicalWs = normalizeWorkspacePath(await realpath(workspace));
    const expectedId = createHash('sha256').update(canonicalWs, 'utf8').digest('hex');

    assert.equal(lines[0].kind, 'explicit');
    assert.equal(lines[0].host, 'agy');
    assert.equal(lines[0].workspace, canonicalWs);
    assert.equal(lines[0].workspaceId, expectedId);
    assert.equal(lines[0].text, '以后默认用中文回复，结论先行。');

    assert.equal(lines[1].kind, 'note');
    assert.equal(lines[1].host, 'codex');
    assert.equal(lines[1].text, '实测：Windows 沙箱内执行 node 报拒绝访问，需沙箱外运行。');

    assert.equal(await exists(join(root, 'global')), false);
    assert.equal(await exists(join(root, 'projects')), false);
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(workspace, { recursive: true, force: true });
  }
});

test('--stdin and --file handle multiline UTF-8, quotes, and custom --log/--brain-root precedence', async () => {
  const envRoot = await mkdtemp(join(tmpdir(), 'carry-mem-env-'));
  const flagRoot = await mkdtemp(join(tmpdir(), 'carry-mem-flag-'));
  const workspace = await mkdtemp(join(tmpdir(), 'carry-mem-ws-'));
  try {
    const multiline = '第一行：“保留双引号”\n第二行：\'单引号\' 与条件例外（测试目录除外）';
    const stdinIo = makeIo({
      cwd: workspace,
      env: { CARRY_BRAIN_ROOT: envRoot },
      stdin: Readable.from([multiline]),
    });
    const code1 = await runCli(['explicit', '--stdin', '--brain-root', flagRoot], stdinIo);
    assert.equal(code1, 0);
    assert.equal(await exists(join(envRoot, 'submissions')), false);
    const entries1 = await Promise.all((await listSubmissionFiles(flagRoot)).map(file => readSubmission(flagRoot, file)));
    assert.equal(entries1.length, 1);
    assert.equal(entries1[0].text, multiline);

    const inputFile = join(workspace, 'note.txt');
    const customLog = join(workspace, 'custom.jsonl');
    await writeFile(inputFile, '文件输入：根因是 N+1 查询，非缓存缺失。\n', 'utf8');

    const fileIo = makeIo({ cwd: workspace, env: { CARRY_BRAIN_ROOT: envRoot } });
    const code2 = await runCli(['note', '--file', inputFile, '--log', customLog], fileIo);
    assert.equal(code2, 0);
    assert.match(fileIo.out, /diagnostic only; not queued/);
    assert.deepEqual(await listSubmissionFiles(envRoot), []);
    const entries2 = (await readFile(customLog, 'utf8')).trim().split('\n').map(l => JSON.parse(l));
    assert.equal(entries2.length, 1);
    assert.equal(entries2[0].text, '文件输入：根因是 N+1 查询，非缓存缺失。');

    const missingIo = makeIo({ cwd: workspace, env: { CARRY_BRAIN_ROOT: envRoot } });
    assert.equal(await runCli(['note', '--file', join(workspace, 'missing.txt')], missingIo), 1);
    assert.match(missingIo.err, /Error:/);
  } finally {
    await rm(envRoot, { recursive: true, force: true });
    await rm(flagRoot, { recursive: true, force: true });
    await rm(workspace, { recursive: true, force: true });
  }
});

test('Windows drive-letter normalization yields identical workspaceId and paths outputs cleanly', async () => {
  assert.equal(
    normalizeWorkspacePath('d:\\Workspace\\ai-projects\\ai-toolkit'),
    'D:\\Workspace\\ai-projects\\ai-toolkit',
  );
  assert.equal(
    hashWorkspaceId('d:\\Workspace\\ai-projects\\ai-toolkit'),
    hashWorkspaceId('D:\\Workspace\\ai-projects\\ai-toolkit'),
  );
  assert.equal(normalizeWorkspacePath('/unix/path/repo'), '/unix/path/repo');

  const root = await mkdtemp(join(tmpdir(), 'carry-mem-paths-'));
  const workspace = await mkdtemp(join(tmpdir(), 'carry-mem-ws-'));
  try {
    const scope = await resolveMemoryScope(workspace, { brainRoot: root });
    const textIo = makeIo({ cwd: workspace, env: { CARRY_BRAIN_ROOT: root } });
    assert.equal(await runCli(['paths'], textIo), 0);
    assert.match(textIo.out, new RegExp(`workspaceId: ${scope.project.id}`));
    assert.ok(textIo.out.includes(`globalCore: ${scope.globalCore}`));
    assert.ok(textIo.out.includes(`projectCore: ${scope.project.core}`));

    const jsonIo = makeIo({ cwd: workspace, env: { CARRY_BRAIN_ROOT: root } });
    assert.equal(await runCli(['paths', '--json'], jsonIo), 0);
    const parsed = JSON.parse(jsonIo.out);
    assert.equal(parsed.brainRoot, scope.root);
    assert.equal(parsed.workspaceId, scope.project.id);
    assert.equal(parsed.globalCore, scope.globalCore);
    assert.equal(parsed.projectCore, scope.project.core);

    assert.equal(await exists(join(root, 'submissions')), false);
    assert.equal(await exists(join(root, 'global')), false);
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(workspace, { recursive: true, force: true });
  }
});

test('invalid arguments return exit code 2', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'carry-mem-err-'));
  try {
    const cases = [
      ['unknown', 'hello'],
      ['explicit'],
      ['note', '   '],
      ['explicit', 'abc', '--stdin'],
      ['explicit', 'abc', '--workspace', join(workspace, 'does-not-exist')],
      ['paths', 'extra'],
      ['explicit', 'abc', '--json'],
      ['paths', '--no-project', '--workspace', workspace],
    ];
    for (const argv of cases) {
      const io = makeIo({ cwd: workspace });
      const code = await runCli(argv, io);
      assert.equal(code, 2, `expected exit 2 for argv=${JSON.stringify(argv)}, got ${code}`);
      assert.match(io.err, /Error:/);
    }
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('global-only submissions have no project; concurrent producers preserve every payload', async () => {
  const root = await mkdtemp(join(tmpdir(), 'carry-cli-global-'));
  const workspace = await mkdtemp(join(tmpdir(), 'carry-cli-ws-'));
  try {
    const options = { cwd: workspace, env: { CARRY_BRAIN_ROOT: root } };
    const pathIo = makeIo(options);
    assert.equal(await runCli(['paths', '--no-project', '--json'], pathIo), 0);
    const paths = JSON.parse(pathIo.out);
    assert.equal(paths.workspace, null);
    assert.equal(paths.projectCore, null);
    assert.equal(await exists(join(root, 'submissions')), false);
    const count = 12;
    await Promise.all(Array.from({ length: count }, async (_, i) => {
      const io = makeIo(options);
      assert.equal(await runCli(['explicit', 'fixture ' + i, '--no-project', '--host', 'chatgpt'], io), 0);
      assert.match(io.out, /queued; not yet saved/);
    }));
    const files = await listSubmissionFiles(root);
    assert.equal(files.length, count);
    const records = await Promise.all(files.map(f => readSubmission(root, f)));
    assert.equal(new Set(records.map(r => r.id)).size, count);
    assert.equal(new Set(records.map(r => r.text)).size, count);
    assert.ok(records.every(r => r.workspace === null && r.workspaceId === null && r.host === 'chatgpt'));
    await writeFile(join(root, 'submissions', records[0].id + '.tmp'), '{');
    assert.equal((await listSubmissionFiles(root)).length, count);
    await assert.rejects(readSubmission(root, '../anything.json'), /filename/);
    assert.equal(await exists(join(root, 'global')), false);
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(workspace, { recursive: true, force: true });
  }
});

test('scan uses the shared inbox and existing status without creating a queue',async()=>{
 const root=await mkdtemp(join(tmpdir(),'carry-scan-cli-'));
 try{
  const io=makeIo({env:{CARRY_BRAIN_ROOT:root}});
  assert.equal(await runCli(['scan'],io),0,io.err);
  const [name]=await listSubmissionFiles(root);
  const record=await readSubmission(root,name);
  assert.equal(record.kind,'scan');
  assert.match(io.out,new RegExp(record.id));
  assert.equal(await exists(join(root,'maintenance.sqlite')),false);
  const status=makeIo({env:{CARRY_BRAIN_ROOT:root}});
  assert.equal(await runCli(['status',record.id,'--json'],status),0,status.err);
  assert.equal(JSON.parse(status.out).state,'queued');
  assert.equal(await runCli(['scan','unexpected'],makeIo({env:{CARRY_BRAIN_ROOT:root}})),2);
 }finally{await rm(root,{recursive:true,force:true})}
});
