import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { runJrCli, parsePrTarget, buildPrReviewId } from '../bin/jr.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const BIN_PATH = path.resolve(__dirname, '..', 'bin', 'jr.mjs');
const EXPECTED_SKILL_MD = path.resolve(__dirname, '..', '..', '..', 'skills', 'jr', 'SKILL.md');

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'jr-cli-test-'));
}

function makeFakePrJson(overrides = {}) {
  const num = overrides.number ?? 159;
  return JSON.stringify({
    number: num,
    title: 'feat: token contract alignment',
    state: 'OPEN',
    isDraft: false,
    url: `https://github.com/ZenAI-International-Corp/sota-sales-service/pull/${num}`,
    baseRefName: 'main',
    baseRefOid: '1111111111111111111111111111111111111111',
    headRefName: 'feat/token-contract',
    headRefOid: 'aaaaaaa111111111111111111111111111111111',
    updatedAt: '2026-12-31T04:00:00Z',
    ...overrides
  });
}

function writeClaudeSessionTokens(filePath, inputTokens) {
  const line = JSON.stringify({
    type: 'assistant',
    message: {
      model: 'claude-sonnet-4-5',
      usage: {
        input_tokens: inputTokens,
        cache_creation_input_tokens: 0,
        cache_read_input_tokens: 0
      }
    }
  });
  fs.writeFileSync(filePath, `${line}\n`, 'utf8');
}

test('bare jr prints skills/jr/SKILL.md path', () => {
  const res = runJrCli([], { env: {} });
  assert.equal(res.exitCode, 0);
  assert.equal(res.stdout.trim(), `请阅读 ${EXPECTED_SKILL_MD}`);
  assert.equal(fs.existsSync(EXPECTED_SKILL_MD), true);
});

test('parsePrTarget handles URLs with /files?query#hash, enterprise hosts, owner/repo#num, and rejects --repo conflicts', () => {
  const u = parsePrTarget(
    'https://git.corp.example/TeamA/my-service/pull/42/files?diff=split#r99',
    null
  );
  assert.equal(u.host, 'git.corp.example');
  assert.equal(u.repo, 'TeamA/my-service');
  assert.equal(u.number, 42);
  assert.equal(u.canonicalUrl, 'https://git.corp.example/TeamA/my-service/pull/42');
  assert.equal(
    buildPrReviewId(u.host, u.owner, u.repoName, u.number),
    'git.corp.example-teama-my-service-pr-42'
  );

  const conflict1 = parsePrTarget(
    'https://github.com/orgA/repoA/pull/10',
    'orgB/repoB'
  );
  assert.ok(conflict1.error);

  const conflict2 = parsePrTarget('orgA/repoA#10', 'orgB/repoB');
  assert.ok(conflict2.error);

  const shortOk = parsePrTarget('orgA/repoA#10', 'ORG-A/repoa'.replace('ORG-A', 'orga'));
  assert.equal(shortOk.error, undefined);
  assert.equal(shortOk.number, 10);
});

test('jr local and jr design never invoke gh and enforce fine-grained phase isolation + directory identity lock', () => {
  const cwd = makeTempDir();
  const neverGh = () => {
    throw new Error('gh must never be called for local or design!');
  };

  // 1. Start no-code design review (uppercase input normalized to lowercase)
  const d1 = runJrCli(['design', 'Auth-Flow'], { cwd, env: {}, execGh: neverGh });
  assert.equal(d1.exitCode, 0);
  assert.match(d1.stdout, /# 设计方案实证与挑战/);
  // Probe phase must NOT leak close report structure
  assert.doesNotMatch(d1.stdout, /实证存活淘汰门/);
  assert.doesNotMatch(d1.stdout, /首行裁决结论/);

  const designNotePath = path.join(cwd, '.ja', 'reviews', 'auth-flow', 'NOTE.md');
  assert.equal(fs.existsSync(designNotePath), true);
  assert.match(fs.readFileSync(designNotePath, 'utf8'), /## 整体方案审视/);
  assert.match(fs.readFileSync(designNotePath, 'utf8'), /## 替代形态与取舍记录/);

  // 2. Cross-type directory collision: `jr local auth-flow` must fail deterministically
  const collision = runJrCli(['local', 'auth-flow'], { cwd, env: {}, execGh: neverGh });
  assert.equal(collision.exitCode, 1);
  assert.match(collision.stderr, /已用于 design 类型审查/);
  assert.match(collision.stderr, /auth-flow-code/);

  // 3. `jr dig` on `design` is cleanly rejected explaining 2-step flow
  const badDig = runJrCli(['dig', 'auth-flow'], { cwd, env: {}, execGh: neverGh });
  assert.equal(badDig.exitCode, 1);
  assert.match(badDig.stderr, /无代码方案设计审查（两步流）/);

  // 4. `jr close` on `design` works directly in 2 steps and discloses elimination gate & brief structure
  const dClose = runJrCli(['close', 'auth-flow'], { cwd, env: {}, execGh: neverGh });
  assert.equal(dClose.exitCode, 0);
  assert.match(dClose.stdout, /实证存活淘汰门/);
  assert.match(dClose.stdout, /首行裁决结论/);

  // 5. Local code review enforces map -> dig -> close gate and hides brief/comment rules during map & dig
  const l1 = runJrCli(['local', 'auth-flow-code'], { cwd, env: {}, execGh: neverGh });
  assert.equal(l1.exitCode, 0);
  assert.match(l1.stdout, /# 整体方案审视与全局切片建图/);
  assert.doesNotMatch(l1.stdout, /PR 评论草稿/);
  assert.doesNotMatch(l1.stdout, /本地自审收尾交付/);

  // Premature `jr close` before `jr dig` is blocked deterministically via sessions.jsonl
  const earlyClose = runJrCli(['close', 'auth-flow-code'], { cwd, env: {}, execGh: neverGh });
  assert.equal(earlyClose.exitCode, 1);
  assert.match(earlyClose.stderr, /尚未执行 `jr dig auth-flow-code`/);

  const lDig = runJrCli(['dig', 'auth-flow-code'], { cwd, env: {}, execGh: neverGh });
  assert.equal(lDig.exitCode, 0);
  assert.match(lDig.stdout, /# 按切片深挖实现与反哺整体方案/);
  assert.doesNotMatch(lDig.stdout, /PR 评论草稿/);
  assert.doesNotMatch(lDig.stdout, /本地自审收尾交付/);

  const lClose = runJrCli(['close', 'auth-flow-code'], { cwd, env: {}, execGh: neverGh });
  assert.equal(lClose.exitCode, 0);
  assert.match(lClose.stdout, /# 本地自审收尾交付/);

  // 6. Symmetric read-only discovery: `jr list`, bare `jr local`, bare `jr design`
  const listAll = runJrCli(['list'], { cwd, env: {}, execGh: neverGh });
  assert.equal(listAll.exitCode, 0);
  assert.match(listAll.stdout, /`auth-flow` \| design \| 已收尾/);
  assert.match(listAll.stdout, /`auth-flow-code` \| local \| 已收尾/);

  const listDesignOnly = runJrCli(['design'], { cwd, env: {}, execGh: neverGh });
  assert.equal(listDesignOnly.exitCode, 0);
  assert.match(listDesignOnly.stdout, /`auth-flow` \| design/);
  assert.doesNotMatch(listDesignOnly.stdout, /`auth-flow-code`/);
});

test('gh fast path avoids auth status / api user on default success, and polls multi-account ignoring dirty GH_TOKEN empty login on 404', () => {
  const cwd = makeTempDir();
  const calls = [];

  // Case A: Default ambient auth succeeds in 1 call -> zero `auth status` or `api user`
  const fastExecGh = (args) => {
    calls.push(args.join(' '));
    if (args[0] === '--version') return { status: 0, stdout: 'gh version 2.94.0\n', stderr: '' };
    if (args[0] === 'pr' && args[1] === 'view') {
      return { status: 0, stdout: makeFakePrJson({ number: 10 }), stderr: '' };
    }
    throw new Error(`Unexpected gh call on fast path: ${args.join(' ')}`);
  };

  const rFast = runJrCli(['pr', '10'], { cwd, env: {}, execGh: fastExecGh });
  assert.equal(rFast.exitCode, 0);
  assert.deepEqual(calls, [
    '--version',
    `pr view 10 --json number,title,state,isDraft,url,baseRefName,baseRefOid,headRefName,headRefOid,updatedAt`
  ]);

  // Case B: Bare `jr pr 159` fails default with 404, polls `auth status --json hosts` (filtering dirty GH_TOKEN empty login), hits 2nd keyring account `mapleyangwork`, and cleans GITHUB_TOKEN
  const multiCalls = [];
  const multiExecGh = (args, { env: childEnv }) => {
    multiCalls.push({ args: args.join(' '), ghToken: childEnv.GH_TOKEN, githubToken: childEnv.GITHUB_TOKEN });
    if (args[0] === '--version') return { status: 0, stdout: 'gh version 2.94.0\n', stderr: '' };
    if (args[0] === 'auth' && args[1] === 'status') {
      return {
        status: 0,
        stdout: JSON.stringify({
          hosts: {
            'github.com': [
              { state: 'error', active: true, login: '', tokenSource: 'GH_TOKEN' },
              { state: 'success', active: true, login: '6maple', tokenSource: 'keyring' },
              { state: 'success', active: false, login: 'mapleyangwork', tokenSource: 'keyring' }
            ]
          }
        }),
        stderr: ''
      };
    }
    if (args[0] === 'auth' && args[1] === 'token') {
      const user = args[args.indexOf('--user') + 1];
      return { status: 0, stdout: `tok_${user}\n`, stderr: '' };
    }
    if (args[0] === 'pr' && args[1] === 'view') {
      if (childEnv.GH_TOKEN === 'tok_mapleyangwork' && childEnv.GITHUB_TOKEN === undefined) {
        return { status: 0, stdout: makeFakePrJson({ number: 159 }), stderr: '' };
      }
      return { status: 1, stdout: '', stderr: 'GraphQL: Could not resolve to a PullRequest with the number of 159.' };
    }
    return { status: 1, stdout: '', stderr: 'unexpected' };
  };

  const rMulti = runJrCli(['pr', '159'], {
    cwd,
    env: { GITHUB_TOKEN: 'stale_polluting_token' },
    execGh: multiExecGh
  });
  assert.equal(rMulti.exitCode, 0);
  assert.match(rMulti.stdout, /命中 GitHub 账号：`mapleyangwork`/);
  assert.doesNotMatch(rMulti.stdout, /PR 评论草稿/); // Map stage must hide close formatting

  const reviewId = 'zenai-international-corp-sota-sales-service-pr-159';

  // Run `jr dig` then `jr close` -> `jr close` must reuse saved `mapleyangwork` directly WITHOUT calling `auth status`!
  const digRes = runJrCli(['dig', reviewId], { cwd, env: {}, execGh: multiExecGh });
  assert.equal(digRes.exitCode, 0);

  multiCalls.length = 0;
  const closeRes = runJrCli(['close', reviewId], {
    cwd,
    env: { GITHUB_TOKEN: 'stale_polluting_token' },
    execGh: multiExecGh
  });
  assert.equal(closeRes.exitCode, 0);
  assert.match(closeRes.stdout, /## 轨 B：\[PR 评论草稿｜未发布\]/);
  assert.equal(
    multiCalls.some((c) => c.args.startsWith('auth status')),
    false,
    'jr close should reuse savedGhUser without calling gh auth status'
  );

  // Calling `jr close` a 2nd time is idempotent (`exitCode = 0`, zero gh calls!)
  multiCalls.length = 0;
  const closeReplay = runJrCli(['close', reviewId], { cwd, env: {}, execGh: multiExecGh });
  assert.equal(closeReplay.exitCode, 0);
  assert.match(closeReplay.stdout, /【幂等重放/);
  assert.equal(multiCalls.length, 0);
});

test('gh error classification aborts immediately on no_repo_context, network timeout, explicit --gh-user failure, and flag-only jr pr', () => {
  const cwd = makeTempDir();

  // Flag without positional target must NOT enter list mode
  const badFlagOnly = runJrCli(['pr', '--gh-user', '6maple'], { cwd, env: {} });
  assert.equal(badFlagOnly.exitCode, 1);

  // `not a git repository` fails immediately without polling `auth status`
  let authStatusCalled = false;
  const noRepoExec = (args) => {
    if (args[0] === '--version') return { status: 0, stdout: 'gh 2.94.0', stderr: '' };
    if (args[0] === 'auth' && args[1] === 'status') {
      authStatusCalled = true;
      return { status: 0, stdout: '{}', stderr: '' };
    }
    return { status: 1, stdout: '', stderr: 'failed to run git: fatal: not a git repository' };
  };
  const rNoRepo = runJrCli(['pr', '159'], { cwd, env: {}, execGh: noRepoExec });
  assert.equal(rNoRepo.exitCode, 1);
  assert.equal(authStatusCalled, false);
  assert.match(rNoRepo.stderr, /--repo <owner\/repo>/);

  // Network error fails immediately without polling `auth status`
  const netExec = (args) => {
    if (args[0] === '--version') return { status: 0, stdout: 'gh 2.94.0', stderr: '' };
    if (args[0] === 'auth' && args[1] === 'status') {
      authStatusCalled = true;
      return { status: 0, stdout: '{}', stderr: '' };
    }
    return { status: 1, stdout: '', stderr: 'Post "https://api.github.com/graphql": dial tcp 127.0.0.1:7890: connectex: connection refused' };
  };
  const rNet = runJrCli(['pr', 'https://github.com/org/repo/pull/1'], { cwd, env: {}, execGh: netExec });
  assert.equal(rNet.exitCode, 1);
  assert.equal(authStatusCalled, false);
  assert.match(rNet.stderr, /网络连接或超时失败/);

  // Explicit `--gh-user` failure does NOT silently switch to another account
  const explicitExec = (args) => {
    if (args[0] === '--version') return { status: 0, stdout: 'gh 2.94.0', stderr: '' };
    if (args[0] === 'auth' && args[1] === 'token') return { status: 0, stdout: 'tok_wrong\n', stderr: '' };
    if (args[0] === 'auth' && args[1] === 'status') {
      authStatusCalled = true;
      return { status: 0, stdout: '{}', stderr: '' };
    }
    return { status: 1, stdout: '', stderr: 'Could not resolve to a PullRequest' };
  };
  const rExplicit = runJrCli(
    ['pr', 'https://github.com/org/repo/pull/1', '--gh-user', '6maple'],
    { cwd, env: {}, execGh: explicitExec }
  );
  assert.equal(rExplicit.exitCode, 1);
  assert.equal(authStatusCalled, false);
  assert.match(rExplicit.stderr, /去掉 --gh-user/);
});

test('mid-review push auto-advances SHA when digCount===0, locks reviewed_sha=start_head_sha when digCount>0, and degrades gracefully on close network drop', () => {
  const cwd = makeTempDir();
  let currentRemoteSha = 'aaaaaaa111111111111111111111111111111111';
  let failOnCloseNetwork = false;

  const execGh = (args) => {
    if (args[0] === '--version') return { status: 0, stdout: 'gh 2.94.0', stderr: '' };
    if (failOnCloseNetwork && args[0] === 'pr') {
      return { status: 1, stdout: '', stderr: 'TLS handshake timeout' };
    }
    return {
      status: 0,
      stdout: makeFakePrJson({
        url: 'https://github.com/org/app/pull/7',
        number: 7,
        headRefOid: currentRemoteSha
      }),
      stderr: ''
    };
  };

  // Start at SHA A
  const m1 = runJrCli(['pr', 'https://github.com/org/app/pull/7'], { cwd, env: {}, execGh });
  assert.equal(m1.exitCode, 0);

  // Remote pushes SHA B BEFORE any `jr dig` -> re-running `jr pr` auto-advances baseline to B!
  currentRemoteSha = 'bbbbbbb222222222222222222222222222222222';
  const m2 = runJrCli(['pr', 'https://github.com/org/app/pull/7'], { cwd, env: {}, execGh });
  assert.equal(m2.exitCode, 0);
  assert.match(m2.stdout, /【基准自动更新】/);

  // Enter `jr dig` on SHA B
  const d1 = runJrCli(['dig', 'org-app-pr-7'], { cwd, env: {}, execGh });
  assert.equal(d1.exitCode, 0);

  // Remote pushes SHA C AFTER `dig` started:
  // 1) Re-running `jr pr` during State B (`digCount > 0`) does NOT contradictorily emit `jr-map.md`,
  //    separates locked SHA B from live Head C, and points `下一步命令` to `jr close` first!
  currentRemoteSha = 'ccccccc333333333333333333333333333333333';
  const mMidDig = runJrCli(['pr', 'https://github.com/org/app/pull/7'], { cwd, env: {}, execGh });
  assert.equal(mMidDig.exitCode, 0);
  assert.match(mMidDig.stdout, /【远端新提交提醒】/);
  assert.doesNotMatch(mMidDig.stdout, /# 整体方案审视与全局切片建图/);
  assert.match(mMidDig.stdout, /本轮锁定基准 SHA：`bbbbbbb222222222222222222222222222222222`/);
  assert.match(mMidDig.stdout, /远端最新未审 Head：`feat\/token-contract`（`ccccccc333333333333333333333333333333333`/);
  assert.match(mMidDig.stdout, /下一步命令：`jr close org-app-pr-7`/);

  // 2) `jr close` MUST record `reviewed_sha = B` (not unreviewed C!) and warn!
  const c1 = runJrCli(['close', 'org-app-pr-7'], { cwd, env: {}, execGh });
  assert.equal(c1.exitCode, 0);
  assert.match(c1.stdout, /【远端新提交告警】/);
  assert.match(c1.stdout, /已审基准 SHA：`bbbbbbb222222222222222222222222222222222`/);

  // Next `jr pr` enters Delta mode comparing reviewed B -> current C!
  const delta1 = runJrCli(['pr', 'https://github.com/org/app/pull/7'], { cwd, env: {}, execGh });
  assert.equal(delta1.exitCode, 0);
  assert.match(delta1.stdout, /# 增量复核：整体方案演进与增量切片建图/);
  assert.match(delta1.stdout, /上次已审 SHA：`bbbbbbb222222222222222222222222222222222`/);

  // Dig delta C, then simulate transient network timeout during `jr close` -> degrades gracefully instead of locking out!
  runJrCli(['dig', 'org-app-pr-7'], { cwd, env: {}, execGh });
  failOnCloseNetwork = true;
  const cOffline = runJrCli(['close', 'org-app-pr-7'], { cwd, env: {}, execGh });
  assert.equal(cOffline.exitCode, 0);
  assert.match(cOffline.stdout, /【远端最新状态复验未成功】/);
  assert.match(cOffline.stdout, /# 评审收尾与双轨交付/);
});

test('50K token & compaction recall in jr dig and jr design resets anchor properly without re-reading source code or carrying map tokens', () => {
  const cwd = makeTempDir();
  const sessionFile = path.join(cwd, 'claude-session.jsonl');

  // Map starts at 10k tokens
  writeClaudeSessionTokens(sessionFile, 10_000);
  runJrCli(['local', 'big-pr', '--session', sessionFile], { cwd, env: {} });

  // Suppose Map itself read overview up to 65k tokens before 1st `jr dig`:
  // 1st `jr dig` establishes the dig anchor at 65k (not triggering mid-course reanchor banner)
  writeClaudeSessionTokens(sessionFile, 65_000);
  const dig1 = runJrCli(['dig', 'big-pr'], { cwd, env: {} });
  assert.equal(dig1.exitCode, 0);
  assert.doesNotMatch(dig1.stdout, /【中程召回/);
  assert.match(dig1.stdout, /# 按切片深挖实现与反哺整体方案/);

  // 2nd `jr dig` at 85k (+20k from dig1 anchor 65k < 50k) -> emits slim `jr-dig-brief.md`!
  writeClaudeSessionTokens(sessionFile, 85_000);
  const dig2 = runJrCli(['dig', 'big-pr'], { cwd, env: {} });
  assert.equal(dig2.exitCode, 0);
  assert.match(dig2.stdout, /# 深挖批次快检/);
  assert.doesNotMatch(dig2.stdout, /# 中程校准/);

  // 3rd `jr dig` at 120k (+55k from dig1 anchor 65k >= 50k) -> triggers recall (without asking to re-read cleared code) and resets anchor!
  writeClaudeSessionTokens(sessionFile, 120_000);
  const dig3 = runJrCli(['dig', 'big-pr'], { cwd, env: {} });
  assert.equal(dig3.exitCode, 0);
  assert.match(dig3.stdout, /【中程召回：会话上下文已增长 55k tokens/);
  assert.match(dig3.stdout, /不再重开源码/);

  // Same-minute retry right after a genuine reanchor re-emits full prompt once (`补读`) in case stdout was truncated
  const dig3Retry = runJrCli(['dig', 'big-pr'], { cwd, env: {} });
  assert.equal(dig3Retry.exitCode, 0);
  assert.match(dig3Retry.stdout, /【中程召回（补读）：/);

  // 4th `jr dig` at 130k (+10k from reset dig3 anchor 120k) -> back to slim `jr-dig-brief.md`!
  writeClaudeSessionTokens(sessionFile, 130_000);
  const dig4 = runJrCli(['dig', 'big-pr'], {
    cwd,
    env: {},
    now: new Date(Date.now() + 120_000) // outside 60s retry window
  });
  assert.equal(dig4.exitCode, 0);
  assert.match(dig4.stdout, /# 深挖批次快检/);

  // 5th `jr dig` after context compaction drop (130k -> 30k) -> triggers compaction recall immediately!
  writeClaudeSessionTokens(sessionFile, 30_000);
  const dig5 = runJrCli(['dig', 'big-pr'], {
    cwd,
    env: {},
    now: new Date(Date.now() + 240_000)
  });
  assert.equal(dig5.exitCode, 0);
  assert.match(dig5.stdout, /会话上下文已压缩（120k → 30k tokens）/);

  // Test `jr design` unclosed resume 50K anchor reset
  writeClaudeSessionTokens(sessionFile, 10_000);
  runJrCli(['design', 'big-arch', '--session', sessionFile], { cwd, env: {} });
  writeClaudeSessionTokens(sessionFile, 65_000);
  const desRes1 = runJrCli(['design', 'big-arch', '--session', sessionFile], { cwd, env: {} });
  assert.equal(desRes1.exitCode, 0);
  assert.match(desRes1.stdout, /【设计审查中程校准/);

  // Next `jr design` at 70k (+5k from reset anchor) should NOT repeat calibration alert!
  writeClaudeSessionTokens(sessionFile, 70_000);
  const desRes2 = runJrCli(['design', 'big-arch', '--session', sessionFile], {
    cwd,
    env: {},
    now: new Date(Date.now() + 120_000)
  });
  assert.equal(desRes2.exitCode, 0);
  assert.match(desRes2.stdout, /【续审提示/);
  assert.doesNotMatch(desRes2.stdout, /【设计审查中程校准/);
});

test('direct subprocess execution of bin/jr.mjs with JR_GH_BIN works end-to-end', () => {
  const cwd = makeTempDir();
  const fakeGhPath = path.join(cwd, 'fake-gh.mjs');
  fs.writeFileSync(
    fakeGhPath,
    [
      'const args = process.argv.slice(2);',
      'if (args[0] === "--version") { console.log("gh version 2.94.0"); process.exit(0); }',
      'if (args[0] === "pr" && args[1] === "view") {',
      `  console.log(${JSON.stringify(makeFakePrJson({ number: 88 }))});`,
      '  process.exit(0);',
      '}',
      'process.exit(1);'
    ].join('\n'),
    'utf8'
  );

  const out = execFileSync(process.execPath, [BIN_PATH, 'pr', '88'], {
    cwd,
    env: { ...process.env, JR_GH_BIN: fakeGhPath },
    encoding: 'utf8'
  });
  assert.match(out, /# 整体方案审视与全局切片建图/);
  assert.match(out, /zenai-international-corp-sota-sales-service-pr-88/);
});

test('jr pr inside live agent host env (session.host = claude/codex) never confuses agent host with pr_host across resume and delta rounds', () => {
  const cwd = makeTempDir();
  const fakeHome = makeTempDir();
  const claudeProjDir = path.join(fakeHome, '.claude', 'projects', 'demo-proj');
  fs.mkdirSync(claudeProjDir, { recursive: true });
  const sessionId = 'sess-abc-123';
  writeClaudeSessionTokens(path.join(claudeProjDir, `${sessionId}.jsonl`), 12_000);

  const env = {
    CLAUDE_CODE_SESSION_ID: sessionId,
    CLAUDE_CONFIG_DIR: path.join(fakeHome, '.claude')
  };
  const execGh = (args) => {
    if (args[0] === '--version') return { status: 0, stdout: 'gh 2.94.0', stderr: '' };
    return {
      status: 0,
      stdout: makeFakePrJson({
        url: 'https://github.com/org/app/pull/99',
        number: 99
      }),
      stderr: ''
    };
  };

  // 1. Fresh `jr pr` records `host: 'claude'` AND `pr_host: 'github.com'`
  const r1 = runJrCli(['pr', 'https://github.com/org/app/pull/99'], {
    cwd,
    homedir: fakeHome,
    env,
    execGh
  });
  assert.equal(r1.exitCode, 0);

  // 2. Unclosed resume `jr pr` must NOT false-trigger directory conflict against `host: 'claude'`!
  const rResume = runJrCli(['pr', 'https://github.com/org/app/pull/99'], {
    cwd,
    homedir: fakeHome,
    env,
    execGh
  });
  assert.equal(rResume.exitCode, 0);
  assert.match(rResume.stdout, /【续审提示】/);

  // 3. Complete `dig` + `close`, then run post-close delta `jr pr` under Codex host env too
  const d1 = runJrCli(['dig', 'org-app-pr-99'], { cwd, homedir: fakeHome, env, execGh });
  assert.equal(d1.exitCode, 0);
  const c1 = runJrCli(['close', 'org-app-pr-99'], { cwd, homedir: fakeHome, env, execGh });
  assert.equal(c1.exitCode, 0);

  const rDelta = runJrCli(['pr', 'https://github.com/org/app/pull/99'], {
    cwd,
    homedir: fakeHome,
    env: { CODEX_THREAD_ID: 'codex-t1', CODEX_HOME: path.join(fakeHome, '.codex') },
    execGh
  });
  assert.equal(rDelta.exitCode, 0);
  assert.match(rDelta.stdout, /# 增量复核：整体方案演进与增量切片建图/);
});
