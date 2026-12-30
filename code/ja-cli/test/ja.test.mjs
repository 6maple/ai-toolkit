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
  CONTEXT_TOKEN_REANCHOR_DELTA,
  RAW_LOG_REANCHOR_BYTES,
  ZSTD_LOG_REANCHOR_BYTES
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

test('Manual 2nd arg session path (DSH .zstd) is inherited by grill-question and uses 25 KB threshold', () => {
  const cwd = makeTempDir();
  const fakeDsh = path.join(makeTempDir(), 'session.v4.jsonl.zstd');
  fs.writeFileSync(fakeDsh, Buffer.alloc(5 * 1024));

  runCli(['grill', 'dsh-topic', fakeDsh], { cwd, env: {} });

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

test('NOTE.md > 100 lines triggers ./<子题>.md demote reminder in both grill-question and grill-close', () => {
  const cwd = makeTempDir();
  runCli(['grill', 'big-note'], { cwd, env: {} });
  const notePath = path.join(cwd, '.ja', 'notes', 'big-note', 'NOTE.md');
  fs.writeFileSync(notePath, Array.from({ length: 105 }, (_, i) => `line ${i + 1}`).join('\n'), 'utf8');

  const q = runCli(['grill-question', 'big-note'], { cwd, env: {} });
  assert.match(q.stdout, /笔记超长提醒/);
  assert.match(q.stdout, /\.\/<子题>\.md/);

  const c = runCli(['grill-close', 'big-note'], { cwd, env: {} });
  assert.match(c.stdout, /笔记超长提醒/);
  assert.match(c.stdout, /\.\/<子题>\.md/);
  assert.match(c.stdout, /# 收尾前卡点/);
});

test('Non-existent or missing dirName in grill-question/grill-close degrades gracefully without creating dir', () => {
  const cwd = makeTempDir();
  runCli(['grill', 'existing-one'], { cwd, env: {} });

  const missingQ = runCli(['grill-question', 'typo-dir'], { cwd, env: {} });
  assert.equal(missingQ.exitCode, 0);
  assert.match(missingQ.stdout, /未找到事项目录/);
  assert.match(missingQ.stdout, /existing-one/);
  assert.match(missingQ.stdout, /# 发问前卡点/);
  assert.equal(fs.existsSync(path.join(cwd, '.ja', 'notes', 'typo-dir')), false);

  const bareClose = runCli(['grill-close'], { cwd, env: {} });
  assert.equal(bareClose.exitCode, 0);
  assert.match(bareClose.stdout, /已降级返回基础收尾卡点/);
  assert.match(bareClose.stdout, /# 收尾前卡点/);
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
  assert.match(c.stdout, /按需沉淀长期记忆/);

  const bareClose = runCli(['grill-close'], { cwd, env: {}, homedir: fakeHome });
  assert.equal(bareClose.stdout.includes(expectedMaint), true);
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

test('Line 1 surfaces NOTE.md > 100 lines alert in both grill-question and grill-close', () => {
  const cwd = makeTempDir();
  runCli(['grill', 'long-note'], { cwd, env: {} });
  const notePath = path.join(cwd, '.ja', 'notes', 'long-note', 'NOTE.md');
  fs.writeFileSync(notePath, Array.from({ length: 105 }, (_, i) => `line ${i + 1}`).join('\n'), 'utf8');

  const q = runCli(['grill-question', 'long-note'], { cwd, env: {} });
  assert.match(q.stdout.split('\n')[0], /【笔记超长：105行】/);

  const c = runCli(['grill-close', 'long-note'], { cwd, env: {} });
  assert.match(c.stdout.split('\n')[0], /【笔记超长：105行】/);
});

test('Static/non-growing manual session file falls back to 3 rounds or 30 minutes instead of stalling reanchor', () => {
  const cwd = makeTempDir();
  const staticLog = path.join(makeTempDir(), 'old-codex-rollout.jsonl');
  fs.writeFileSync(staticLog, 'x'.repeat(50 * 1024), 'utf8');
  const t0 = new Date('2026-12-28T12:00:00.000Z');

  runCli(['grill', 'static-topic', staticLog], { cwd, env: {}, now: t0 });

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

  runCli(['grill', 'shrink-topic', logPath], { cwd, env: {}, now: t0 });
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

  runCli(['grill', 'reopen-topic', oldLog], { cwd, env: {}, now: t0 });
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
