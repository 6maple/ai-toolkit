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
  const designNoteText = fs.readFileSync(designNotePath, 'utf8');
  assert.match(designNoteText, /## 整体方案审视/);
  assert.match(designNoteText, /## 替代形态与取舍记录/);
  assert.doesNotMatch(designNoteText, /- 状态：进行中/);

  // 2. Cross-type directory collision: `jr local auth-flow` must fail deterministically
  const collision = runJrCli(['local', 'auth-flow'], { cwd, env: {}, execGh: neverGh });
  assert.equal(collision.exitCode, 1);
  assert.match(collision.stderr, /已用于 design 类型审查/);
  assert.match(collision.stderr, /auth-flow-code/);

  // 3. `jr dig` on `design` is cleanly rejected explaining 2-step flow
  const badDig = runJrCli(['dig', 'auth-flow'], { cwd, env: {}, execGh: neverGh });
  assert.equal(badDig.exitCode, 1);
  assert.match(badDig.stderr, /方案与架构设计审查（两步流）/);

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
  const localNotePath = path.join(cwd, '.ja', 'reviews', 'auth-flow-code', 'NOTE.md');
  assert.doesNotMatch(fs.readFileSync(localNotePath, 'utf8'), /- 状态：进行中/);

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
    `pr view 10 --json number,title,state,isDraft,url,baseRefName,baseRefOid,headRefName,headRefOid,updatedAt,additions,deletions,changedFiles`
  ]);
  // Missing size stats in mock JSON must omit size line cleanly (no undefined)
  assert.doesNotMatch(rFast.stdout, /- 改动规模：/);

  // Present size stats render `- 改动规模：N 文件（+X / -Y）`
  const sizedExecGh = (args) => {
    if (args[0] === '--version') return { status: 0, stdout: 'gh version 2.94.0\n', stderr: '' };
    return {
      status: 0,
      stdout: makeFakePrJson({ number: 11, changedFiles: 4, additions: 35, deletions: 13 }),
      stderr: ''
    };
  };
  const rSized = runJrCli(['pr', '11'], { cwd, env: {}, execGh: sizedExecGh });
  assert.equal(rSized.exitCode, 0);
  assert.match(rSized.stdout, /- 改动规模：4 文件（\+35 \/ -13）/);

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

  // Network error fails immediately with exitCode=2 without polling `auth status`
  const netExec = (args) => {
    if (args[0] === '--version') return { status: 0, stdout: 'gh 2.94.0', stderr: '' };
    if (args[0] === 'auth' && args[1] === 'status') {
      authStatusCalled = true;
      return { status: 0, stdout: '{}', stderr: '' };
    }
    return { status: 1, stdout: '', stderr: 'Post "https://api.github.com/graphql": dial tcp 127.0.0.1:7890: connectex: connection refused' };
  };
  const rNet = runJrCli(['pr', 'https://github.com/org/repo/pull/1'], { cwd, env: {}, execGh: netExec });
  assert.equal(rNet.exitCode, 2);
  assert.equal(authStatusCalled, false);
  assert.match(rNet.stderr, /网络连接或超时失败/);

  // Explicit `--gh-user` failure returns exitCode=2 and does NOT silently switch to another account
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
  assert.equal(rExplicit.exitCode, 2);
  assert.equal(authStatusCalled, false);
  assert.match(rExplicit.stderr, /去掉 --gh-user/);

  // Missing `gh` CLI and exhausted accounts return exitCode=2 (hard external block)
  const missingGhExec = () => ({ status: null, stdout: '', stderr: '', error: new Error('ENOENT') });
  const rMissingGh = runJrCli(['pr', 'https://github.com/org/repo/pull/1'], { cwd, env: {}, execGh: missingGhExec });
  assert.equal(rMissingGh.exitCode, 2);

  const notFoundAllExec = (args) => {
    if (args[0] === '--version') return { status: 0, stdout: 'gh 2.94.0', stderr: '' };
    if (args[0] === 'auth' && args[1] === 'status') return { status: 0, stdout: '{"hosts":{}}', stderr: '' };
    return { status: 1, stdout: '', stderr: 'GraphQL: Could not resolve to a PullRequest' };
  };
  const rNotFoundAll = runJrCli(['pr', 'https://github.com/org/repo/pull/999'], { cwd, env: {}, execGh: notFoundAllExec });
  assert.equal(rNotFoundAll.exitCode, 2);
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
  assert.match(rDelta.stdout, /【无新提交】/);
});

test('jr pr short-circuits unchanged head_sha without polluting sessions, preserves delta across State B resumes, suppresses map after dig, and supports --force', () => {
  const cwd = makeTempDir();
  let remoteSha = 'aaaaaaa111111111111111111111111111111111';
  const prUrl = 'https://github.com/org/repo/pull/55';
  const reviewId = 'org-repo-pr-55';
  const sessionsPath = path.join(cwd, '.ja', 'reviews', reviewId, 'sessions.jsonl');

  const execGh = (args) => {
    if (args[0] === '--version') return { status: 0, stdout: 'gh 2.94.0', stderr: '' };
    return {
      status: 0,
      stdout: makeFakePrJson({ url: prUrl, number: 55, headRefOid: remoteSha }),
      stderr: ''
    };
  };

  // Round 1: map -> dig -> close at SHA A
  assert.equal(runJrCli(['pr', prUrl], { cwd, env: {}, execGh }).exitCode, 0);
  assert.equal(runJrCli(['dig', reviewId], { cwd, env: {}, execGh }).exitCode, 0);
  assert.equal(runJrCli(['close', reviewId], { cwd, env: {}, execGh }).exitCode, 0);
  const rowsAfterClose = fs.readFileSync(sessionsPath, 'utf8').trim().split('\n');
  assert.equal(rowsAfterClose.length, 3);

  // Re-running `jr pr` with unchanged SHA A must NOT append to sessions.jsonl or emit delta prompt
  const noChange = runJrCli(['pr', prUrl], { cwd, env: {}, execGh });
  assert.equal(noChange.exitCode, 0);
  assert.match(noChange.stdout, /【无新提交】/);
  assert.match(noChange.stdout, /--force/);
  assert.doesNotMatch(noChange.stdout, /# 增量复核/);
  assert.equal(fs.readFileSync(sessionsPath, 'utf8').trim().split('\n').length, 3);

  // Remote pushes SHA B -> cleanly enters State C delta comparing against SHA A!
  remoteSha = 'bbbbbbb222222222222222222222222222222222';
  const deltaStart = runJrCli(['pr', prUrl], { cwd, env: {}, execGh });
  assert.equal(deltaStart.exitCode, 0);
  assert.match(deltaStart.stdout, /# 增量复核：整体方案演进与增量切片建图/);
  assert.match(deltaStart.stdout, /上次已审 SHA：`aaaaaaa111111111111111111111111111111111`/);

  // Before `dig`, remote pushes SHA C -> State B auto-advances SHA AND keeps delta prompt + previous SHA!
  remoteSha = 'ccccccc333333333333333333333333333333333';
  const deltaAdvance = runJrCli(['pr', prUrl], { cwd, env: {}, execGh });
  assert.equal(deltaAdvance.exitCode, 0);
  assert.match(deltaAdvance.stdout, /【基准自动更新】/);
  assert.match(deltaAdvance.stdout, /# 增量复核：整体方案演进与增量切片建图/);
  assert.match(deltaAdvance.stdout, /上次已审 SHA：`aaaaaaa111111111111111111111111111111111`/);

  // Unclosed resume before `dig` at same SHA C STILL keeps delta prompt!
  const deltaResumePreDig = runJrCli(['pr', prUrl], { cwd, env: {}, execGh });
  assert.equal(deltaResumePreDig.exitCode, 0);
  assert.match(deltaResumePreDig.stdout, /# 增量复核：整体方案演进与增量切片建图/);

  // Enter `dig`, then:
  // 1) resuming `jr pr` at same SHA C must NOT dump `jr-map*.md`
  // 2) passing `--force` when `digCount > 0` returns exitCode=1 guiding to close first
  assert.equal(runJrCli(['dig', reviewId], { cwd, env: {}, execGh }).exitCode, 0);
  const resumePostDig = runJrCli(['pr', prUrl], { cwd, env: {}, execGh });
  assert.equal(resumePostDig.exitCode, 0);
  assert.match(resumePostDig.stdout, /【续审提示】本轮已完成 1 批 `dig` 记录/);
  assert.doesNotMatch(resumePostDig.stdout, /# 整体方案审视与全局切片建图/);
  assert.doesNotMatch(resumePostDig.stdout, /# 增量复核/);

  const forceMidDig = runJrCli(['pr', prUrl, '--force'], { cwd, env: {}, execGh });
  assert.equal(forceMidDig.exitCode, 1);
  assert.match(forceMidDig.stderr, /jr close org-repo-pr-55/);

  // Close Round 2 at SHA C, then test `--force` full re-review on unchanged SHA C
  assert.equal(runJrCli(['close', reviewId], { cwd, env: {}, execGh }).exitCode, 0);
  assert.equal(runJrCli(['pr', prUrl, '--force=true'], { cwd, env: {}, execGh }).exitCode, 1);
  assert.equal(runJrCli(['pr', '--force'], { cwd, env: {}, execGh }).exitCode, 1);

  const forced = runJrCli(['pr', prUrl, '--force'], { cwd, env: {}, execGh });
  assert.equal(forced.exitCode, 0);
  assert.match(forced.stdout, /【强制全量重审】/);
  assert.match(forced.stdout, /# 整体方案审视与全局切片建图/);

  // Resuming forced full round before `dig` stays on full `jr-map.md` (does NOT revert to delta)
  const forcedResume = runJrCli(['pr', prUrl], { cwd, env: {}, execGh });
  assert.equal(forcedResume.exitCode, 0);
  assert.match(forcedResume.stdout, /# 整体方案审视与全局切片建图/);
  assert.doesNotMatch(forcedResume.stdout, /# 增量复核/);

  // Close Round 3, push SHA D -> start delta -> upgrade to full via `--force` during State B (`digCount === 0`)
  assert.equal(runJrCli(['dig', reviewId], { cwd, env: {}, execGh }).exitCode, 0);
  assert.equal(runJrCli(['close', reviewId], { cwd, env: {}, execGh }).exitCode, 0);
  remoteSha = 'ddddddd444444444444444444444444444444444';
  const deltaStartD = runJrCli(['pr', prUrl], { cwd, env: {}, execGh });
  assert.equal(deltaStartD.exitCode, 0);
  assert.match(deltaStartD.stdout, /# 增量复核：整体方案演进与增量切片建图/);

  const upgradeFullStateB = runJrCli(['pr', prUrl, '--force'], { cwd, env: {}, execGh });
  assert.equal(upgradeFullStateB.exitCode, 0);
  assert.match(upgradeFullStateB.stdout, /【强制全量重审】/);
  assert.match(upgradeFullStateB.stdout, /# 整体方案审视与全局切片建图/);
  assert.doesNotMatch(upgradeFullStateB.stdout, /# 增量复核/);

  const upgradeFullResume = runJrCli(['pr', prUrl], { cwd, env: {}, execGh });
  assert.equal(upgradeFullResume.exitCode, 0);
  assert.match(upgradeFullResume.stdout, /# 整体方案审视与全局切片建图/);
  assert.doesNotMatch(upgradeFullResume.stdout, /# 增量复核/);
});

test('jr local and jr design preserve delta template on State B resume and suppress jr-map after dig', () => {
  const cwd = makeTempDir();
  const neverGh = () => {
    throw new Error('gh must never be called');
  };

  // `local`: close Round 1 -> start Round 2 delta -> resume before dig keeps delta -> resume after dig hides map
  assert.equal(runJrCli(['local', 'feat-x'], { cwd, env: {}, execGh: neverGh }).exitCode, 0);
  assert.equal(runJrCli(['dig', 'feat-x'], { cwd, env: {}, execGh: neverGh }).exitCode, 0);
  assert.equal(runJrCli(['close', 'feat-x'], { cwd, env: {}, execGh: neverGh }).exitCode, 0);

  const lDelta1 = runJrCli(['local', 'feat-x'], { cwd, env: {}, execGh: neverGh });
  assert.equal(lDelta1.exitCode, 0);
  assert.match(lDelta1.stdout, /# 增量复核：整体方案演进与增量切片建图/);

  const lDeltaResume = runJrCli(['local', 'feat-x'], { cwd, env: {}, execGh: neverGh });
  assert.equal(lDeltaResume.exitCode, 0);
  assert.match(lDeltaResume.stdout, /# 增量复核：整体方案演进与增量切片建图/);

  assert.equal(runJrCli(['dig', 'feat-x'], { cwd, env: {}, execGh: neverGh }).exitCode, 0);
  const lPostDigResume = runJrCli(['local', 'feat-x'], { cwd, env: {}, execGh: neverGh });
  assert.equal(lPostDigResume.exitCode, 0);
  assert.match(lPostDigResume.stdout, /【续审提示】本轮已完成 1 批 `dig` 记录/);
  assert.doesNotMatch(lPostDigResume.stdout, /# 整体方案审视与全局切片建图/);
  assert.doesNotMatch(lPostDigResume.stdout, /# 增量复核/);

  // `design`: close Round 1 -> start Round 2 delta -> State B resume preserves `jr-design-delta.md`
  assert.equal(runJrCli(['design', 'arch-y'], { cwd, env: {}, execGh: neverGh }).exitCode, 0);
  assert.equal(runJrCli(['close', 'arch-y'], { cwd, env: {}, execGh: neverGh }).exitCode, 0);

  const dDelta1 = runJrCli(['design', 'arch-y'], { cwd, env: {}, execGh: neverGh });
  assert.equal(dDelta1.exitCode, 0);
  assert.match(dDelta1.stdout, /# 设计方案修订复审/);

  const dDeltaResume = runJrCli(['design', 'arch-y'], { cwd, env: {}, execGh: neverGh });
  assert.equal(dDeltaResume.exitCode, 0);
  assert.match(dDeltaResume.stdout, /# 设计方案修订复审/);
  assert.doesNotMatch(dDeltaResume.stdout, /# 设计方案实证与挑战/);
});

test('Antigravity PLANNER_RESPONSE token extraction avoids 100 KB byte false positives and fallback round progress caps at 3/3', () => {
  const cwd = makeTempDir();
  const fakeHome = makeTempDir();
  const agyId = 'agy-conv-1234';
  const logsDir = path.join(
    fakeHome,
    '.gemini',
    'antigravity',
    'brain',
    agyId,
    '.system_generated',
    'logs'
  );
  fs.mkdirSync(logsDir, { recursive: true });
  const transcriptPath = path.join(logsDir, 'transcript.jsonl');
  const mkPlannerLine = (step, inputTokens, cacheReadTokens) =>
    JSON.stringify({
      step_index: step,
      source: 'MODEL',
      type: 'PLANNER_RESPONSE',
      status: 'DONE',
      input_tokens: inputTokens,
      cache_read_tokens: cacheReadTokens,
      output_tokens: 500
    });

  const env = { ANTIGRAVITY_CONVERSATION_ID: agyId };
  const t0 = new Date('2026-12-31T08:00:00.000Z');

  // Start at 20k tokens
  fs.writeFileSync(transcriptPath, `${mkPlannerLine(1, 20_000, 0)}\n`, 'utf8');
  assert.equal(runJrCli(['local', 'agy-review'], { cwd, homedir: fakeHome, env, now: t0 }).exitCode, 0);

  // First dig anchors at 30k tokens (10k uncached + 20k cached)
  fs.appendFileSync(transcriptPath, `${mkPlannerLine(2, 10_000, 20_000)}\n`, 'utf8');
  assert.equal(runJrCli(['dig', 'agy-review'], { cwd, homedir: fakeHome, env, now: t0 }).exitCode, 0);

  // Pad file by >150 KB with tool output WITHOUT growing tokens (delta===0):
  // must NOT trigger byte reanchor and must NOT misreport `+0k / 50k` or `+KB`
  fs.appendFileSync(
    transcriptPath,
    `${JSON.stringify({ step_index: 3, type: 'GENERIC', content: 'x'.repeat(160 * 1024) })}\n`,
    'utf8'
  );
  const d2 = runJrCli(['dig', 'agy-review'], { cwd, homedir: fakeHome, env, now: t0 });
  assert.equal(d2.exitCode, 0);
  assert.doesNotMatch(d2.stdout, /【中程召回/);
  assert.doesNotMatch(d2.stdout, /\+0k \/ 50k tokens/);
  assert.doesNotMatch(d2.stdout, /\/ 100 KB/);
  assert.match(d2.stdout, /第 2\/3 轮/);

  // 3rd dig still zero token growth -> 第 3/3 轮 (no reanchor yet)
  const d3 = runJrCli(['dig', 'agy-review'], { cwd, homedir: fakeHome, env, now: t0 });
  assert.equal(d3.exitCode, 0);
  assert.doesNotMatch(d3.stdout, /【中程召回/);
  assert.match(d3.stdout, /第 3\/3 轮/);

  // 4th dig triggers 3-round fallback and caps display at `第 3/3 轮` (never `第 4/3 轮`)
  const d4 = runJrCli(['dig', 'agy-review'], { cwd, homedir: fakeHome, env, now: t0 });
  assert.equal(d4.exitCode, 0);
  assert.match(d4.stdout, /【中程召回：距上次核心引导已连续 3 轮/);
  assert.match(d4.stdout, /第 3\/3 轮/);
  assert.doesNotMatch(d4.stdout, /第 4\/3 轮/);

  // After reset anchor at 30k, grow real Antigravity tokens by +55k (20k + 65k = 85k) -> triggers token reanchor!
  fs.appendFileSync(transcriptPath, `${mkPlannerLine(4, 20_000, 65_000)}\n`, 'utf8');
  const d5 = runJrCli(['dig', 'agy-review'], {
    cwd,
    homedir: fakeHome,
    env,
    now: new Date(t0.getTime() + 120_000)
  });
  assert.equal(d5.exitCode, 0);
  assert.match(d5.stdout, /【中程召回：会话上下文已增长 55k tokens/);
});

test('extra positional args report exact extraneous tokens while 0-positional keeps usage-only error', () => {
  const cwd = makeTempDir();
  const extraPr = runJrCli(['pr', 'https://github.com/org/repo/pull/398', '/ja'], { cwd, env: {} });
  assert.equal(extraPr.exitCode, 1);
  assert.match(extraPr.stderr, /收到多余位置参数 "\/ja"/);
  assert.match(extraPr.stderr, /用法：jr pr/);

  const extraLocal = runJrCli(['local', 'my-fix', '/ja'], { cwd, env: {} });
  assert.equal(extraLocal.exitCode, 1);
  assert.match(extraLocal.stderr, /收到多余位置参数 "\/ja"/);

  const zeroPr = runJrCli(['pr', '--gh-user', '6maple'], { cwd, env: {} });
  assert.equal(zeroPr.exitCode, 1);
  assert.doesNotMatch(zeroPr.stderr, /收到多余位置参数/);
});

test('read-only guidance adapts across PR fresh/delta/locked states, GHES enterprise token, local vs design, and close gh_user persistence', () => {
  const cwd = makeTempDir();
  let baseSha = '1111111111111111111111111111111111111111';
  let headSha = 'aaaaaaa111111111111111111111111111111111';
  const ghesUrl = 'https://git.corp.example/TeamA/app/pull/7';
  const ghesId = 'git.corp.example-teama-app-pr-7';
  const observedEnvs = [];

  const ghesExec = (args, { env: childEnv }) => {
    if (args[0] === '--version') return { status: 0, stdout: 'gh 2.94.0', stderr: '' };
    if (args[0] === 'auth' && args[1] === 'status') {
      return {
        status: 0,
        stdout: JSON.stringify({
          hosts: {
            'git.corp.example': [{ state: 'success', active: true, login: 'corpuser' }]
          }
        }),
        stderr: ''
      };
    }
    if (args[0] === 'auth' && args[1] === 'token') {
      return { status: 0, stdout: 'ent_tok_123\n', stderr: '' };
    }
    if (args[0] === 'pr' && args[1] === 'view') {
      observedEnvs.push({
        ghToken: childEnv.GH_TOKEN,
        ghEntToken: childEnv.GH_ENTERPRISE_TOKEN,
        githubEntToken: childEnv.GITHUB_ENTERPRISE_TOKEN
      });
      if (childEnv.GH_ENTERPRISE_TOKEN === 'ent_tok_123' && childEnv.GITHUB_ENTERPRISE_TOKEN === undefined) {
        return {
          status: 0,
          stdout: makeFakePrJson({
            url: ghesUrl,
            number: 7,
            baseRefOid: baseSha,
            headRefOid: headSha
          }),
          stderr: ''
        };
      }
      return { status: 1, stdout: '', stderr: '404 Not Found' };
    }
    return { status: 1, stdout: '', stderr: 'unexpected' };
  };

  // 1. GHES fresh PR: uses GH_ENTERPRISE_TOKEN, prints account BEFORE read-only hint, includes Remove-Item cleanup
  const p1 = runJrCli(['pr', ghesUrl], {
    cwd,
    env: { GITHUB_ENTERPRISE_TOKEN: 'stale_ent' },
    execGh: ghesExec
  });
  assert.equal(p1.exitCode, 0);
  assert.equal(observedEnvs.some((e) => e.ghEntToken === 'ent_tok_123' && e.githubEntToken === undefined), true);
  assert.match(p1.stdout, /GH_ENTERPRISE_TOKEN/);
  assert.match(p1.stdout, /Remove-Item Env:GH_ENTERPRISE_TOKEN/);
  assert.match(p1.stdout, /- 只读取证：`jr` 不拉取代码；查差异用 `gh pr diff 7 -R git\.corp\.example\/TeamA\/app`/);
  assert.ok(
    p1.stdout.indexOf('命中 GitHub 账号') < p1.stdout.indexOf('- 只读取证：'),
    'gh account hint must appear before read-only gh command'
  );

  // 2. `jr dig` surfaces non-default gh account + non-github.com host + token hint on initial dig
  const d1 = runJrCli(['dig', ghesId], { cwd, env: {}, execGh: ghesExec });
  assert.equal(d1.exitCode, 0);
  assert.match(d1.stdout, /gh 账号：`corpuser` \(git\.corp\.example\)/);
  assert.match(d1.stdout, /GH_ENTERPRISE_TOKEN/);
  assert.match(d1.stdout, /Remove-Item Env:GH_ENTERPRISE_TOKEN/);

  // 3. Remote advances base & head mid-dig -> State B locked SHA prints locked base & compare command, and subsequent `jr dig` surfaces locked SHA warning + compare command (while omitting token hint on brief round)
  baseSha = '2222222222222222222222222222222222222222';
  headSha = 'bbbbbbb222222222222222222222222222222222';
  const pLocked = runJrCli(['pr', ghesUrl], { cwd, env: {}, execGh: ghesExec });
  assert.equal(pLocked.exitCode, 0);
  assert.match(pLocked.stdout, /- 本轮锁定基线：`main`（`1111111111111111111111111111111111111111`）/);
  assert.match(
    pLocked.stdout,
    /gh api --hostname git\.corp\.example -H "Accept: application\/vnd\.github\.v3\.diff" repos\/TeamA\/app\/compare\/1111111111111111111111111111111111111111\.\.\.aaaaaaa111111111111111111111111111111111/
  );

  const d2Locked = runJrCli(['dig', ghesId], { cwd, env: {}, execGh: ghesExec });
  assert.equal(d2Locked.exitCode, 0);
  assert.match(d2Locked.stdout, /锁定基准：`aaaaaaa1`（勿用 `gh pr diff`）/);
  assert.match(
    d2Locked.stdout,
    /锁定基准取证：改用 `gh api --hostname git\.corp\.example -H "Accept: application\/vnd\.github\.v3\.diff" repos\/TeamA\/app\/compare\/1111111111111111111111111111111111111111\.\.\.aaaaaaa111111111111111111111111111111111`/
  );
  assert.doesNotMatch(d2Locked.stdout, /Remove-Item Env:GH_ENTERPRISE_TOKEN/);

  // 4. Close Round 1 -> header surfaces gh account; start Round 2 Delta -> compare hint + fallback; State B dig>0 resume preserves Delta compare & 上次已审 SHA!
  const c1 = runJrCli(['close', ghesId], { cwd, env: {}, execGh: ghesExec });
  assert.equal(c1.exitCode, 0);
  assert.match(c1.stdout, /gh 账号：`corpuser` \(git\.corp\.example\)/);

  const pDelta = runJrCli(['pr', ghesUrl], { cwd, env: {}, execGh: ghesExec });
  assert.equal(pDelta.exitCode, 0);
  assert.match(
    pDelta.stdout,
    /compare\/aaaaaaa111111111111111111111111111111111\.\.\.bbbbbbb222222222222222222222222222222222/
  );
  assert.match(pDelta.stdout, /406/);

  assert.equal(runJrCli(['dig', ghesId], { cwd, env: {}, execGh: ghesExec }).exitCode, 0);
  const pDeltaPostDigResume = runJrCli(['pr', ghesUrl], { cwd, env: {}, execGh: ghesExec });
  assert.equal(pDeltaPostDigResume.exitCode, 0);
  assert.match(pDeltaPostDigResume.stdout, /上次已审 SHA：`aaaaaaa111111111111111111111111111111111`/);
  assert.match(
    pDeltaPostDigResume.stdout,
    /compare\/aaaaaaa111111111111111111111111111111111\.\.\.bbbbbbb222222222222222222222222222222222/
  );

  // 5. `jr local` emits `- 只读取证：` with `git status -sb` during map, omits it after `dig`; `jr design` never emits `git status -sb`
  const neverGh = () => {
    throw new Error('no gh');
  };
  const lMap = runJrCli(['local', 'loc-check'], { cwd, env: {}, execGh: neverGh });
  assert.equal(lMap.exitCode, 0);
  assert.match(lMap.stdout, /- 只读取证：先在目标仓运行 `git status -sb`/);

  assert.equal(runJrCli(['dig', 'loc-check'], { cwd, env: {}, execGh: neverGh }).exitCode, 0);
  const lPostDig = runJrCli(['local', 'loc-check'], { cwd, env: {}, execGh: neverGh });
  assert.equal(lPostDig.exitCode, 0);
  assert.doesNotMatch(lPostDig.stdout, /- 只读取证：/);

  const des = runJrCli(['design', 'des-check'], { cwd, env: {}, execGh: neverGh });
  assert.equal(des.exitCode, 0);
  assert.doesNotMatch(des.stdout, /git status -sb/);

  // 6. `jr close` persists newly-matched `ghRes.matchedGhUser` when `savedGhUser` was null
  let defaultWorksOnClose = true;
  const switchOnCloseExec = (args, { env: childEnv }) => {
    if (args[0] === '--version') return { status: 0, stdout: 'gh 2.94.0', stderr: '' };
    if (args[0] === 'auth' && args[1] === 'status') {
      return {
        status: 0,
        stdout: JSON.stringify({
          hosts: { 'github.com': [{ state: 'success', active: false, login: 'backup-user' }] }
        }),
        stderr: ''
      };
    }
    if (args[0] === 'auth' && args[1] === 'token') return { status: 0, stdout: 'tok_backup\n', stderr: '' };
    if (args[0] === 'pr' && args[1] === 'view') {
      if (defaultWorksOnClose || childEnv.GH_TOKEN === 'tok_backup') {
        return {
          status: 0,
          stdout: makeFakePrJson({ url: 'https://github.com/org/switch/pull/12', number: 12 }),
          stderr: ''
        };
      }
      return { status: 1, stdout: '', stderr: '404' };
    }
    return { status: 1, stdout: '', stderr: 'unexpected' };
  };

  assert.equal(runJrCli(['pr', 'https://github.com/org/switch/pull/12'], { cwd, env: {}, execGh: switchOnCloseExec }).exitCode, 0);
  assert.equal(runJrCli(['dig', 'org-switch-pr-12'], { cwd, env: {}, execGh: switchOnCloseExec }).exitCode, 0);
  defaultWorksOnClose = false;
  const closeSwitched = runJrCli(['close', 'org-switch-pr-12'], { cwd, env: {}, execGh: switchOnCloseExec });
  assert.equal(closeSwitched.exitCode, 0);
  assert.match(closeSwitched.stdout, /gh 账号：`backup-user`/);
  const closeRow = JSON.parse(
    fs
      .readFileSync(path.join(cwd, '.ja', 'reviews', 'org-switch-pr-12', 'sessions.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .at(-1)
  );
  assert.equal(closeRow.gh_user, 'backup-user');

  // 7. Failed explicit `--gh-user` on `jr close` graceful degradation must NOT persist the bad user or print it in header
  const badUserCloseExec = (args) => {
    if (args[0] === '--version') return { status: 0, stdout: 'gh 2.94.0', stderr: '' };
    if (args[0] === 'auth' && args[1] === 'token') return { status: 1, stdout: '', stderr: 'no token for ghost' };
    return {
      status: 0,
      stdout: makeFakePrJson({ url: 'https://github.com/org/degrade/pull/13', number: 13 }),
      stderr: ''
    };
  };
  assert.equal(runJrCli(['pr', 'https://github.com/org/degrade/pull/13'], { cwd, env: {}, execGh: badUserCloseExec }).exitCode, 0);
  assert.equal(runJrCli(['dig', 'org-degrade-pr-13'], { cwd, env: {}, execGh: badUserCloseExec }).exitCode, 0);
  const badClose = runJrCli(['close', 'org-degrade-pr-13', '--gh-user', 'ghost'], {
    cwd,
    env: {},
    execGh: badUserCloseExec
  });
  assert.equal(badClose.exitCode, 0);
  assert.match(badClose.stdout, /【远端最新状态复验未成功】/);
  assert.doesNotMatch(badClose.stdout, /gh 账号：`ghost`/);
  const badCloseRow = JSON.parse(
    fs
      .readFileSync(path.join(cwd, '.ja', 'reviews', 'org-degrade-pr-13', 'sessions.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .at(-1)
  );
  assert.equal(badCloseRow.gh_user, null);

  // 8. Round 2 succeeding via default auth (`gh_user: null`) must NOT resurrect Round 1's `gh_user` in `jr dig` header
  let round2DefaultOk = false;
  let round2Sha = 'aaaaaaa111111111111111111111111111111111';
  const crossRoundExec = (args, { env: childEnv }) => {
    if (args[0] === '--version') return { status: 0, stdout: 'gh 2.94.0', stderr: '' };
    if (args[0] === 'auth' && args[1] === 'status') {
      return {
        status: 0,
        stdout: JSON.stringify({ hosts: { 'github.com': [{ state: 'success', active: true, login: 'olduser' }] } }),
        stderr: ''
      };
    }
    if (args[0] === 'auth' && args[1] === 'token') return { status: 0, stdout: 'tok_old\n', stderr: '' };
    if (args[0] === 'pr' && args[1] === 'view') {
      if (round2DefaultOk || childEnv.GH_TOKEN === 'tok_old') {
        return {
          status: 0,
          stdout: makeFakePrJson({ url: 'https://github.com/org/cross/pull/14', number: 14, headRefOid: round2Sha }),
          stderr: ''
        };
      }
      return { status: 1, stdout: '', stderr: '404' };
    }
    return { status: 1, stdout: '', stderr: 'unexpected' };
  };
  assert.equal(runJrCli(['pr', '14'], { cwd, env: {}, execGh: crossRoundExec }).exitCode, 0);
  const digR1 = runJrCli(['dig', 'org-cross-pr-14'], { cwd, env: {}, execGh: crossRoundExec });
  assert.match(digR1.stdout, /gh 账号：`olduser`/);
  assert.equal(runJrCli(['close', 'org-cross-pr-14'], { cwd, env: {}, execGh: crossRoundExec }).exitCode, 0);

  round2DefaultOk = true;
  round2Sha = 'bbbbbbb222222222222222222222222222222222';
  assert.equal(runJrCli(['pr', '14'], { cwd, env: {}, execGh: crossRoundExec }).exitCode, 0);
  const digR2 = runJrCli(['dig', 'org-cross-pr-14'], { cwd, env: {}, execGh: crossRoundExec });
  assert.equal(digR2.exitCode, 0);
  assert.doesNotMatch(digR2.stdout, /gh 账号：`olduser`/);
});

test('jr close blocks before writing close when unchecked - [ ] slices exist, ignores code blocks, and clarifies replay/design hints', () => {
  const cwd = makeTempDir();
  const neverGh = () => {
    throw new Error('gh must never be called');
  };

  // 1. `jr design` next-step hint explicitly mentions batch re-entry calibration
  const des = runJrCli(['design', 'big-spec'], { cwd, env: {}, execGh: neverGh });
  assert.equal(des.exitCode, 0);
  assert.match(des.stdout, /下一步命令：`jr close big-spec`（大型方案分批查证中途需校准时可重跑 `jr design big-spec`）/);

  // 2. `jr local` with unchecked `- [ ]` in `## 切片清单` blocks `jr close` WITHOUT writing `stage: close`
  assert.equal(runJrCli(['local', 'slice-gate'], { cwd, env: {}, execGh: neverGh }).exitCode, 0);
  assert.equal(runJrCli(['dig', 'slice-gate'], { cwd, env: {}, execGh: neverGh }).exitCode, 0);

  const notePath = path.join(cwd, '.ja', 'reviews', 'slice-gate', 'NOTE.md');
  const sessionsPath = path.join(cwd, '.ja', 'reviews', 'slice-gate', 'sessions.jsonl');
  fs.writeFileSync(
    notePath,
    [
      '# slice-gate',
      '',
      '## 整体方案审视',
      '```inline``` 行首内联三反引号不应吞掉后续切片检查',
      '- [ ] 这里的待办不在切片清单里，不应误报',
      '',
      '## 切片清单',
      '- [x] S1 入口校验 [Cleared]',
      '- [ ] S2 权限边界',
      '- [ ] S3 失败回滚',
      '```markdown',
      '- [ ] 代码块里的示例不应误报',
      '```',
      ''
    ].join('\n'),
    'utf8'
  );

  const blockedClose = runJrCli(['close', 'slice-gate'], { cwd, env: {}, execGh: neverGh });
  assert.equal(blockedClose.exitCode, 1);
  assert.match(blockedClose.stderr, /仍有 2 个未完成切片/);
  assert.match(blockedClose.stderr, /S2 权限边界/);
  assert.match(blockedClose.stderr, /jr dig slice-gate/);

  // Verify `stage: close` was NOT written so `jr dig` still works cleanly!
  const rowsAfterBlock = fs.readFileSync(sessionsPath, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(rowsAfterBlock.some((r) => r.stage === 'close'), false);
  assert.equal(runJrCli(['dig', 'slice-gate'], { cwd, env: {}, execGh: neverGh }).exitCode, 0);

  // Mark slices `- [x]` while keeping `- [ ]` inside fenced block and outside `## 切片清单` -> close succeeds!
  fs.writeFileSync(
    notePath,
    fs
      .readFileSync(notePath, 'utf8')
      .replace('- [ ] S2 权限边界', '- [x] S2 权限边界 [Cleared]')
      .replace('- [ ] S3 失败回滚', '- [x] S3 失败回滚 [Cleared]'),
    'utf8'
  );
  const okClose = runJrCli(['close', 'slice-gate'], { cwd, env: {}, execGh: neverGh });
  assert.equal(okClose.exitCode, 0, okClose.stderr);

  // Idempotent replay mentions exact restart command `jr local slice-gate`
  const replay = runJrCli(['close', 'slice-gate'], { cwd, env: {}, execGh: neverGh });
  assert.equal(replay.exitCode, 0);
  assert.match(replay.stdout, /请先运行 jr local slice-gate 开启新轮/);
});

test('jr comment and jr approve enforce close gate, leak/dedup checks, remote SHA/OPEN hard gate, GHES token reuse, and post-close state continuity', () => {
  const cwd = makeTempDir();
  const neverGh = () => {
    throw new Error('gh must not be called');
  };

  // Non-PR target rejected deterministically
  assert.equal(runJrCli(['local', 'loc-only'], { cwd, env: {}, execGh: neverGh }).exitCode, 0);
  assert.equal(runJrCli(['dig', 'loc-only'], { cwd, env: {}, execGh: neverGh }).exitCode, 0);
  assert.equal(runJrCli(['close', 'loc-only'], { cwd, env: {}, execGh: neverGh }).exitCode, 0);
  const badLocalComment = runJrCli(['comment', 'loc-only'], { cwd, env: {}, execGh: neverGh });
  assert.equal(badLocalComment.exitCode, 1);
  assert.match(badLocalComment.stderr, /仅远端 PR 审查支持/);

  const ghesUrl = 'https://git.corp.example/TeamA/svc/pull/21';
  const reviewId = 'git.corp.example-teama-svc-pr-21';
  const reviewDir = path.join(cwd, '.ja', 'reviews', reviewId);
  const commentPath = path.join(reviewDir, 'COMMENT.md');
  const sessionsPath = path.join(reviewDir, 'sessions.jsonl');

  let remoteSha = 'aaaaaaa111111111111111111111111111111111';
  let remoteState = 'OPEN';
  let failWriteCall = false;
  const writeCalls = [];

  const execGh = (args, { env: childEnv }) => {
    if (args[0] === '--version') return { status: 0, stdout: 'gh 2.94.0', stderr: '' };
    if (args[0] === 'auth' && args[1] === 'status') {
      return {
        status: 0,
        stdout: JSON.stringify({
          hosts: { 'git.corp.example': [{ state: 'success', active: true, login: 'corpbot' }] }
        }),
        stderr: ''
      };
    }
    if (args[0] === 'auth' && args[1] === 'token') {
      return { status: 0, stdout: 'secret_ent_tok\n', stderr: '' };
    }
    if (args[0] === 'pr' && args[1] === 'view') {
      if (childEnv.GH_ENTERPRISE_TOKEN === 'secret_ent_tok' && childEnv.GITHUB_ENTERPRISE_TOKEN === undefined) {
        return {
          status: 0,
          stdout: makeFakePrJson({
            url: ghesUrl,
            number: 21,
            state: remoteState,
            headRefOid: remoteSha
          }),
          stderr: ''
        };
      }
      return { status: 1, stdout: '', stderr: '404' };
    }
    if (args[0] === 'pr' && (args[1] === 'comment' || args[1] === 'review')) {
      writeCalls.push({
        args,
        entTok: childEnv.GH_ENTERPRISE_TOKEN,
        githubEntTok: childEnv.GITHUB_ENTERPRISE_TOKEN
      });
      if (failWriteCall) {
        return { status: 1, stdout: '', stderr: 'Can not approve your own pull request' };
      }
      if (args[1] === 'comment') {
        return {
          status: 0,
          stdout: 'https://git.corp.example/TeamA/svc/pull/21#issuecomment-777\n',
          stderr: ''
        };
      }
      return { status: 0, stdout: '', stderr: '' };
    }
    return { status: 1, stdout: '', stderr: 'unexpected' };
  };

  // Start PR and dig, but before close -> comment/approve blocked
  assert.equal(runJrCli(['pr', ghesUrl], { cwd, env: { GITHUB_ENTERPRISE_TOKEN: 'dirty' }, execGh }).exitCode, 0);
  assert.equal(runJrCli(['dig', reviewId], { cwd, env: {}, execGh }).exitCode, 0);
  const preCloseApprove = runJrCli(['approve', reviewId], { cwd, env: {}, execGh });
  assert.equal(preCloseApprove.exitCode, 1);
  assert.match(preCloseApprove.stderr, /尚未执行 `jr close/);

  // Close PR -> header discloses COMMENT.md path and jr-close-pr.md discloses jr comment / jr approve
  const closeRes = runJrCli(['close', reviewId], { cwd, env: {}, execGh });
  assert.equal(closeRes.exitCode, 0);
  assert.match(closeRes.stdout, /评论草稿：.*COMMENT\.md/);
  assert.match(closeRes.stdout, /jr comment <评审标识>/);
  assert.match(closeRes.stdout, /jr approve <评审标识>/);

  // Local fail-fast checks on COMMENT.md (zero gh calls)
  assert.equal(runJrCli(['comment', reviewId], { cwd, env: {}, execGh: neverGh }).exitCode, 1);
  fs.writeFileSync(commentPath, '   \n', 'utf8');
  assert.equal(runJrCli(['comment', reviewId], { cwd, env: {}, execGh: neverGh }).exitCode, 1);
  fs.writeFileSync(commentPath, '无须对外评论。\n', 'utf8');
  assert.equal(runJrCli(['comment', reviewId], { cwd, env: {}, execGh: neverGh }).exitCode, 1);

  fs.writeFileSync(commentPath, '见 C:\\Users\\Maple\\secret.txt 问题。\n', 'utf8');
  const leakWin = runJrCli(['comment', reviewId], { cwd, env: {}, execGh: neverGh });
  assert.equal(leakWin.exitCode, 1);
  assert.match(leakWin.stderr, /疑似本机绝对路径或私有目录片段/);

  // Chinese punctuation prefix without spaces still catches `.ja/reviews/` and `/Users/` leaks
  fs.writeFileSync(commentPath, '详见：.ja/reviews/org-repo-pr-1/NOTE.md\n', 'utf8');
  const leakJa = runJrCli(['comment', reviewId], { cwd, env: {}, execGh: neverGh });
  assert.equal(leakJa.exitCode, 1);
  assert.match(leakJa.stderr, /\.ja\/reviews\//);

  fs.writeFileSync(commentPath, '详见：/Users/alice/work/secret.md\n', 'utf8');
  const leakMac = runJrCli(['comment', reviewId], { cwd, env: {}, execGh: neverGh });
  assert.equal(leakMac.exitCode, 1);
  assert.match(leakMac.stderr, /\/Users\/alice\/work\/secret\.md/);

  // Legitimate code review references (Docker mounts, route strings, public `.cache/`) must NOT be false-blocked
  fs.writeFileSync(
    commentPath,
    '在 `docker-compose.yml` 中 `app:/workspace/src`、`GET:/users/profile`、`node_modules/.cache/vite` 与 `/home/dashboard/settings` 均缺少校验。\n',
    'utf8'
  );
  remoteSha = 'bbbbbbb222222222222222222222222222222222';
  const movedComment = runJrCli(['comment', reviewId], { cwd, env: {}, execGh });
  assert.equal(movedComment.exitCode, 1);
  assert.match(movedComment.stderr, /不一致，已阻止执行 `jr comment`/);
  const movedApprove = runJrCli(['approve', reviewId], { cwd, env: {}, execGh });
  assert.equal(movedApprove.exitCode, 1);
  assert.match(movedApprove.stderr, /不一致，已阻止执行 `jr approve`/);
  assert.equal(writeCalls.length, 0);

  // Write normal clean comment for subsequent publish tests
  fs.writeFileSync(commentPath, '`src/api.ts:42`\n\n长度单位不一致，建议改为按码点计数。\n', 'utf8');

  // Non-OPEN state hard-blocks even when SHA matches
  remoteSha = 'aaaaaaa111111111111111111111111111111111';
  remoteState = 'MERGED';
  const mergedApprove = runJrCli(['approve', reviewId], { cwd, env: {}, execGh });
  assert.equal(mergedApprove.exitCode, 1);
  assert.match(mergedApprove.stderr, /非 OPEN/);
  assert.equal(writeCalls.length, 0);

  // Restore OPEN + matching SHA -> `jr comment` publishes via `--body-file` with GHES token!
  remoteState = 'OPEN';
  const okComment = runJrCli(['comment', reviewId], {
    cwd,
    env: { GITHUB_ENTERPRISE_TOKEN: 'dirty' },
    execGh
  });
  assert.equal(okComment.exitCode, 0, okComment.stderr);
  assert.match(okComment.stdout, /已发布评论到 TeamA\/svc#21/);
  assert.match(okComment.stdout, /issuecomment-777/);
  assert.equal(writeCalls.length, 1);
  assert.deepEqual(writeCalls[0].args, [
    'pr',
    'comment',
    '21',
    '-R',
    'git.corp.example/TeamA/svc',
    '--body-file',
    commentPath
  ]);
  assert.equal(writeCalls[0].entTok, 'secret_ent_tok');
  assert.equal(writeCalls[0].githubEntTok, undefined);

  // Verify token NEVER leaked into sessions.jsonl
  const rawSessions = fs.readFileSync(sessionsPath, 'utf8');
  assert.doesNotMatch(rawSessions, /secret_ent_tok/);

  // Duplicate identical comment on same SHA blocked without calling gh
  const dupComment = runJrCli(['comment', reviewId], { cwd, env: {}, execGh: neverGh });
  assert.equal(dupComment.exitCode, 1);
  assert.match(dupComment.stderr, /已阻止重复发布/);
  assert.match(dupComment.stderr, /issuecomment-777/);

  // Write failure on `jr approve` returns exitCode=2 and does NOT log `stage: approve`
  failWriteCall = true;
  const failApprove = runJrCli(['approve', reviewId], { cwd, env: {}, execGh });
  assert.equal(failApprove.exitCode, 2);
  assert.match(failApprove.stderr, /Can not approve your own pull request/);

  // Retry approve when remote succeeds -> exitCode=0, then duplicate approve blocked
  failWriteCall = false;
  const okApprove = runJrCli(['approve', reviewId], { cwd, env: {}, execGh });
  assert.equal(okApprove.exitCode, 0, okApprove.stderr);
  assert.match(okApprove.stdout, /已 approve TeamA\/svc#21/);

  const dupApprove = runJrCli(['approve', reviewId], { cwd, env: {}, execGh: neverGh });
  assert.equal(dupApprove.exitCode, 1);
  assert.match(dupApprove.stderr, /已阻止重复批准/);

  // Post-publish continuity:
  // 1) `jr close` STILL replays idempotently with zero gh calls!
  const closeReplay = runJrCli(['close', reviewId], { cwd, env: {}, execGh: neverGh });
  assert.equal(closeReplay.exitCode, 0);
  assert.match(closeReplay.stdout, /【幂等重放/);
  assert.match(closeReplay.stdout, /评论草稿：.*COMMENT\.md/);

  // 2) `jr list` displays `已收尾 (approve)` rather than `进行中`
  const listRes = runJrCli(['list'], { cwd, env: {}, execGh: neverGh });
  assert.match(listRes.stdout, /已收尾 \(approve\)/);

  // 3) `jr pr` with unchanged SHA still short-circuits AND preserves COMMENT.md
  const noChangePr = runJrCli(['pr', ghesUrl], { cwd, env: {}, execGh });
  assert.equal(noChangePr.exitCode, 0);
  assert.match(noChangePr.stdout, /【无新提交】/);
  assert.equal(fs.existsSync(commentPath), true);

  // 4) Remote pushes new SHA -> `jr pr` enters State C delta AND removes stale COMMENT.md; mid-round approve rejected!
  remoteSha = 'ccccccc333333333333333333333333333333333';
  const deltaPr = runJrCli(['pr', ghesUrl], { cwd, env: {}, execGh });
  assert.equal(deltaPr.exitCode, 0);
  assert.match(deltaPr.stdout, /# 增量复核：整体方案演进与增量切片建图/);
  assert.equal(fs.existsSync(commentPath), false);

  const midRoundApprove = runJrCli(['approve', reviewId], { cwd, env: {}, execGh: neverGh });
  assert.equal(midRoundApprove.exitCode, 1);
  assert.match(midRoundApprove.stderr, /未结清的新一轮审查/);

  // 5) Write operations MUST NOT silently fall back to another GitHub account when bound account fails;
  //    lowercase mixed-case token env vars on Windows are also cleaned properly
  let authStatusHitOnWrite = false;
  let workAccountExpired = false;
  const noSwitchWriteExec = (args, { env: childEnv }) => {
    if (args[0] === '--version') return { status: 0, stdout: 'gh 2.94.0', stderr: '' };
    if (args[0] === 'auth' && args[1] === 'status') {
      if (workAccountExpired) authStatusHitOnWrite = true;
      return {
        status: 0,
        stdout: JSON.stringify({
          hosts: {
            'github.com': [
              { state: 'success', active: true, login: 'work-user' },
              { state: 'success', active: false, login: 'personal-user' }
            ]
          }
        }),
        stderr: ''
      };
    }
    if (args[0] === 'auth' && args[1] === 'token') {
      const u = args[args.indexOf('--user') + 1];
      if (u === 'work-user' && workAccountExpired) {
        return { status: 1, stdout: '', stderr: 'token expired' };
      }
      return { status: 0, stdout: `tok_${u}\n`, stderr: '' };
    }
    if (args[0] === 'pr' && args[1] === 'view') {
      if (childEnv.GH_TOKEN === 'tok_work-user' || childEnv.GH_TOKEN === 'tok_personal-user') {
        assert.equal(childEnv.github_token, undefined);
        return {
          status: 0,
          stdout: makeFakePrJson({ url: 'https://github.com/org/pub/pull/30', number: 30 }),
          stderr: ''
        };
      }
      return { status: 1, stdout: '', stderr: '404' };
    }
    return { status: 1, stdout: '', stderr: 'should never reach write with wrong account' };
  };
  assert.equal(
    runJrCli(['pr', 'https://github.com/org/pub/pull/30'], {
      cwd,
      env: { github_token: 'lowercase_stale' },
      execGh: noSwitchWriteExec
    }).exitCode,
    0
  );
  assert.equal(runJrCli(['dig', 'org-pub-pr-30'], { cwd, env: {}, execGh: noSwitchWriteExec }).exitCode, 0);
  assert.equal(runJrCli(['close', 'org-pub-pr-30'], { cwd, env: {}, execGh: noSwitchWriteExec }).exitCode, 0);

  workAccountExpired = true;
  const blockedSwitch = runJrCli(['approve', 'org-pub-pr-30'], {
    cwd,
    env: { github_token: 'lowercase_stale' },
    execGh: noSwitchWriteExec
  });
  assert.equal(blockedSwitch.exitCode, 2);
  assert.equal(authStatusHitOnWrite, false);
  assert.match(blockedSwitch.stderr, /已禁止自动切换账号/);
});
