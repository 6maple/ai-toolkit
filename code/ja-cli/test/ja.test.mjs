import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  runCli,
  isValidDirName,
  extractContextTokens,
  parseJsonlText,
  computeMemoryWatermarks,
  dedupePendingNotes,
  evaluateMemoryTrigger,
  extractExternalMemoryPaths,
  parsePorcelainZ,
  CONTEXT_TOKEN_REANCHOR_DELTA,
  RAW_LOG_REANCHOR_BYTES,
  ZSTD_LOG_REANCHOR_BYTES,
  MEMORY_DIGEST_T_MIN_MS,
  MEMORY_DIGEST_T_MAX_MS,
  MEMORY_TIDY_T_MAX_MS,
  MEMORY_PROMPT_SNOOZE_MS,
  NOTE_DEMOTE_LINE_THRESHOLD,
  NOTE_DEMOTE_BYTE_THRESHOLD,
  findOrphanSubnotes
} from '../bin/ja.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const BIN_PATH = path.resolve(__dirname, '..', 'bin', 'ja.mjs');
const EXPECTED_SKILL_MD = path.resolve(__dirname, '..', '..', '..', 'skills', 'ja', 'SKILL.md');

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ja-cli-test-'));
}

test('bare ja prints SKILL.md path', () => {
  const res = runCli([], { env: {} });
  assert.equal(res.exitCode, 0);
  assert.equal(res.stdout.trim(), `请阅读 ${EXPECTED_SKILL_MD}`);
});

test('isValidDirName enforces strict whitelist and rejects unsafe/reserved names', () => {
  assert.equal(isValidDirName('auth-flow'), true);
  assert.equal(isValidDirName('登录_v2.1'), true);
  assert.equal(isValidDirName('../escape'), false);
  assert.equal(isValidDirName('a/b'), false);
  assert.equal(isValidDirName('a\\b'), false);
  assert.equal(isValidDirName('has space'), false);
  assert.equal(isValidDirName('.hidden'), false);
  assert.equal(isValidDirName('trailing.'), false);
  assert.equal(isValidDirName('CON'), false);
  assert.equal(isValidDirName('nul.txt'), false);
});

test('ja grill without dir shows empty hint then shows INDEX.md once created', () => {
  const cwd = makeTempDir();
  const res1 = runCli(['grill'], { cwd, env: {} });
  assert.equal(res1.exitCode, 0);
  assert.match(res1.stdout, /当前尚无总索引/);

  const resCreate = runCli(['grill', 'auth-flow'], { cwd, env: {} });
  assert.equal(resCreate.exitCode, 0);
  assert.match(resCreate.stdout, /# Grill/);
  assert.doesNotMatch(resCreate.stdout, /续谈提示/);

  const notePath = path.join(cwd, '.ja', 'notes', 'auth-flow', 'NOTE.md');
  assert.equal(fs.existsSync(notePath), true);
  const skeleton = fs.readFileSync(notePath, 'utf8');
  assert.match(skeleton, /## 目标与范围/);
  assert.match(skeleton, /\[sessions\.jsonl\]\(\.\/sessions\.jsonl\)/);

  const res2 = runCli(['grill'], { cwd, env: {} });
  assert.match(res2.stdout, /\[auth-flow\]\(\.\/auth-flow\/NOTE\.md\)/);
});

test('INDEX.md exact match prevents substring collision (auth-v2 vs auth) and resume never overwrites NOTE.md', () => {
  const cwd = makeTempDir();
  runCli(['grill', 'auth-v2'], { cwd, env: {} });
  runCli(['grill', 'auth'], { cwd, env: {} });

  const indexPath = path.join(cwd, '.ja', 'notes', 'INDEX.md');
  const indexText = fs.readFileSync(indexPath, 'utf8');
  assert.match(indexText, /\(\.\/auth-v2\/NOTE\.md\)/);
  assert.match(indexText, /\(\.\/auth\/NOTE\.md\)/);

  const notePath = path.join(cwd, '.ja', 'notes', 'auth', 'NOTE.md');
  fs.writeFileSync(notePath, '# auth\n\n用户手写内容\n', 'utf8');

  const resumeRes = runCli(['grill', 'auth'], {
    cwd,
    env: {},
    now: new Date(Date.now() + 3 * 24 * 60 * 60 * 1000)
  });
  assert.equal(resumeRes.exitCode, 0);
  assert.match(resumeRes.stdout, /续谈提示：距上次记录已隔 3 天/);
  assert.equal(fs.readFileSync(notePath, 'utf8'), '# auth\n\n用户手写内容\n');
});

test('Antigravity env auto-detects .system_generated/logs/transcript.jsonl and triggers reanchor only after first question round', () => {
  const cwd = makeTempDir();
  const appDataDir = makeTempDir();
  const convId = 'conv-test-1234';
  const logDir = path.join(appDataDir, 'brain', convId, '.system_generated', 'logs');
  fs.mkdirSync(logDir, { recursive: true });
  const logPath = path.join(logDir, 'transcript.jsonl');
  fs.writeFileSync(logPath, 'a'.repeat(10 * 1024), 'utf8');

  const env = {
    ANTIGRAVITY_CONVERSATION_ID: convId,
    ANTIGRAVITY_APP_DATA_DIR: appDataDir
  };

  const t0 = new Date('2026-12-29T10:00:00.000Z');
  const t2m = new Date('2026-12-29T10:02:00.000Z');
  // Anchor at 10 KB
  runCli(['grill', 'topic-a'], { cwd, env, now: t0 });

  // Grow by 120 KB BEFORE first grill-question (e.g. heavy Turn-1 reading)
  fs.writeFileSync(logPath, 'a'.repeat(130 * 1024), 'utf8');
  const q1 = runCli(['grill-question', 'topic-a'], { cwd, env, now: t0 });
  assert.equal(q1.exitCode, 0);
  assert.doesNotMatch(q1.stdout, /# 中程召回与校准/, 'first grill-question after anchor must NOT trigger reanchor');

  // Second grill-question: delta is still >= 100 KB from anchor -> triggers reanchor!
  const q2 = runCli(['grill-question', 'topic-a'], { cwd, env, now: t0 });
  assert.match(q2.stdout, /# 中程召回与校准/);
  assert.match(q2.stdout, /会话日志已增长 120 KB/);

  // Third grill-question 2 min later (next normal round after reanchor) -> does NOT trigger
  const q3 = runCli(['grill-question', 'topic-a'], { cwd, env, now: t2m });
  assert.doesNotMatch(q3.stdout, /# 中程召回与校准/);

  // Verify sessions.jsonl captured real path and bytes
  const rows = fs
    .readFileSync(path.join(cwd, '.ja', 'notes', 'topic-a', 'sessions.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l));
  assert.equal(rows.length, 4);
  assert.equal(rows[0].host, 'antigravity');
  assert.equal(rows[0].path, logPath);
  assert.equal(rows[0].bytes, 10 * 1024);
  assert.equal(rows[1].reanchored, false);
  assert.equal(rows[2].reanchored, true);
  assert.equal(rows[3].reanchored, false);
});

test('Codex env respects CODEX_HOME and locates rollout jsonl', () => {
  const cwd = makeTempDir();
  const codexHome = makeTempDir();
  const threadId = '01a2b1e4-test-thread';
  const dayDir = path.join(codexHome, 'sessions', '2026', '12', '27');
  fs.mkdirSync(dayDir, { recursive: true });
  const rollout = path.join(dayDir, `rollout-2026-12-27T10-00-00-${threadId}.jsonl`);
  fs.writeFileSync(rollout, 'x'.repeat(2048), 'utf8');

  runCli(['grill', 'codex-topic'], {
    cwd,
    env: { CODEX_THREAD_ID: threadId, CODEX_HOME: codexHome }
  });

  const row = JSON.parse(
    fs.readFileSync(path.join(cwd, '.ja', 'notes', 'codex-topic', 'sessions.jsonl'), 'utf8').trim()
  );
  assert.equal(row.host, 'codex');
  assert.equal(row.id, threadId);
  assert.equal(row.path, rollout);
  assert.equal(row.bytes, 2048);
});

test('Manual --session arg path (DSH .zstd) is inherited by grill-question and uses 25 KB threshold', () => {
  const cwd = makeTempDir();
  const fakeDsh = path.join(makeTempDir(), 'session.v4.jsonl.zstd');
  fs.writeFileSync(fakeDsh, Buffer.alloc(5 * 1024));

  runCli(['grill', 'dsh-topic', '--session', fakeDsh], { cwd, env: {} });

  // First question without passing arg2 -> inherits fakeDsh!
  fs.writeFileSync(fakeDsh, Buffer.alloc(10 * 1024));
  const q1 = runCli(['grill-question', 'dsh-topic'], { cwd, env: {} });
  assert.doesNotMatch(q1.stdout, /未检测到会话 ID/);
  assert.doesNotMatch(q1.stdout, /# 中程召回与校准/);

  // Grow past 5 KB + 25 KB threshold
  fs.writeFileSync(fakeDsh, Buffer.alloc(5 * 1024 + ZSTD_LOG_REANCHOR_BYTES));
  const q2 = runCli(['grill-question', 'dsh-topic'], { cwd, env: {} });
  assert.match(q2.stdout, /# 中程召回与校准/);
});

test('Fallback reanchor triggers at 3 rounds or 30 minutes when no session log is available', () => {
  const cwd = makeTempDir();
  const t0 = new Date('2026-12-27T08:00:00.000Z');
  runCli(['grill', 'fallback-topic'], { cwd, env: { CLAUDE_CODE_SESSION_ID: 'cl-1' }, now: t0 });

  const q1 = runCli(['grill-question', 'fallback-topic'], { cwd, env: { CLAUDE_CODE_SESSION_ID: 'cl-1' }, now: t0 });
  const q2 = runCli(['grill-question', 'fallback-topic'], { cwd, env: { CLAUDE_CODE_SESSION_ID: 'cl-1' }, now: t0 });
  const q3 = runCli(['grill-question', 'fallback-topic'], { cwd, env: { CLAUDE_CODE_SESSION_ID: 'cl-1' }, now: t0 });
  const q4 = runCli(['grill-question', 'fallback-topic'], { cwd, env: { CLAUDE_CODE_SESSION_ID: 'cl-1' }, now: t0 });

  assert.doesNotMatch(q1.stdout, /# 中程召回与校准/);
  assert.doesNotMatch(q2.stdout, /# 中程召回与校准/);
  assert.doesNotMatch(q3.stdout, /# 中程召回与校准/);
  assert.match(q4.stdout, /# 中程召回与校准/);
  assert.match(q4.stdout, /连续 3 轮/);

  // After reanchor reset: 1st question after anchor does not fire even after 35 min; 2nd does!
  const t35 = new Date('2026-12-27T08:35:00.000Z');
  const q5 = runCli(['grill-question', 'fallback-topic'], { cwd, env: { CLAUDE_CODE_SESSION_ID: 'cl-1' }, now: t35 });
  const q6 = runCli(['grill-question', 'fallback-topic'], { cwd, env: { CLAUDE_CODE_SESSION_ID: 'cl-1' }, now: t35 });
  assert.doesNotMatch(q5.stdout, /# 中程召回与校准/);
  assert.match(q6.stdout, /# 中程召回与校准/);
  assert.match(q6.stdout, /已过 35 分钟/);
});

test('NOTE.md > 200 lines triggers ./<子题>.md demote reminder in both grill-question and grill-close', () => {
  const cwd = makeTempDir();
  const fakeHome = makeTempDir();
  runCli(['grill', 'big-note'], { cwd, env: {}, homedir: fakeHome });
  const notePath = path.join(cwd, '.ja', 'notes', 'big-note', 'NOTE.md');
  fs.writeFileSync(notePath, Array.from({ length: 205 }, (_, i) => `line ${i + 1}`).join('\n'), 'utf8');

  const q = runCli(['grill-question', 'big-note'], { cwd, env: {}, homedir: fakeHome });
  assert.match(q.stdout, /笔记超长提醒/);
  assert.match(q.stdout, /\.\/<子题>\.md/);

  const c = runCli(['grill-close', 'big-note'], { cwd, env: {}, homedir: fakeHome });
  assert.match(c.stdout, /笔记超长提醒/);
  assert.match(c.stdout, /\.\/<子题>\.md/);
  assert.match(c.stdout, /# 收尾前卡点/);
});

test('Non-existent or missing dirName in grill-question/grill-close fails fast without creating dir', () => {
  const cwd = makeTempDir();
  runCli(['grill', 'existing-one'], { cwd, env: {} });

  const missingQ = runCli(['grill-question', 'typo-dir'], { cwd, env: {} });
  assert.equal(missingQ.exitCode, 1);
  assert.match(missingQ.stderr, /未找到事项目录/);
  assert.match(missingQ.stderr, /existing-one/);
  assert.equal(fs.existsSync(path.join(cwd, '.ja', 'notes', 'typo-dir')), false);

  const bareQ = runCli(['grill-question'], { cwd, env: {} });
  assert.equal(bareQ.exitCode, 1);
  assert.match(bareQ.stderr, /缺少 <目录名>/);

  const bareClose = runCli(['grill-close'], { cwd, env: {} });
  assert.equal(bareClose.exitCode, 1);
  assert.match(bareClose.stderr, /缺少 <目录名>/);
  assert.match(bareClose.stderr, /existing-one/);
});

test('Direct subprocess execution of bin/ja.mjs works end-to-end', () => {
  const out = execFileSync(process.execPath, [BIN_PATH], { encoding: 'utf8' });
  assert.equal(out.trim(), `请阅读 ${EXPECTED_SKILL_MD}`);
});

test('ja grill injects ~/.ja/memory/INDEX.md and ja grill-close injects memory-maintenance.md pointer', () => {
  const cwd = makeTempDir();
  const fakeHome = makeTempDir();
  const expectedIndex = path.join(fakeHome, '.ja', 'memory', 'INDEX.md');
  const expectedMaint = path.join(fakeHome, '.ja', 'memory', 'global', 'topics', 'memory-maintenance.md');

  const g = runCli(['grill', 'mem-check'], { cwd, env: {}, homedir: fakeHome });
  assert.equal(g.exitCode, 0);
  assert.equal(g.stdout.includes(expectedIndex), true);

  const c = runCli(['grill-close', 'mem-check'], { cwd, env: {}, homedir: fakeHome });
  assert.equal(c.exitCode, 0);
  assert.equal(c.stdout.includes(expectedMaint), true);
  assert.match(c.stdout, /检查长期记忆/);
});

test('RAW_LOG_REANCHOR_BYTES is 100 KB', () => {
  assert.equal(RAW_LOG_REANCHOR_BYTES, 100 * 1024);
});

test('Claude Code env locates projects/<slug>/<sessionId>.jsonl and triggers 100 KB reanchor with Line-1 banner', () => {
  const cwd = makeTempDir();
  const claudeDir = makeTempDir();
  const sessionId = '64d30a34-test-claude';
  const projDir = path.join(claudeDir, 'projects', 'D--Workspace-demo');
  fs.mkdirSync(projDir, { recursive: true });
  const logPath = path.join(projDir, `${sessionId}.jsonl`);
  fs.writeFileSync(logPath, 'x'.repeat(8 * 1024), 'utf8');

  const env = { CLAUDE_CODE_SESSION_ID: sessionId, CLAUDE_CONFIG_DIR: claudeDir };
  runCli(['grill', 'claude-topic'], { cwd, env });

  // First question does not trigger reanchor
  fs.writeFileSync(logPath, 'x'.repeat(120 * 1024), 'utf8');
  const q1 = runCli(['grill-question', 'claude-topic'], { cwd, env });
  assert.doesNotMatch(q1.stdout, /【触发中程召回/);

  // Second question triggers 100 KB byte-fallback reanchor and surfaces alert right on Line 1
  const q2 = runCli(['grill-question', 'claude-topic'], { cwd, env });
  const firstLine = q2.stdout.split('\n')[0];
  assert.match(firstLine, /【中程召回：会话日志已增长 112 KB；下方含漂移校准与完整流程，请完整阅读】/);
  assert.match(q2.stdout, /# 中程召回与校准/);

  const rows = fs
    .readFileSync(path.join(cwd, '.ja', 'notes', 'claude-topic', 'sessions.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l));
  assert.equal(rows[0].host, 'claude');
  assert.equal(rows[0].path, logPath);
  assert.equal(rows[0].bytes, 8 * 1024);
  assert.equal(rows[2].reanchored, true);
});

test('Line 1 surfaces NOTE.md > 200 lines alert in both grill-question and grill-close', () => {
  const cwd = makeTempDir();
  const fakeHome = makeTempDir();
  runCli(['grill', 'long-note'], { cwd, env: {}, homedir: fakeHome });
  const notePath = path.join(cwd, '.ja', 'notes', 'long-note', 'NOTE.md');
  fs.writeFileSync(notePath, Array.from({ length: 205 }, (_, i) => `line ${i + 1}`).join('\n'), 'utf8');

  const q = runCli(['grill-question', 'long-note'], { cwd, env: {}, homedir: fakeHome });
  assert.match(q.stdout.split('\n')[0], /【笔记超长：205行\/\d+\.\dKB】/);

  const c = runCli(['grill-close', 'long-note'], { cwd, env: {}, homedir: fakeHome });
  assert.match(c.stdout.split('\n')[0], /【笔记超长：205行\/\d+\.\dKB】/);
});

test('Static/non-growing manual session file falls back to 3 rounds or 30 minutes instead of stalling reanchor', () => {
  const cwd = makeTempDir();
  const staticLog = path.join(makeTempDir(), 'old-codex-rollout.jsonl');
  fs.writeFileSync(staticLog, 'x'.repeat(50 * 1024), 'utf8');
  const t0 = new Date('2026-12-28T12:00:00.000Z');

  runCli(['grill', 'static-topic', '--session', staticLog], { cwd, env: {}, now: t0 });

  // Rounds 1-3 with delta === 0 do not fire prematurely; round 4 (3 rounds since anchor) falls back and triggers
  const q1 = runCli(['grill-question', 'static-topic'], { cwd, env: {}, now: t0 });
  const q2 = runCli(['grill-question', 'static-topic'], { cwd, env: {}, now: t0 });
  const q3 = runCli(['grill-question', 'static-topic'], { cwd, env: {}, now: t0 });
  const q4 = runCli(['grill-question', 'static-topic'], { cwd, env: {}, now: t0 });

  assert.doesNotMatch(q1.stdout, /# 中程召回与校准/);
  assert.doesNotMatch(q2.stdout, /# 中程召回与校准/);
  assert.doesNotMatch(q3.stdout, /# 中程召回与校准/);
  assert.match(q4.stdout.split('\n')[0], /【中程召回：距上次核心引导已连续 3 轮；下方含漂移校准与完整流程，请完整阅读】/);
  assert.match(q4.stdout, /# 中程召回与校准/);

  // After reanchor reset, crossing 30 minutes with delta === 0 also triggers on 2nd question
  const t35 = new Date('2026-12-28T12:35:00.000Z');
  const q5 = runCli(['grill-question', 'static-topic'], { cwd, env: {}, now: t35 });
  const q6 = runCli(['grill-question', 'static-topic'], { cwd, env: {}, now: t35 });
  assert.doesNotMatch(q5.stdout, /# 中程召回与校准/);
  assert.match(q6.stdout.split('\n')[0], /【中程召回：距上次核心引导已过 35 分钟；下方含漂移校准与完整流程，请完整阅读】/);
});

test('ja grill <dir> and ja grill-question do not repeat session ID nagging when env has no session', () => {
  const cwd = makeTempDir();
  const entry = runCli(['grill'], { cwd, env: {} });
  assert.match(entry.stdout, /勿填待续谈的历史会话/);

  const start = runCli(['grill', 'quiet-topic'], { cwd, env: {} });
  assert.doesNotMatch(start.stdout, /会话提示/);

  const q1 = runCli(['grill-question', 'quiet-topic'], { cwd, env: {} });
  assert.doesNotMatch(q1.stdout, /会话提示/);
});

test('Claude Code real context tokens use 50k threshold (no spam at 20k) and trigger immediately on compaction drop', () => {
  const cwd = makeTempDir();
  const claudeDir = makeTempDir();
  const sessionId = 'cc-tok-test';
  const projDir = path.join(claudeDir, 'projects', 'D--Workspace-demo');
  fs.mkdirSync(projDir, { recursive: true });
  const logPath = path.join(projDir, `${sessionId}.jsonl`);

  const mkAssistant = (inp, cacheCreate, cacheRead, model = 'anthropic/claude-sonnet-5.6') =>
    JSON.stringify({
      type: 'assistant',
      message: {
        model,
        usage: {
          input_tokens: inp,
          cache_creation_input_tokens: cacheCreate,
          cache_read_input_tokens: cacheRead,
          output_tokens: 200
        }
      }
    });

  // Start at 48k context tokens (with <synthetic> trailing row that must be ignored)
  fs.writeFileSync(
    logPath,
    `${mkAssistant(2, 1855, 46566)}\n${mkAssistant(1, 0, 0, '<synthetic>')}\n`,
    'utf8'
  );
  const env = { CLAUDE_CODE_SESSION_ID: sessionId, CLAUDE_CONFIG_DIR: claudeDir };
  const t0 = new Date('2026-12-29T10:00:00.000Z');
  const t5m = new Date('2026-12-29T10:05:00.000Z');
  const t10m = new Date('2026-12-29T10:10:00.000Z');

  assert.equal(CONTEXT_TOKEN_REANCHOR_DELTA, 50_000);
  assert.equal(extractContextTokens(logPath), 48423);

  runCli(['grill', 'tok-topic'], { cwd, env, now: t0 });

  // Round 1 (+25k tokens, even with >200 KB file padding): full grill-question, NO reanchor
  fs.appendFileSync(logPath, `${' '.repeat(220 * 1024)}\n${mkAssistant(3, 25000, 48420)}\n`, 'utf8');
  const q1 = runCli(['grill-question', 'tok-topic'], { cwd, env, now: t0 });
  assert.doesNotMatch(q1.stdout, /# 中程召回与校准/);
  assert.match(q1.stdout, /# 发问前卡点/);

  // Round 2 (+38k tokens < 50k): brief intermediate receipt, NO reanchor!
  fs.appendFileSync(logPath, `${mkAssistant(3, 13000, 73423)}\n`, 'utf8');
  const q2 = runCli(['grill-question', 'tok-topic'], { cwd, env, now: t0 });
  assert.doesNotMatch(q2.stdout, /# 中程召回与校准/);
  assert.match(q2.stdout, /# 发问前快检/);
  assert.match(q2.stdout, /\+38k \/ 50k tokens/);

  // Round 3 (+55k tokens >= 50k): triggers reanchor + full grill-question!
  fs.appendFileSync(logPath, `${mkAssistant(3, 17000, 86423)}\n`, 'utf8');
  const q3 = runCli(['grill-question', 'tok-topic'], { cwd, env, now: t0 });
  assert.match(q3.stdout.split('\n')[0], /【中程召回：会话上下文已增长 55k tokens；下方含漂移校准与完整流程，请完整阅读】/);
  assert.match(q3.stdout, /# 中程召回与校准/);
  assert.match(q3.stdout, /# 发问前卡点/);

  // Compaction drop (103k -> 45k tokens) triggers IMMEDIATELY even on first round after anchor!
  fs.appendFileSync(logPath, `${mkAssistant(2, 5000, 40000)}\n`, 'utf8');
  const q4 = runCli(['grill-question', 'tok-topic'], { cwd, env, now: t5m });
  assert.match(q4.stdout.split('\n')[0], /【中程召回：会话上下文已压缩（103k → 45k tokens）；下方含漂移校准与完整流程，请完整阅读】/);
  assert.match(q4.stdout, /# 中程召回与校准/);

  // Normal round after compaction anchor (+12k tokens) uses brief receipt
  fs.appendFileSync(logPath, `${mkAssistant(2, 12000, 45000)}\n`, 'utf8');
  const q5 = runCli(['grill-question', 'tok-topic'], { cwd, env, now: t10m });
  assert.doesNotMatch(q5.stdout, /# 中程召回与校准/);
  assert.match(q5.stdout, /# 发问前卡点/);
});

test('Codex token_count and DSH uncompressed usage extract real context tokens without double-counting cache', () => {
  const dir = makeTempDir();
  const codexLog = path.join(dir, 'codex.jsonl');
  fs.writeFileSync(
    codexLog,
    `${JSON.stringify({
      type: 'event_msg',
      payload: {
        type: 'token_count',
        info: {
          last_token_usage: {
            input_tokens: 240942,
            cached_input_tokens: 239369,
            output_tokens: 785,
            total_tokens: 241727
          }
        }
      }
    })}\n`,
    'utf8'
  );
  assert.equal(extractContextTokens(codexLog), 240942);

  const dshLog = path.join(dir, 'dsh.jsonl');
  fs.writeFileSync(
    dshLog,
    `${JSON.stringify({
      type: 'step/end',
      data: { usage: { inputTokens: 21102, cacheReadTokens: 21760, outputTokens: 279, totalTokens: 43141 } }
    })}\n`,
    'utf8'
  );
  assert.equal(extractContextTokens(dshLog), 42862);
});

test('Same-turn retry within 60s re-emits grill-reanchor.md once without infinite looping', () => {
  const cwd = makeTempDir();
  const t0 = new Date('2026-12-29T12:00:00.000Z');
  const t15s = new Date('2026-12-29T12:00:15.000Z');
  const t25s = new Date('2026-12-29T12:00:25.000Z');

  runCli(['grill', 'retry-topic'], { cwd, env: {}, now: t0 });
  runCli(['grill-question', 'retry-topic'], { cwd, env: {}, now: t0 });
  runCli(['grill-question', 'retry-topic'], { cwd, env: {}, now: t0 });
  runCli(['grill-question', 'retry-topic'], { cwd, env: {}, now: t0 });

  // 4th call triggers reanchor
  const q4 = runCli(['grill-question', 'retry-topic'], { cwd, env: {}, now: t0 });
  assert.match(q4.stdout, /# 中程召回与校准/);

  // Immediate retry 15s later (e.g. after truncated output) STILL emits grill-reanchor.md!
  const retry1 = runCli(['grill-question', 'retry-topic'], { cwd, env: {}, now: t15s });
  assert.match(retry1.stdout.split('\n')[0], /【中程召回（补读）：距上次核心引导已连续 3 轮；下方含漂移校准与完整流程，请完整阅读】/);
  assert.match(retry1.stdout, /# 中程召回与校准/);

  // A 2nd retry 10s later does NOT loop
  const retry2 = runCli(['grill-question', 'retry-topic'], { cwd, env: {}, now: t25s });
  assert.doesNotMatch(retry2.stdout, /# 中程召回与校准/);
});

test('Byte shrinkage (delta < 0) triggers immediate reanchor when token usage is absent', () => {
  const cwd = makeTempDir();
  const logPath = path.join(makeTempDir(), 'compactable.jsonl');
  fs.writeFileSync(logPath, 'a'.repeat(120 * 1024), 'utf8');
  const t0 = new Date('2026-12-29T12:00:00.000Z');

  runCli(['grill', 'shrink-topic', '--session', logPath], { cwd, env: {}, now: t0 });
  fs.writeFileSync(logPath, 'a'.repeat(30 * 1024), 'utf8');

  const q1 = runCli(['grill-question', 'shrink-topic'], { cwd, env: {}, now: t0 });
  assert.match(q1.stdout.split('\n')[0], /【中程召回：会话日志已缩容或压缩；下方含漂移校准与完整流程，请完整阅读】/);
  assert.match(q1.stdout, /# 中程召回与校准/);
});

test('Re-entering ja grill without session arg does not resurrect an older session path on grill-question', () => {
  const cwd = makeTempDir();
  const oldLog = path.join(makeTempDir(), 'old-session.jsonl');
  fs.writeFileSync(oldLog, 'x'.repeat(20 * 1024), 'utf8');
  const t0 = new Date('2026-12-28T12:00:00.000Z');
  const t1 = new Date('2026-12-29T14:00:00.000Z');

  runCli(['grill', 'reopen-topic', '--session', oldLog], { cwd, env: {}, now: t0 });
  runCli(['grill', 'reopen-topic'], { cwd, env: {}, now: t1 });
  runCli(['grill-question', 'reopen-topic'], { cwd, env: {}, now: t1 });

  const rows = fs
    .readFileSync(path.join(cwd, '.ja', 'notes', 'reopen-topic', 'sessions.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l));
  assert.equal(rows.length, 3);
  assert.equal(rows[0].path, oldLog);
  assert.equal(rows[1].path, null);
  assert.equal(rows[2].path, null);
  assert.equal(rows[2].host, null);
});


// ---------- Memory loop & submit tests ----------

function initTestMemoryHome(fakeHome, { withGit = false } = {}) {
  const memDir = path.join(fakeHome, '.ja', 'memory');
  fs.mkdirSync(path.join(memDir, 'global', 'topics'), { recursive: true });
  fs.mkdirSync(path.join(memDir, 'projects', 'demo', 'topics'), { recursive: true });
  fs.mkdirSync(path.join(memDir, 'drafts'), { recursive: true });

  fs.writeFileSync(path.join(memDir, '.gitignore'), '.notes.jsonl\n.state.jsonl\n', 'utf8');
  fs.writeFileSync(
    path.join(memDir, 'INDEX.md'),
    [
      '# JA 记忆索引',
      '',
      '## 全局',
      '',
      '- [全局用户记忆](./global/USER.md)：默认先读。',
      '',
      '## 项目',
      '',
      '| 项目 | 工作区 | 入口 | 读取条件 |',
      '| --- | --- | --- | --- |',
      '| demo | `D:\\Demo` | [MEMORY.md](./projects/demo/MEMORY.md) | demo 项目 |',
      '',
      '## 草稿',
      '',
      '（暂无）',
      ''
    ].join('\n'),
    'utf8'
  );
  fs.writeFileSync(
    path.join(memDir, 'global', 'USER.md'),
    '# 全局用户记忆\n\n- 专题：[comm.md](./topics/comm.md)。\n',
    'utf8'
  );
  fs.writeFileSync(path.join(memDir, 'global', 'topics', 'comm.md'), '# 沟通\n', 'utf8');
  fs.writeFileSync(
    path.join(memDir, 'projects', 'demo', 'MEMORY.md'),
    '# demo 项目记忆\n\n- 专题：[sub.md](./topics/sub.md)。\n',
    'utf8'
  );
  fs.writeFileSync(path.join(memDir, 'projects', 'demo', 'topics', 'sub.md'), '# sub\n', 'utf8');

  if (withGit) {
    const git = (args) =>
      execFileSync('git', args, { cwd: memDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    git(['init']);
    git(['config', 'user.name', 'Test User']);
    git(['config', 'user.email', 'test@example.com']);
    git(['add', '.']);
    git(['commit', '-m', 'chore(memory): init baseline']);
  }
  return memDir;
}

test('evaluateMemoryTrigger enforces 2D hysteresis thresholds, single-queue priority, and cold-start NaN safety', () => {
  const t0 = Date.parse('2026-12-31T00:00:00.000Z');
  const mkNotes = (count, startMs = t0) =>
    Array.from({ length: count }, (_, i) => ({
      note: `/tmp/n${i}/NOTE.md`,
      ts: new Date(startMs + i * 60_000).toISOString(),
      tsMs: startMs + i * 60_000
    }));
  const emptyWm = computeMemoryWatermarks([]);

  // 1.9h + 8 notes -> none
  assert.equal(
    evaluateMemoryTrigger({
      nowMs: t0 + MEMORY_DIGEST_T_MIN_MS - 60_000,
      pendingNotes: mkNotes(8),
      draftsCount: 0,
      earliestDraftMtimeMs: null,
      hasFormalIssues: false,
      watermarks: emptyWm
    }).mode,
    'none'
  );

  // 2h + 8 notes -> digest
  assert.equal(
    evaluateMemoryTrigger({
      nowMs: t0 + MEMORY_DIGEST_T_MIN_MS,
      pendingNotes: mkNotes(8),
      draftsCount: 0,
      earliestDraftMtimeMs: null,
      hasFormalIssues: false,
      watermarks: emptyWm
    }).mode,
    'digest'
  );

  // 11.9h + 1 note -> none; 12h + 1 note -> digest
  assert.equal(
    evaluateMemoryTrigger({
      nowMs: t0 + MEMORY_DIGEST_T_MAX_MS - 60_000,
      pendingNotes: mkNotes(1),
      draftsCount: 0,
      earliestDraftMtimeMs: null,
      hasFormalIssues: false,
      watermarks: emptyWm
    }).mode,
    'none'
  );
  assert.equal(
    evaluateMemoryTrigger({
      nowMs: t0 + MEMORY_DIGEST_T_MAX_MS,
      pendingNotes: mkNotes(1),
      draftsCount: 0,
      earliestDraftMtimeMs: null,
      hasFormalIssues: false,
      watermarks: emptyWm
    }).mode,
    'digest'
  );

  // 24h + 0 notes + 0 drafts + no issues -> none
  const oldWm = computeMemoryWatermarks([
    { ts: new Date(t0).toISOString(), kind: 'done', mode: 'tidy' }
  ]);
  assert.equal(
    evaluateMemoryTrigger({
      nowMs: t0 + MEMORY_TIDY_T_MAX_MS,
      pendingNotes: [],
      draftsCount: 0,
      earliestDraftMtimeMs: null,
      hasFormalIssues: false,
      watermarks: oldWm
    }).mode,
    'none'
  );

  // Cold-start with hasFormalIssues=true and 0 notes/drafts -> tidy (no NaN deadlock)
  const coldFormal = evaluateMemoryTrigger({
    nowMs: t0,
    pendingNotes: [],
    draftsCount: 0,
    earliestDraftMtimeMs: null,
    hasFormalIssues: true,
    watermarks: emptyWm
  });
  assert.equal(coldFormal.mode, 'tidy');
  assert.equal(coldFormal.includeDigest, false);

  // Both tidy and digest due -> single queue prefers tidy with includeDigest=true
  const bothDue = evaluateMemoryTrigger({
    nowMs: t0 + MEMORY_TIDY_T_MAX_MS,
    pendingNotes: mkNotes(3),
    draftsCount: 1,
    earliestDraftMtimeMs: t0,
    hasFormalIssues: false,
    watermarks: emptyWm
  });
  assert.equal(bothDue.mode, 'tidy');
  assert.equal(bothDue.includeDigest, true);
});

test('dedupePendingNotes deduplicates paths and parseJsonlText skips malformed rows', () => {
  const rows = parseJsonlText(
    [
      '{"ts":"2026-12-31T01:00:00.000Z","note":"D:\\\\Proj\\\\NOTE.md"}',
      'not valid json',
      '{"ts":"2026-12-31T03:00:00.000Z","note":"d:\\\\proj\\\\NOTE.md"}'
    ].join('\n')
  );
  const deduped = dedupePendingNotes(rows, 0, true);
  assert.equal(deduped.length, 1);
  assert.equal(deduped[0].ts, '2026-12-31T03:00:00.000Z');
});

test('grill-close logs to .notes.jsonl, triggers digest at 12h, and cools down on immediate next close', () => {
  const cwd = makeTempDir();
  const fakeHome = makeTempDir();
  initTestMemoryHome(fakeHome);

  const t0 = new Date('2026-12-30T10:00:00.000Z');
  const t12h = new Date('2026-12-30T22:00:00.000Z');
  const t12h5m = new Date('2026-12-30T22:05:00.000Z');

  runCli(['grill', 'note-1'], { cwd, env: {}, homedir: fakeHome, now: t0 });
  const c1 = runCli(['grill-close', 'note-1'], { cwd, env: {}, homedir: fakeHome, now: t0 });
  assert.doesNotMatch(c1.stdout, /^> 【记忆维护建议】/m);
  const note1Path = path.join(cwd, '.ja', 'notes', 'note-1', 'NOTE.md');
  fs.writeFileSync(note1Path, fs.readFileSync(note1Path, 'utf8').replace('- 状态：进行中', '- 状态：已对齐'));

  runCli(['grill', 'note-2'], { cwd, env: {}, homedir: fakeHome, now: t12h });
  const c2 = runCli(['grill-close', 'note-2'], { cwd, env: {}, homedir: fakeHome, now: t12h });
  assert.match(c2.stdout, /^> 【记忆维护建议】已有 2 篇新收尾笔记待提炼/m);
  assert.match(c2.stdout, /顺便整理/);

  // 5 minutes later, closing another note must NOT re-prompt (cooldown via .state.jsonl)
  runCli(['grill', 'note-3'], { cwd, env: {}, homedir: fakeHome, now: t12h5m });
  const c3 = runCli(['grill-close', 'note-3'], { cwd, env: {}, homedir: fakeHome, now: t12h5m });
  assert.doesNotMatch(c3.stdout, /^> 【记忆维护建议】/m);
});

test('ja memory digest short-circuits when empty, skips 进行中 notes, and filters .zstd/missing sessions', () => {
  const cwd = makeTempDir();
  const fakeHome = makeTempDir();
  initTestMemoryHome(fakeHome);
  const t0 = new Date('2026-12-31T01:00:00.000Z');

  const emptyRes = runCli(['memory', 'digest'], { cwd, env: {}, homedir: fakeHome, now: t0 });
  assert.equal(emptyRes.exitCode, 0);
  assert.match(emptyRes.stdout, /当前无未消化已收尾笔记/);

  // Create one in-progress note and one aligned note with both readable jsonl and .zstd session logs
  const readableLog = path.join(makeTempDir(), 'session.jsonl');
  fs.writeFileSync(readableLog, 'x'.repeat(16 * 1024), 'utf8');
  const zstdLog = path.join(makeTempDir(), 'session.v4.jsonl.zstd');
  fs.writeFileSync(zstdLog, Buffer.alloc(4096));

  runCli(['grill', 'wip-note'], { cwd, env: {}, homedir: fakeHome, now: t0 });
  runCli(['grill-close', 'wip-note'], { cwd, env: {}, homedir: fakeHome, now: t0 }); // still 进行中

  runCli(['grill', 'done-note', '--session', readableLog], { cwd, env: {}, homedir: fakeHome, now: t0 });
  runCli(['grill-close', 'done-note', '--session', zstdLog], { cwd, env: {}, homedir: fakeHome, now: t0 });
  const doneNotePath = path.join(cwd, '.ja', 'notes', 'done-note', 'NOTE.md');
  fs.writeFileSync(
    doneNotePath,
    fs.readFileSync(doneNotePath, 'utf8').replace('- 状态：进行中', '- 状态：已对齐'),
    'utf8'
  );

  const dRes = runCli(['memory', 'digest'], { cwd, env: {}, homedir: fakeHome, now: t0 });
  assert.equal(dRes.exitCode, 0);
  assert.match(dRes.stdout, /待提炼笔记：1 篇/);
  assert.match(dRes.stdout, /done-note/);
  assert.match(dRes.stdout, /已跳过（状态仍为“进行中”）：1 篇/);
  assert.match(dRes.stdout, /session\.jsonl` \(16 KB\)/);
  assert.doesNotMatch(dRes.stdout, /session\.v4\.jsonl\.zstd/);
  assert.match(dRes.stdout, /ja memory submit digest --cutoff 2026-12-31T01:00:00\.000Z/);
});

test('ja memory tidy performs two-layer orphan check, ignores parenthesis paths, and switches L1 budget line', () => {
  const fakeHome = makeTempDir();
  const memDir = initTestMemoryHome(fakeHome);
  const extFile = path.join(makeTempDir(), 'EXT_MEMORY.md');
  fs.writeFileSync(extFile, '# Ext\n', 'utf8');

  const demoMemPath = path.join(memDir, 'projects', 'demo', 'MEMORY.md');
  const demoText = [
    '# demo 项目记忆',
    '',
    '## 外部宿主记忆入口（按需只读）',
    '',
    '| 读取条件 | 外部记忆路径 |',
    '| --- | --- |',
    `| 测试外部记忆 | \`${extFile}\`（注：其中 \`C:\\ignore\\old.md\` 已弃用） |`,
    '',
    '- 专题：[sub.md](./topics/sub.md)。',
    ''
  ].join('\n');
  fs.writeFileSync(demoMemPath, demoText, 'utf8');

  const parsedExt = extractExternalMemoryPaths(demoText);
  assert.equal(parsedExt.length, 1);
  assert.equal(parsedExt[0].path, extFile);

  const tRes1 = runCli(['memory', 'tidy'], { cwd: fakeHome, env: {}, homedir: fakeHome });
  assert.equal(tRes1.exitCode, 0);
  assert.match(tRes1.stdout, /全部正常（0 坏链、0 重复、0 孤儿）/);
  assert.match(tRes1.stdout, /所有 L1 入口均在 50 行以内/);
  assert.match(tRes1.stdout, /\[上次整理后有更新\]/);
  assert.doesNotMatch(tRes1.stdout, /C:\\ignore\\old\.md/);

  // Add an unlinked L2 topic and push demo/MEMORY.md over 50 lines
  fs.writeFileSync(path.join(memDir, 'projects', 'demo', 'topics', 'orphan.md'), '# orphan\n', 'utf8');
  fs.appendFileSync(
    demoMemPath,
    Array.from({ length: 48 }, (_, i) => `- filler ${i}`).join('\n'),
    'utf8'
  );
  const tRes2 = runCli(['memory', 'tidy'], { cwd: fakeHome, env: {}, homedir: fakeHome });
  assert.match(tRes2.stdout, /未登记 L2 专题：.*orphan\.md/);
  assert.match(tRes2.stdout, /已超过 50 行/);
});

test('ja memory submit enforces validation, handles Chinese filenames, isolates digest whitelist, splits global commit, and preserves concurrent notes via cutoff', () => {
  const cwd = makeTempDir();
  const fakeHome = makeTempDir();
  const memDir = initTestMemoryHome(fakeHome, { withGit: true });
  const git = (args) =>
    execFileSync('git', args, { cwd: memDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

  const t1 = new Date('2026-12-31T01:00:00.000Z');
  const t2 = new Date('2026-12-31T01:02:00.000Z');
  const t3 = new Date('2026-12-31T01:03:00.000Z');

  // Close note-a at t1, then concurrently close note-b at t2 while digest is running
  runCli(['grill', 'note-a'], { cwd, env: {}, homedir: fakeHome, now: t1 });
  runCli(['grill-close', 'note-a'], { cwd, env: {}, homedir: fakeHome, now: t1 });
  const noteAPath = path.join(cwd, '.ja', 'notes', 'note-a', 'NOTE.md');
  fs.writeFileSync(noteAPath, fs.readFileSync(noteAPath, 'utf8').replace('- 状态：进行中', '- 状态：已对齐'));

  runCli(['grill', 'note-b'], { cwd, env: {}, homedir: fakeHome, now: t2 });
  runCli(['grill-close', 'note-b'], { cwd, env: {}, homedir: fakeHome, now: t2 });
  const noteBPath = path.join(cwd, '.ja', 'notes', 'note-b', 'NOTE.md');
  fs.writeFileSync(noteBPath, fs.readFileSync(noteBPath, 'utf8').replace('- 状态：进行中', '- 状态：已对齐'));

  // Simulate pre-existing uncommitted manual edit in projects/demo/MEMORY.md AND a Chinese draft file
  fs.appendFileSync(path.join(memDir, 'projects', 'demo', 'MEMORY.md'), '- 手动新增测试条\n', 'utf8');
  fs.writeFileSync(path.join(memDir, 'drafts', '中文草稿.md'), '# 中文草稿\n\n- 更新：2026-12-31\n', 'utf8');

  // Missing registration in INDEX.md must block submit digest (exit 1, no commit, no watermark advance)
  const blockedDigest = runCli(
    ['memory', 'submit', 'digest', '--cutoff', t1.toISOString(), '--summary', '新增中文草稿'],
    { cwd, env: {}, homedir: fakeHome, now: t3 }
  );
  assert.equal(blockedDigest.exitCode, 1);
  assert.match(blockedDigest.stderr, /未在 INDEX\.md 草稿区登记的草稿：drafts\/中文草稿\.md/);
  assert.equal(fs.existsSync(path.join(memDir, '.state.jsonl')), false);

  // Register draft in INDEX.md and re-run submit digest with cutoff=t1
  const idxPath = path.join(memDir, 'INDEX.md');
  fs.writeFileSync(
    idxPath,
    fs.readFileSync(idxPath, 'utf8').replace('（暂无）', '- [中文草稿](./drafts/中文草稿.md)：测试'),
    'utf8'
  );
  const okDigest = runCli(
    ['memory', 'submit', 'digest', '--cutoff', t1.toISOString(), '--summary', '新增中文草稿'],
    { cwd, env: {}, homedir: fakeHome, now: t3 }
  );
  assert.equal(okDigest.exitCode, 0, okDigest.stderr);
  assert.match(okDigest.stdout, /已收口（digest）/);
  assert.match(okDigest.stdout, /chore\(drafts\): 新增中文草稿/);
  assert.match(okDigest.stdout, /检测到非草稿区未提交改动.*projects\/demo\/MEMORY\.md/);

  // Verify projects/demo/MEMORY.md was NOT swept into the draft commit
  const remainingAfterDigest = parsePorcelainZ(
    git(['-c', 'core.quotepath=false', 'status', '--porcelain', '-z', '-uall'])
  );
  assert.deepEqual(remainingAfterDigest, ['projects/demo/MEMORY.md']);

  // Verify note-b (closed at t2 > cutoff t1) is STILL pending in ja memory digest!
  const nextDigest = runCli(['memory', 'digest'], { cwd, env: {}, homedir: fakeHome, now: t3 });
  assert.match(nextDigest.stdout, /待提炼笔记：1 篇/);
  assert.match(nextDigest.stdout, /note-b/);
  assert.doesNotMatch(nextDigest.stdout, /note-a/);

  // While note-b is still pending, ja memory tidy hard-gates and does NOT dump memory-tidy.md
  const gatedTidy = runCli(['memory', 'tidy'], { cwd, env: {}, homedir: fakeHome, now: t3 });
  assert.equal(gatedTidy.exitCode, 0);
  assert.match(gatedTidy.stdout, /仍有 1 篇未消化已收尾笔记，已暂停进入 `tidy`/);
  assert.doesNotMatch(gatedTidy.stdout, /# 草稿转正与正式记忆整理/);

  // Finish digesting note-b so tidy can proceed
  const okDigestB = runCli(
    ['memory', 'submit', 'digest', '--cutoff', t2.toISOString(), '--summary', '消化 note-b'],
    { cwd, env: {}, homedir: fakeHome, now: t3 }
  );
  assert.equal(okDigestB.exitCode, 0, okDigestB.stderr);

  // Now simulate tidy modifying BOTH global/USER.md and projects/demo/MEMORY.md + deleting draft
  fs.appendFileSync(path.join(memDir, 'global', 'USER.md'), '- 新增全局原则测试。\n', 'utf8');
  fs.unlinkSync(path.join(memDir, 'drafts', '中文草稿.md'));
  fs.writeFileSync(
    idxPath,
    fs.readFileSync(idxPath, 'utf8').replace('- [中文草稿](./drafts/中文草稿.md)：测试', '（暂无）'),
    'utf8'
  );

  // Pre-stage projects/demo/MEMORY.md to verify `--only` prevents leaking it into feat(global)!
  git(['add', '--', 'projects/demo/MEMORY.md']);

  // Missing --global-reason must block submit tidy
  const blockedTidy = runCli(['memory', 'submit', 'tidy', '--summary', '整理记忆'], {
    cwd,
    env: {},
    homedir: fakeHome,
    now: t3
  });
  assert.equal(blockedTidy.exitCode, 1);
  assert.match(blockedTidy.stderr, /必须提供 --global-reason/);

  // Providing --global-reason creates TWO separate commits (feat(global) + chore(memory)) and cleans git tree
  const tidyPreWarning = runCli(['memory', 'tidy'], { cwd, env: {}, homedir: fakeHome, now: t3 });
  assert.match(tidyPreWarning.stdout, /检测到既有未提交 `global\/` 改动（global\/USER\.md）/);

  const okTidy = runCli(
    [
      'memory',
      'submit',
      'tidy',
      '--summary',
      '转正草稿并补全局原则',
      '--global-reason',
      '跨两项目证实（2026-12-31）'
    ],
    { cwd, env: {}, homedir: fakeHome, now: t3 }
  );
  assert.equal(okTidy.exitCode, 0, okTidy.stderr);
  assert.match(okTidy.stdout, /feat\(global\): 转正草稿并补全局原则/);
  assert.match(okTidy.stdout, /chore\(memory\): 转正草稿并补全局原则/);
  assert.equal(git(['status', '--porcelain']).trim(), '');

  const logSubjects = git(['log', '-n', '3', '--format=%s']).trim().split(/\r?\n/);
  assert.equal(logSubjects[0], 'chore(memory): 转正草稿并补全局原则');
  assert.equal(logSubjects[1], 'feat(global): 转正草稿并补全局原则');
  const globalCommitFiles = git(['show', '--name-only', '--format=', 'HEAD~1']).trim().split(/\r?\n/);
  assert.deepEqual(globalCommitFiles, ['global/USER.md']);
  const globalCommitBody = git(['log', '-n', '1', '--format=%B', 'HEAD~1']);
  assert.match(globalCommitBody, /跨两项目证实（2026-12-31）/);

  // Idempotent no-op submit tidy skips commit and succeeds
  const noopTidy = runCli(['memory', 'submit', 'tidy', '--summary', '空跑校验'], {
    cwd,
    env: {},
    homedir: fakeHome,
    now: t3
  });
  assert.equal(noopTidy.exitCode, 0);
  assert.match(noopTidy.stdout, /提交：无改动/);
});


test('per-note digested tracking preserves out-of-order 进行中 notes without stalling newer notes', () => {
  const cwd = makeTempDir();
  const fakeHome = makeTempDir();
  initTestMemoryHome(fakeHome, { withGit: true });

  const t0 = new Date('2026-12-31T09:00:00.000Z');
  const t1 = new Date('2026-12-31T10:00:00.000Z');
  const t2 = new Date('2026-12-31T10:02:00.000Z');
  const t3 = new Date('2026-12-31T10:05:00.000Z');

  // Note C (09:00): stays 进行中 forever (abandoned)
  runCli(['grill', 'note-c'], { cwd, env: {}, homedir: fakeHome, now: t0 });
  runCli(['grill-close', 'note-c'], { cwd, env: {}, homedir: fakeHome, now: t0 });

  // Note B (10:00): temporarily still 进行中 during first digest
  runCli(['grill', 'note-b'], { cwd, env: {}, homedir: fakeHome, now: t1 });
  runCli(['grill-close', 'note-b'], { cwd, env: {}, homedir: fakeHome, now: t1 });

  // Note A (10:02): already 已对齐
  runCli(['grill', 'note-a'], { cwd, env: {}, homedir: fakeHome, now: t2 });
  runCli(['grill-close', 'note-a'], { cwd, env: {}, homedir: fakeHome, now: t2 });
  const noteAPath = path.join(cwd, '.ja', 'notes', 'note-a', 'NOTE.md');
  fs.writeFileSync(noteAPath, fs.readFileSync(noteAPath, 'utf8').replace('- 状态：进行中', '- 状态：已对齐'));

  // Digest #1: picks up only note-a, skips note-b & note-c
  const d1 = runCli(['memory', 'digest'], { cwd, env: {}, homedir: fakeHome, now: t2 });
  assert.match(d1.stdout, /待提炼笔记：1 篇/);
  assert.match(d1.stdout, /note-a/);

  const s1 = runCli(
    ['memory', 'submit', 'digest', '--cutoff', t2.toISOString(), '--summary', '消化 note-a'],
    { cwd, env: {}, homedir: fakeHome, now: t2 }
  );
  assert.equal(s1.exitCode, 0, s1.stderr);

  // Now note-b flips to 已对齐 WITHOUT re-running grill-close -> must NOT be lost!
  const noteBPath = path.join(cwd, '.ja', 'notes', 'note-b', 'NOTE.md');
  fs.writeFileSync(noteBPath, fs.readFileSync(noteBPath, 'utf8').replace('- 状态：进行中', '- 状态：已对齐'));

  const d2 = runCli(['memory', 'digest'], { cwd, env: {}, homedir: fakeHome, now: t3 });
  assert.match(d2.stdout, /待提炼笔记：1 篇/);
  assert.match(d2.stdout, /note-b/);
  assert.doesNotMatch(d2.stdout, /note-a/);
});

test('ja memory submit digest isolates pre-staged formal files via --only', () => {
  const cwd = makeTempDir();
  const fakeHome = makeTempDir();
  const memDir = initTestMemoryHome(fakeHome, { withGit: true });
  const git = (args) =>
    execFileSync('git', args, { cwd: memDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

  // Pre-stage a formal project memory edit
  fs.appendFileSync(path.join(memDir, 'projects', 'demo', 'MEMORY.md'), '- pre-staged\n', 'utf8');
  git(['add', '--', 'projects/demo/MEMORY.md']);

  // Create a new untracked draft + register in INDEX.md
  fs.writeFileSync(path.join(memDir, 'drafts', 'new-draft.md'), '# new\n\n- 更新：2026-12-31\n', 'utf8');
  const idxPath = path.join(memDir, 'INDEX.md');
  fs.writeFileSync(
    idxPath,
    fs.readFileSync(idxPath, 'utf8').replace('（暂无）', '- [new-draft](./drafts/new-draft.md)：test'),
    'utf8'
  );

  const res = runCli(['memory', 'submit', 'digest', '--summary', '新增草稿'], {
    cwd,
    env: {},
    homedir: fakeHome
  });
  assert.equal(res.exitCode, 0, res.stderr);

  const committedFiles = git(['show', '--name-only', '--format=', 'HEAD']).trim().split(/\r?\n/).sort();
  assert.deepEqual(committedFiles, ['INDEX.md', 'drafts/new-draft.md']);

  // Pre-staged formal file remains untouched in git status
  const statusAfter = git(['status', '--porcelain']).trim();
  assert.match(statusAfter, /projects\/demo\/MEMORY\.md/);
});

test('ja grill* supports --session flag, rejects unknown flags, deduplicates INDEX case-insensitively on Windows, and reanchor appends full grill.md', () => {
  const cwd = makeTempDir();
  const fakeHome = makeTempDir();
  const fakeLog = path.join(makeTempDir(), 'manual.jsonl');
  fs.writeFileSync(fakeLog, 'x'.repeat(2048), 'utf8');

  // Unknown flag rejected
  const bad = runCli(['grill', 'Auth-Flow', '--unknown', '1'], { cwd, env: {}, homedir: fakeHome });
  assert.equal(bad.exitCode, 1);
  assert.match(bad.stderr, /未知参数/);

  // --session flag works cleanly and is inherited by grill-question
  const g1 = runCli(['grill', 'Auth-Flow', '--session', fakeLog], { cwd, env: {}, homedir: fakeHome });
  assert.equal(g1.exitCode, 0);

  if (process.platform === 'win32') {
    runCli(['grill', 'auth-flow'], { cwd, env: {}, homedir: fakeHome });
    const idx = fs.readFileSync(path.join(cwd, '.ja', 'notes', 'INDEX.md'), 'utf8');
    const matches = idx.match(/NOTE\.md/gi) || [];
    assert.equal(matches.length, 1);
  }

  // Trigger 3-round fallback reanchor -> verifies progress never displays 4/3 and full # Grill is appended
  const t0 = new Date('2026-12-31T10:00:00.000Z');
  runCli(['grill', 'reanchor-check'], { cwd, env: {}, homedir: fakeHome, now: t0 });
  runCli(['grill-question', 'reanchor-check'], { cwd, env: {}, homedir: fakeHome, now: t0 });
  runCli(['grill-question', 'reanchor-check'], { cwd, env: {}, homedir: fakeHome, now: t0 });
  runCli(['grill-question', 'reanchor-check'], { cwd, env: {}, homedir: fakeHome, now: t0 });
  const q4 = runCli(['grill-question', 'reanchor-check'], { cwd, env: {}, homedir: fakeHome, now: t0 });
  assert.match(q4.stdout, /# 中程召回与校准/);
  assert.match(q4.stdout, /# Grill/);
  assert.match(q4.stdout, /第 3\/3 轮/);
  assert.doesNotMatch(q4.stdout, /第 4\/3 轮/);
});

test('Antigravity transcript extracts real input_tokens + cache_read_tokens and zero-delta falls back to round progress', () => {
  const cwd = makeTempDir();
  const fakeHome = makeTempDir();
  const agyLog = path.join(makeTempDir(), 'transcript.jsonl');
  fs.writeFileSync(
    agyLog,
    `${JSON.stringify({
      step_index: 10,
      type: 'PLANNER_RESPONSE',
      input_tokens: 7035,
      cache_read_tokens: 415605,
      output_tokens: 1015
    })}\n`,
    'utf8'
  );
  assert.equal(extractContextTokens(agyLog), 422640);

  // When tokenDelta === 0, progressText must NOT show +0k / 50k tokens
  runCli(['grill', 'agy-tok', '--session', agyLog], { cwd, env: {}, homedir: fakeHome });
  const q1 = runCli(['grill-question', 'agy-tok'], { cwd, env: {}, homedir: fakeHome });
  assert.doesNotMatch(q1.stdout, /\+0k \/ 50k tokens/);
  assert.match(q1.stdout, /第 1\/3 轮/);
});

test('auditMemoryDirectory expands ~ in external memory paths and catches broken L1 topic links', () => {
  const fakeHome = makeTempDir();
  const memDir = initTestMemoryHome(fakeHome, { withGit: true });
  const extDir = path.join(fakeHome, '.orca', 'bots', 'demo-bot');
  fs.mkdirSync(extDir, { recursive: true });
  fs.writeFileSync(path.join(extDir, 'MEMORY.md'), '# bot\n', 'utf8');

  const demoMemPath = path.join(memDir, 'projects', 'demo', 'MEMORY.md');
  fs.writeFileSync(
    demoMemPath,
    [
      '# demo 项目记忆',
      '',
      '## 外部宿主记忆入口',
      '',
      '| 读取条件 | 外部记忆路径 |',
      '| --- | --- |',
      '| 测试 | `~/.orca/bots/demo-bot/MEMORY.md` |',
      '',
      '- 专题：[sub.md](./topics/sub.md)、[missing.md](./topics/missing.md)。',
      ''
    ].join('\n'),
    'utf8'
  );

  const tidyOut = runCli(['memory', 'tidy'], { cwd: fakeHome, env: {}, homedir: fakeHome });
  assert.equal(tidyOut.exitCode, 0);
  assert.match(tidyOut.stdout, /demo-bot.*修改：/);
  assert.doesNotMatch(tidyOut.stdout, /【路径不存在】/);
  assert.match(tidyOut.stdout, /L1 专题坏链：`projects\/demo\/MEMORY\.md → topics\/missing\.md`/);

  const submitRes = runCli(['memory', 'submit', 'tidy', '--summary', 'test broken topic'], {
    cwd: fakeHome,
    env: {},
    homedir: fakeHome
  });
  assert.equal(submitRes.exitCode, 1);
  assert.match(submitRes.stderr, /L1 专题坏链：projects\/demo\/MEMORY\.md → topics\/missing\.md/);
});

test('ja grill* rejects extra positional args and empty --session, and ja memory digest/tidy reject extra args', () => {
  const cwd = makeTempDir();
  const fakeHome = makeTempDir();
  initTestMemoryHome(fakeHome);

  const extraGrill = runCli(['grill', 'auth-flow', '/jr'], { cwd, env: {}, homedir: fakeHome });
  assert.equal(extraGrill.exitCode, 1);
  assert.match(extraGrill.stderr, /收到多余位置参数 "\/jr"/);
  assert.match(extraGrill.stderr, /--session/);

  const emptySession = runCli(['grill', 'auth-flow', '--session='], { cwd, env: {}, homedir: fakeHome });
  assert.equal(emptySession.exitCode, 1);
  assert.match(emptySession.stderr, /取值不能为空/);

  assert.equal(runCli(['grill', 'auth-flow'], { cwd, env: {}, homedir: fakeHome }).exitCode, 0);
  const extraQ = runCli(['grill-question', 'auth-flow', 'extra'], { cwd, env: {}, homedir: fakeHome });
  assert.equal(extraQ.exitCode, 1);
  assert.match(extraQ.stderr, /收到多余位置参数 "extra"/);

  const extraDigest = runCli(['memory', 'digest', 'extra'], { cwd, env: {}, homedir: fakeHome });
  assert.equal(extraDigest.exitCode, 1);
  assert.match(extraDigest.stderr, /`ja memory digest` 不接受额外参数/);

  const extraTidy = runCli(['memory', 'tidy', '--bad'], { cwd, env: {}, homedir: fakeHome });
  assert.equal(extraTidy.exitCode, 1);
  assert.match(extraTidy.stderr, /`ja memory tidy` 不接受额外参数/);
});

test('ja memory tidy embeds capped read-only diff for tracked and untracked uncommitted global/ edits', () => {
  const fakeHome = makeTempDir();
  const memDir = initTestMemoryHome(fakeHome, { withGit: true });

  fs.appendFileSync(path.join(memDir, 'global', 'USER.md'), '- 新增未提交全局测试规则。\n', 'utf8');
  fs.writeFileSync(path.join(memDir, 'global', 'topics', 'brand-new.md'), '# brand new\n', 'utf8');

  const tidyRes = runCli(['memory', 'tidy'], { cwd: fakeHome, env: {}, homedir: fakeHome });
  assert.equal(tidyRes.exitCode, 0);
  assert.match(tidyRes.stdout, /检测到既有未提交 `global\/` 改动（global\/USER\.md、global\/topics\/brand-new\.md）/);
  assert.match(tidyRes.stdout, /~~~~diff/);
  assert.match(tidyRes.stdout, /\+- 新增未提交全局测试规则。/);
  assert.match(tidyRes.stdout, /\[新增文件\] global\/topics\/brand-new\.md/);
});

test('ja memory tidy handles tilde fence collision, empty net-zero diff fallback, and unborn HEAD AM state', () => {
  const git = (dir, args) =>
    execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

  // 1. Dynamic fence length avoids premature closure when global/ context contains `~~~~`
  const homeFence = makeTempDir();
  const memFence = initTestMemoryHome(homeFence, { withGit: true });
  const userPath = path.join(memFence, 'global', 'USER.md');
  fs.appendFileSync(userPath, '~~~~\nexample\n~~~~\n', 'utf8');
  git(memFence, ['add', 'global/USER.md']);
  git(memFence, ['commit', '-m', 'chore: add tilde block']);
  fs.appendFileSync(userPath, '- 紧邻四波浪线的新改动。\n', 'utf8');

  const fenceRes = runCli(['memory', 'tidy'], { cwd: homeFence, env: {}, homedir: homeFence });
  assert.equal(fenceRes.exitCode, 0);
  assert.match(fenceRes.stdout, /~~~~~diff/);
  assert.match(fenceRes.stdout, /\+- 紧邻四波浪线的新改动。/);

  // 2. Empty net-zero diff (staged change reverted in working tree -> MM with empty `git diff HEAD`) falls back warning text
  const homeEmpty = makeTempDir();
  const memEmpty = initTestMemoryHome(homeEmpty, { withGit: true });
  const emptyUser = path.join(memEmpty, 'global', 'USER.md');
  const origContent = fs.readFileSync(emptyUser, 'utf8');
  fs.writeFileSync(emptyUser, `${origContent}- temp\n`, 'utf8');
  git(memEmpty, ['add', 'global/USER.md']);
  fs.writeFileSync(emptyUser, origContent, 'utf8');

  const emptyRes = runCli(['memory', 'tidy'], { cwd: homeEmpty, env: {}, homedir: homeEmpty });
  assert.equal(emptyRes.exitCode, 0);
  assert.match(emptyRes.stdout, /须先读取对应文件并附 `--global-reason`/);
  assert.doesNotMatch(emptyRes.stdout, /核对下方只读 diff/);

  // 3. Unborn HEAD (no commits yet) with AM state shows BOTH staged and unstaged edits
  const homeUnborn = makeTempDir();
  const memUnborn = initTestMemoryHome(homeUnborn, { withGit: false });
  git(memUnborn, ['init']);
  const unbornUser = path.join(memUnborn, 'global', 'USER.md');
  fs.appendFileSync(unbornUser, '- 已暂存条目。\n', 'utf8');
  git(memUnborn, ['add', 'global/USER.md']);
  fs.appendFileSync(unbornUser, '- 未暂存补充条目。\n', 'utf8');

  const unbornRes = runCli(['memory', 'tidy'], { cwd: homeUnborn, env: {}, homedir: homeUnborn });
  assert.equal(unbornRes.exitCode, 0);
  assert.match(unbornRes.stdout, /\+- 已暂存条目。/);
  assert.match(unbornRes.stdout, /\+- 未暂存补充条目。/);
});

test('evaluateMemoryTrigger decouples 2h prompted snooze from done cadence, blocks tidySnoozed fallthrough, and guards clock skew', () => {
  const t0 = Date.parse('2026-12-31T00:00:00.000Z');
  const mkNotes = (count, startMs = t0) =>
    Array.from({ length: count }, (_, i) => ({
      note: `/tmp/s${i}/NOTE.md`,
      ts: new Date(startMs + i * 60_000).toISOString(),
      tsMs: startMs + i * 60_000
    }));

  // 1. prompted(tidy) snoozes for 2h (not 24h) and prevents fallthrough to digest while snoozed
  const t24h = t0 + MEMORY_TIDY_T_MAX_MS;
  const tidyPromptedWm = computeMemoryWatermarks([
    { ts: new Date(t0).toISOString(), kind: 'done', mode: 'tidy' },
    { ts: new Date(t24h).toISOString(), kind: 'prompted', mode: 'tidy' }
  ]);
  assert.equal(
    evaluateMemoryTrigger({
      nowMs: t24h + MEMORY_PROMPT_SNOOZE_MS - 60_000,
      pendingNotes: mkNotes(1),
      draftsCount: 0,
      earliestDraftMtimeMs: null,
      hasFormalIssues: false,
      watermarks: tidyPromptedWm
    }).mode,
    'none'
  );
  assert.equal(
    evaluateMemoryTrigger({
      nowMs: t24h + MEMORY_PROMPT_SNOOZE_MS,
      pendingNotes: mkNotes(1),
      draftsCount: 0,
      earliestDraftMtimeMs: null,
      hasFormalIssues: false,
      watermarks: tidyPromptedWm
    }).mode,
    'tidy'
  );

  // 2. prompted(digest) with n=1 snoozes for 2h (not 12h), while done(digest) keeps 12h cadence
  const t12h = t0 + MEMORY_DIGEST_T_MAX_MS;
  const digestPromptedWm = computeMemoryWatermarks([
    { ts: new Date(t12h).toISOString(), kind: 'prompted', mode: 'digest' }
  ]);
  assert.equal(
    evaluateMemoryTrigger({
      nowMs: t12h + MEMORY_PROMPT_SNOOZE_MS - 60_000,
      pendingNotes: mkNotes(1),
      draftsCount: 0,
      earliestDraftMtimeMs: null,
      hasFormalIssues: false,
      watermarks: digestPromptedWm
    }).mode,
    'none'
  );
  assert.equal(
    evaluateMemoryTrigger({
      nowMs: t12h + MEMORY_PROMPT_SNOOZE_MS,
      pendingNotes: mkNotes(1),
      draftsCount: 0,
      earliestDraftMtimeMs: null,
      hasFormalIssues: false,
      watermarks: digestPromptedWm
    }).mode,
    'digest'
  );

  const digestDoneWm = computeMemoryWatermarks([
    { ts: new Date(t12h).toISOString(), kind: 'done', mode: 'digest', cutoff: new Date(t0).toISOString() }
  ]);
  assert.equal(
    evaluateMemoryTrigger({
      nowMs: t12h + MEMORY_PROMPT_SNOOZE_MS,
      pendingNotes: mkNotes(1, t12h + 1000),
      draftsCount: 0,
      earliestDraftMtimeMs: null,
      hasFormalIssues: false,
      watermarks: digestDoneWm
    }).mode,
    'none'
  );

  // 3. Clock skew (nowMs < lastTidyPromptedMs) must not falsely snooze past-due tidy
  const futurePromptWm = computeMemoryWatermarks([
    { ts: new Date(t0).toISOString(), kind: 'done', mode: 'tidy' },
    { ts: new Date(t24h + 3_600_000).toISOString(), kind: 'prompted', mode: 'tidy' }
  ]);
  assert.equal(
    evaluateMemoryTrigger({
      nowMs: t24h + 60_000,
      pendingNotes: mkNotes(1),
      draftsCount: 0,
      earliestDraftMtimeMs: null,
      hasFormalIssues: false,
      watermarks: futurePromptWm
    }).mode,
    'tidy'
  );
});

test('grill-close ignores bounced prompted row after returning to grill-question, but keeps snooze after fresh grill reopen', () => {
  const cwd = makeTempDir();
  const fakeHome = makeTempDir();
  initTestMemoryHome(fakeHome);

  const t0 = new Date('2026-12-30T10:00:00.000Z');
  const t12h = new Date('2026-12-30T22:00:00.000Z');
  const t12h2m = new Date('2026-12-30T22:02:00.000Z');
  const t12h5m = new Date('2026-12-30T22:05:00.000Z');
  const t12h10m = new Date('2026-12-30T22:10:00.000Z');

  // Seed one closed note at t0 so t12h crosses 12h digest threshold
  runCli(['grill', 'seed'], { cwd, env: {}, homedir: fakeHome, now: t0 });
  runCli(['grill-close', 'seed'], { cwd, env: {}, homedir: fakeHome, now: t0 });
  const seedNote = path.join(cwd, '.ja', 'notes', 'seed', 'NOTE.md');
  fs.writeFileSync(seedNote, fs.readFileSync(seedNote, 'utf8').replace('- 状态：进行中', '- 状态：已对齐'));

  // Topic bounces from grill-close(t12h) back to grill-question(t12h2m), then closes at t12h5m
  runCli(['grill', 'bounce'], { cwd, env: {}, homedir: fakeHome, now: t12h });
  const c1 = runCli(['grill-close', 'bounce'], { cwd, env: {}, homedir: fakeHome, now: t12h });
  assert.match(c1.stdout, /^> 【记忆维护建议】/m);

  runCli(['grill-question', 'bounce'], { cwd, env: {}, homedir: fakeHome, now: t12h2m });
  const c2 = runCli(['grill-close', 'bounce'], { cwd, env: {}, homedir: fakeHome, now: t12h5m });
  assert.match(c2.stdout, /^> 【记忆维护建议】/m);

  // Reopening via fresh `ja grill` after completed close(t12h5m) must NOT treat t12h5m as bounced
  runCli(['grill', 'bounce'], { cwd, env: {}, homedir: fakeHome, now: t12h10m });
  runCli(['grill-question', 'bounce'], { cwd, env: {}, homedir: fakeHome, now: t12h10m });
  const c3 = runCli(['grill-close', 'bounce'], { cwd, env: {}, homedir: fakeHome, now: t12h10m });
  assert.doesNotMatch(c3.stdout, /^> 【记忆维护建议】/m);
});

test('grill-close emits no-local-log hint only when session log is absent or unreadable', () => {
  const cwd = makeTempDir();
  const fakeHome = makeTempDir();
  initTestMemoryHome(fakeHome);

  // 1. No env / no session -> grill stays quiet, grill-close emits 1-line hint anchored to 不做与已排除
  const g1 = runCli(['grill', 'no-log'], { cwd, env: {}, homedir: fakeHome });
  assert.doesNotMatch(g1.stdout, /无本地会话日志/);
  const c1 = runCli(['grill-close', 'no-log'], { cwd, env: {}, homedir: fakeHome });
  assert.match(c1.stdout, /^> 无本地会话日志：.*「不做与已排除」/m);

  // 2. Unreadable ID-only session (path: null) -> grill-close still emits hint
  runCli(['grill', 'id-only', '--session', 'nonexistent-session-id'], { cwd, env: {}, homedir: fakeHome });
  const c2 = runCli(['grill-close', 'id-only'], { cwd, env: {}, homedir: fakeHome });
  assert.match(c2.stdout, /^> 无本地会话日志：/m);

  // 3. Readable local session file -> grill-close emits zero no-local-log noise
  const realLog = path.join(makeTempDir(), 'session.jsonl');
  fs.writeFileSync(realLog, '{"type":"init"}\n', 'utf8');
  runCli(['grill', 'has-log', '--session', realLog], { cwd, env: {}, homedir: fakeHome });
  const c3 = runCli(['grill-close', 'has-log'], { cwd, env: {}, homedir: fakeHome });
  assert.doesNotMatch(c3.stdout, /无本地会话日志/);
});

test('ja r passes through to jr CLI (bare skill pointer, list, and error propagation)', () => {
  const cwd = makeTempDir();
  const expectedJrSkill = path.resolve(__dirname, '..', '..', '..', 'skills', 'jr', 'SKILL.md');

  const bare = runCli(['r'], { cwd, env: {} });
  assert.equal(bare.exitCode, 0);
  assert.equal(bare.stdout.trim(), `请阅读 ${expectedJrSkill}`);

  const list = runCli(['r', 'list'], { cwd, env: {} });
  assert.equal(list.exitCode, 0);
  assert.match(list.stdout, /jr pr/);

  const bad = runCli(['r', 'unknown-subcmd'], { cwd, env: {} });
  assert.equal(bad.exitCode, 1);
  assert.match(bad.stderr, /未知/);
});

test('NOTE.md dual thresholds: 150 short lines pass, >10KB short-line triggers & formats 10241B as 10.1KB', () => {
  assert.equal(NOTE_DEMOTE_LINE_THRESHOLD, 200);
  assert.equal(NOTE_DEMOTE_BYTE_THRESHOLD, 10 * 1024);

  const cwd = makeTempDir();
  const fakeHome = makeTempDir();
  runCli(['grill', 'dual-limit'], { cwd, env: {}, homedir: fakeHome });
  const notePath = path.join(cwd, '.ja', 'notes', 'dual-limit', 'NOTE.md');

  // 150 short lines (< 200 lines and < 10 KB) -> no alert
  fs.writeFileSync(notePath, Array.from({ length: 150 }, (_, i) => `line ${i + 1}`).join('\n'), 'utf8');
  const q1 = runCli(['grill-question', 'dual-limit'], { cwd, env: {}, homedir: fakeHome });
  assert.doesNotMatch(q1.stdout, /笔记超长提醒/);
  assert.match(q1.stdout.split('\n')[0], /150\/200行 · \d+\.\d\/10KB/);

  // 10241 bytes in 2 lines -> triggers byte threshold, forces full grill-question.md, displays 10.1KB (not 10.0KB)
  fs.writeFileSync(notePath, `${'a'.repeat(10240)}\n`, 'utf8');
  const q2 = runCli(['grill-question', 'dual-limit'], { cwd, env: {}, homedir: fakeHome });
  assert.match(q2.stdout.split('\n')[0], /【笔记超长：2行\/10\.1KB】/);
  assert.match(q2.stdout, /笔记超长提醒/);
  assert.match(q2.stdout, /# 发问前卡点/);

  const c = runCli(['grill-close', 'dual-limit'], { cwd, env: {}, homedir: fakeHome });
  assert.match(c.stdout.split('\n')[0], /【笔记超长：2行\/10\.1KB】/);
  assert.match(c.stdout.split('\n')[0], /2\/200行 · 10\.1\/10KB/);
  assert.match(c.stdout, /笔记超长提醒/);
});

test('findOrphanSubnotes handles complex Markdown links, malformed %, code blocks, subdirs, and Windows casing', () => {
  const dir = makeTempDir();
  for (const name of [
    'NOTE.md',
    'sessions.jsonl',
    'scratch.txt',
    'linked.md',
    'anchored.md',
    'my file.md',
    'titled.md',
    'foo(1).md',
    'ref.md',
    '中文.md',
    'ratio-100%.md',
    'code-only.md',
    'same.md',
    'orphan.md'
  ]) {
    fs.writeFileSync(path.join(dir, name), '# stub\n', 'utf8');
  }
  fs.mkdirSync(path.join(dir, 'sub'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'sub', 'same.md'), '# nested\n', 'utf8');

  const noteText = [
    '- [linked](./linked.md)',
    '- [anchored](anchored.md#sec-1)',
    '- [space](<./my file.md>)',
    '- [titled](./titled.md "title")',
    '- [parens](./foo(1).md)',
    '- [ref][r1]',
    '- [zh](./%E4%B8%AD%E6%96%87.md)',
    '- [pct](./ratio-100%.md)',
    '- [bad-pct](./bad%ZZ.md)',
    '- [nested](./sub/same.md)',
    '- inline fake `[fake](./code-only.md)`',
    '```markdown',
    '[fenced-fake](./code-only.md)',
    '```',
    '',
    '[r1]: ./ref.md "ref title"'
  ].join('\n');

  const orphans = findOrphanSubnotes(dir, noteText, false);
  assert.deepEqual(orphans, ['code-only.md', 'orphan.md', 'same.md']);

  // Windows case-insensitivity: LINKED.MD in NOTE.md matches linked.md on disk
  const winOrphans = findOrphanSubnotes(dir, '[up](./LINKED.MD)\n', true);
  assert.equal(winOrphans.includes('linked.md'), false);
  assert.equal(winOrphans.includes('NOTE.md'), false);
  assert.equal(winOrphans.includes('orphan.md'), true);
});

test('grill-question and grill-close surface orphan subnotes alert and force full prompt', () => {
  const cwd = makeTempDir();
  const fakeHome = makeTempDir();
  runCli(['grill', 'orphan-topic'], { cwd, env: {}, homedir: fakeHome });
  const topicDir = path.join(cwd, '.ja', 'notes', 'orphan-topic');
  fs.writeFileSync(path.join(topicDir, 'kept.md'), '# kept\n', 'utf8');
  fs.writeFileSync(path.join(topicDir, 'stray.md'), '# stray\n', 'utf8');
  fs.writeFileSync(path.join(topicDir, 'NOTE.md'), '# orphan-topic\n\n- [kept](./kept.md)\n', 'utf8');

  // Round 1 (anchor), then round 2 normally uses brief prompt unless orphan alert forces full prompt
  runCli(['grill-question', 'orphan-topic'], { cwd, env: {}, homedir: fakeHome });
  const q2 = runCli(['grill-question', 'orphan-topic'], { cwd, env: {}, homedir: fakeHome });
  assert.match(q2.stdout.split('\n')[0], /【孤儿子笔记：1个】/);
  assert.match(q2.stdout, /孤儿子笔记提醒：.*stray\.md/);
  assert.doesNotMatch(q2.stdout, /孤儿子笔记提醒：.*kept\.md/);
  assert.match(q2.stdout, /# 发问前卡点/);

  const c = runCli(['grill-close', 'orphan-topic'], { cwd, env: {}, homedir: fakeHome });
  assert.match(c.stdout.split('\n')[0], /【孤儿子笔记：1个】/);
  assert.match(c.stdout, /孤儿子笔记提醒：.*stray\.md/);
});
