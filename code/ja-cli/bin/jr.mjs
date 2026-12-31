#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  toLocalDateString,
  isValidDirName,
  statSizeOrNull,
  extractContextTokens,
  detectSessionFromEnv,
  resolveManualSession,
  readSessionsJsonl,
  appendSessionJsonl,
  formatDaysSince,
  evaluateReanchor
} from '../lib/session.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROMPTS_DIR = path.resolve(__dirname, '..', 'prompts');
const SKILL_MD_PATH = path.resolve(__dirname, '..', '..', '..', 'skills', 'jr', 'SKILL.md');

const PR_JSON_FIELDS =
  'number,title,state,isDraft,url,baseRefName,baseRefOid,headRefName,headRefOid,updatedAt,additions,deletions,changedFiles';

function formatPrSizeLine(prData) {
  if (
    typeof prData?.changedFiles === 'number' &&
    typeof prData?.additions === 'number' &&
    typeof prData?.deletions === 'number'
  ) {
    return `- 改动规模：${prData.changedFiles} 文件（+${prData.additions} / -${prData.deletions}）`;
  }
  return null;
}

function readPrompt(name) {
  return fs.readFileSync(path.join(PROMPTS_DIR, name), 'utf8').trimEnd();
}

function defaultExecGh(args, { cwd, env, timeoutMs = 10000 }) {
  const ghBin = env.JR_GH_BIN?.trim() || 'gh';
  const isJsScript = /\.(m?js|cjs)$/i.test(ghBin);
  const cmd = isJsScript ? process.execPath : ghBin;
  const finalArgs = isJsScript ? [ghBin, ...args] : args;
  const res = spawnSync(cmd, finalArgs, {
    cwd,
    env,
    timeout: timeoutMs,
    encoding: 'utf8',
    windowsHide: true
  });
  return {
    status: res.status,
    stdout: res.stdout ?? '',
    stderr: res.stderr ?? '',
    error: res.error ?? null
  };
}

function parseSubcommandFlags(tokens, allowedFlags, booleanFlags = new Set()) {
  const flags = {};
  const positionals = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i];
    if (tok.startsWith('--')) {
      const eqIdx = tok.indexOf('=');
      let key;
      let val;
      if (eqIdx >= 0) {
        key = tok.slice(2, eqIdx);
        val = tok.slice(eqIdx + 1);
      } else {
        key = tok.slice(2);
      }
      if (booleanFlags.has(key)) {
        if (eqIdx >= 0) {
          return { error: `参数 "--${key}" 不接受取值。` };
        }
        flags[key] = true;
        continue;
      }
      if (!allowedFlags.has(key)) {
        return { error: `不支持的参数 "--${key}"。` };
      }
      if (eqIdx < 0) {
        if (i + 1 >= tokens.length || tokens[i + 1].startsWith('--')) {
          return { error: `参数 "--${key}" 缺少取值。` };
        }
        val = tokens[i + 1];
        i += 1;
      }
      if (!val || !val.trim()) {
        return { error: `参数 "--${key}" 取值不能为空。` };
      }
      flags[key] = val.trim();
    } else if (tok.startsWith('-') && tok !== '-') {
      return { error: `不支持的短参数 "${tok}"。` };
    } else {
      positionals.push(tok);
    }
  }
  return { flags, positionals };
}

function parseRepoFlag(rawRepo) {
  const trimmed = rawRepo.trim().replace(/^\/+|\/+$/g, '');
  const parts = trimmed.split('/');
  if (parts.length === 2 && parts[0] && parts[1]) {
    if (!/^[A-Za-z0-9_.-]+$/.test(parts[0]) || !/^[A-Za-z0-9_.-]+$/.test(parts[1])) {
      return { error: `无效的 --repo 格式 "${rawRepo}"，应为 <owner/repo> 或 <host/owner/repo>。` };
    }
    return { host: null, repo: `${parts[0]}/${parts[1]}` };
  }
  if (parts.length === 3 && parts[0] && parts[1] && parts[2]) {
    if (
      !/^[A-Za-z0-9_.:-]+$/.test(parts[0]) ||
      !/^[A-Za-z0-9_.-]+$/.test(parts[1]) ||
      !/^[A-Za-z0-9_.-]+$/.test(parts[2])
    ) {
      return { error: `无效的 --repo 格式 "${rawRepo}"，应为 <owner/repo> 或 <host/owner/repo>。` };
    }
    return { host: parts[0].toLowerCase(), repo: `${parts[1]}/${parts[2]}` };
  }
  return { error: `无效的 --repo 格式 "${rawRepo}"，应为 <owner/repo> 或 <host/owner/repo>。` };
}

export function buildPrReviewId(host, owner, repoName, number) {
  const normHost = (host || 'github.com').toLowerCase();
  const base =
    normHost === 'github.com'
      ? `${owner}-${repoName}-pr-${number}`
      : `${normHost}-${owner}-${repoName}-pr-${number}`;
  const cleaned = base
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/\.{2,}/g, '.')
    .replace(/-{2,}/g, '-')
    .replace(/^[.-]+|[.-]+$/g, '');
  return cleaned;
}

export function parsePrTarget(rawTarget, rawRepoFlag) {
  const trimmed = (rawTarget ?? '').trim();
  if (!trimmed) {
    return { error: '缺少 PR 目标参数（编号、`owner/repo#编号` 或 PR URL）。' };
  }

  let repoOpt = null;
  if (rawRepoFlag) {
    repoOpt = parseRepoFlag(rawRepoFlag);
    if (repoOpt.error) return { error: repoOpt.error };
  }

  if (/^https?:\/\//i.test(trimmed)) {
    let parsedUrl;
    try {
      parsedUrl = new URL(trimmed);
    } catch {
      return { error: `无效的 PR 链接 "${trimmed}"。` };
    }
    const m = parsedUrl.pathname.match(/^\/([^/]+)\/([^/]+)\/pull\/(\d+)(?:\/.*)?$/i);
    if (!m) {
      return { error: `PR 链接 "${trimmed}" 不是有效的 Pull Request 地址（需含 /<owner>/<repo>/pull/<number>）。` };
    }
    const host = parsedUrl.hostname.toLowerCase();
    const owner = m[1];
    const repoName = m[2];
    const repo = `${owner}/${repoName}`;
    const number = Number(m[3]);
    if (!Number.isInteger(number) || number <= 0) {
      return { error: `无效的 PR 编号 "${m[3]}"。` };
    }
    if (repoOpt) {
      if (repoOpt.repo.toLowerCase() !== repo.toLowerCase()) {
        return { error: `PR 链接中的仓库 "${repo}" 与 --repo "${repoOpt.repo}" 不一致。` };
      }
      if (repoOpt.host && repoOpt.host.toLowerCase() !== host) {
        return { error: `PR 链接中的域名 "${host}" 与 --repo 域名 "${repoOpt.host}" 不一致。` };
      }
    }
    return {
      isUrl: true,
      canonicalUrl: `${parsedUrl.protocol}//${parsedUrl.host}/${owner}/${repoName}/pull/${number}`,
      host,
      repo,
      owner,
      repoName,
      number
    };
  }

  const repoRefMatch = trimmed.match(/^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)#(\d+)$/);
  if (repoRefMatch) {
    const owner = repoRefMatch[1];
    const repoName = repoRefMatch[2];
    const repo = `${owner}/${repoName}`;
    const number = Number(repoRefMatch[3]);
    if (!Number.isInteger(number) || number <= 0) {
      return { error: `无效的 PR 编号 "${repoRefMatch[3]}"。` };
    }
    if (repoOpt && repoOpt.repo.toLowerCase() !== repo.toLowerCase()) {
      return { error: `目标中的仓库 "${repo}" 与 --repo "${repoOpt.repo}" 不一致。` };
    }
    const host = repoOpt?.host || 'github.com';
    return {
      isUrl: false,
      host,
      repo,
      owner,
      repoName,
      number
    };
  }

  const numMatch = trimmed.match(/^#?(\d+)$/);
  if (numMatch) {
    const number = Number(numMatch[1]);
    if (!Number.isInteger(number) || number <= 0) {
      return { error: `无效的 PR 编号 "${numMatch[1]}"。` };
    }
    const host = repoOpt?.host || 'github.com';
    const repo = repoOpt?.repo || null;
    const [owner, repoName] = repo ? repo.split('/') : [null, null];
    return {
      isUrl: false,
      host,
      repo,
      owner,
      repoName,
      number
    };
  }

  return {
    error: `无效的 PR 目标 "${trimmed}"。支持格式：<编号>、#<编号>、<owner/repo>#<编号> 或完整 PR URL。`
  };
}

function classifyGhError(res) {
  const errCode = res.error?.code || '';
  const combined = `${res.stderr || ''}\n${res.error?.message || ''}`;
  if (
    errCode === 'ETIMEDOUT' ||
    /timed?\s*out|ETIMEDOUT|ECONNREFUSED|ENOTFOUND|ECONNRESET|EAI_AGAIN|dial tcp|TLS handshake|network is unreachable|connection refused/i.test(
      combined
    )
  ) {
    return 'network';
  }
  if (
    /not a git repository|could not determine base repository|no git remotes found/i.test(combined)
  ) {
    return 'no_repo_context';
  }
  return 'auth_or_not_found';
}

function summarizeStderr(res) {
  const raw = (res.stderr || res.error?.message || '未知错误').trim();
  const oneLine = raw.split(/\r?\n/).map((s) => s.trim()).filter(Boolean).slice(0, 2).join(' | ');
  return oneLine || '未知错误';
}

function ghTokenEnvName(host) {
  const norm = (host || 'github.com').toLowerCase();
  if (norm === 'github.com' || norm === 'github.localhost' || norm.endsWith('.ghe.com')) {
    return { primary: 'GH_TOKEN', secondary: 'GITHUB_TOKEN' };
  }
  return { primary: 'GH_ENTERPRISE_TOKEN', secondary: 'GITHUB_ENTERPRISE_TOKEN' };
}

function formatPositionalError(positionals, usageLine, extraHint = '') {
  const extraPrefix =
    positionals.length > 1
      ? `错误：收到多余位置参数 ${positionals.slice(1).map((x) => `"${x}"`).join('、')}（仅接受 1 个目标参数，请勿透传说明文字或其他 /skill 词）。\n`
      : '';
  const suffix = extraHint ? `\n${extraHint}` : '';
  return `${extraPrefix}${usageLine}${suffix}\n`;
}

function buildGhTokenEnv(env, host, token) {
  if (typeof token !== 'string' || token.length === 0) return env;
  const { primary, secondary } = ghTokenEnvName(host);
  const nextEnv = {};
  for (const [k, v] of Object.entries(env)) {
    const upper = k.toUpperCase();
    if (upper === primary || upper === secondary) continue;
    nextEnv[k] = v;
  }
  nextEnv[primary] = token;
  return nextEnv;
}

function resolvePrViaGh({
  parsed,
  explicitGhUser,
  savedGhUser,
  allowFallback = true,
  cwd,
  env,
  execGh
}) {
  const verRes = execGh(['--version'], { cwd, env, timeoutMs: 5000 });
  if (verRes.error || verRes.status !== 0) {
    return {
      error: `错误：本机未检测到可用的 gh CLI（${summarizeStderr(verRes)}），无法执行 PR 审查。请中止并告知用户。`,
      exitCode: 2
    };
  }

  const host = parsed.host || 'github.com';
  const buildViewArgs = () => {
    if (parsed.isUrl) {
      return ['pr', 'view', parsed.canonicalUrl, '--json', PR_JSON_FIELDS];
    }
    if (parsed.repo) {
      const repoSpec = host !== 'github.com' ? `${host}/${parsed.repo}` : parsed.repo;
      return ['pr', 'view', String(parsed.number), '-R', repoSpec, '--json', PR_JSON_FIELDS];
    }
    return ['pr', 'view', String(parsed.number), '--json', PR_JSON_FIELDS];
  };

  const runViewWithToken = (tokenOrNull) => {
    const childEnv = buildGhTokenEnv(env, host, tokenOrNull);
    const res = execGh(buildViewArgs(), { cwd, env: childEnv, timeoutMs: 10000 });
    if (res.error || res.status !== 0) {
      return { ok: false, kind: classifyGhError(res), summary: summarizeStderr(res) };
    }
    try {
      const data = JSON.parse(res.stdout);
      if (!data || typeof data !== 'object' || !data.headRefOid || !data.url) {
        return { ok: false, kind: 'auth_or_not_found', summary: 'gh pr view 返回字段不完整' };
      }
      return { ok: true, data };
    } catch {
      return { ok: false, kind: 'auth_or_not_found', summary: 'gh pr view 返回了无效 JSON' };
    }
  };

  const fetchUserToken = (login) => {
    const res = execGh(['auth', 'token', '--hostname', host, '--user', login], {
      cwd,
      env,
      timeoutMs: 5000
    });
    if (res.error || res.status !== 0) {
      return { ok: false, summary: summarizeStderr(res) };
    }
    const token = res.stdout.trim();
    if (!token) {
      return { ok: false, summary: `账号 ${login} 返回了空 Token` };
    }
    return { ok: true, token };
  };

  const formatFatalAbort = (kind, summary, triedList) => {
    if (kind === 'no_repo_context') {
      return `错误：当前目录不是 Git 仓库或无法确定远端仓库（${summary}）。请附加 --repo <owner/repo> 或传入完整 PR URL 后重试。`;
    }
    if (kind === 'network') {
      return `错误：访问 GitHub (${host}) 网络连接或超时失败（${summary}）。请中止评审并告知用户检查网络或代理设置。`;
    }
    const triedText = triedList.length > 0 ? triedList.join('、') : '无可用已登录账号';
    return `错误：无法通过 gh 读取该 PR（已尝试：${triedText}；最后原因：${summary}）。请中止评审并告知用户确认仓库权限或登录对应 GitHub 账号。`;
  };

  const fatalResult = (kind, summary, triedList) => ({
    error: formatFatalAbort(kind, summary, triedList),
    exitCode: kind === 'no_repo_context' ? 1 : 2
  });

  // Explicit `--gh-user <login>`: honor strict caller intent without silently switching accounts
  if (explicitGhUser) {
    const tokRes = fetchUserToken(explicitGhUser);
    if (!tokRes.ok) {
      return {
        error: `错误：无法获取指定 GitHub 账号 "${explicitGhUser}" (${host}) 的凭证（${tokRes.summary}）。请检查该账号是否已通过 gh auth login 登录，或去掉 --gh-user 自动尝试本机其他账号。`,
        exitCode: 2
      };
    }
    const viewRes = runViewWithToken(tokRes.token);
    if (!viewRes.ok) {
      if (viewRes.kind === 'no_repo_context' || viewRes.kind === 'network') {
        return fatalResult(viewRes.kind, viewRes.summary, [explicitGhUser]);
      }
      return {
        error: `错误：使用指定 GitHub 账号 "${explicitGhUser}" 读取 PR 失败（${viewRes.summary}）。去掉 --gh-user 参数可自动尝试本机其他已登录账号，或请告知用户确认权限。`,
        exitCode: 2
      };
    }
    return { data: viewRes.data, matchedGhUser: explicitGhUser, matchedToken: tokRes.token };
  }

  const tried = [];
  let lastSummary = '';

  // Fast path 1: try cached savedGhUser when repo/id was deterministically known
  if (savedGhUser) {
    const tokRes = fetchUserToken(savedGhUser);
    if (tokRes.ok) {
      tried.push(savedGhUser);
      const viewRes = runViewWithToken(tokRes.token);
      if (viewRes.ok) {
        return { data: viewRes.data, matchedGhUser: savedGhUser, matchedToken: tokRes.token };
      }
      if (viewRes.kind === 'no_repo_context' || viewRes.kind === 'network') {
        return fatalResult(viewRes.kind, viewRes.summary, tried);
      }
      lastSummary = viewRes.summary;
    }
  } else {
    // Fast path 2: try default ambient gh environment once (zero auth status / zero gh api user overhead)
    tried.push('默认凭证');
    const viewRes = runViewWithToken(null);
    if (viewRes.ok) {
      return { data: viewRes.data, matchedGhUser: null, matchedToken: null };
    }
    if (viewRes.kind === 'no_repo_context' || viewRes.kind === 'network') {
      return fatalResult(viewRes.kind, viewRes.summary, tried);
    }
    lastSummary = viewRes.summary;
  }

  if (!allowFallback) {
    const acctLabel = savedGhUser ? `绑定账号 "${savedGhUser}"` : '默认凭证';
    return {
      error: `错误：使用${acctLabel}校验远端 PR 失败（${lastSummary || '凭证不可用'}）。为避免误用其他账号对外写入，已禁止自动切换账号；请重新登录后重试，或显式附加 --gh-user <账号>。`,
      exitCode: 2
    };
  }

  // Fallback: query `gh auth status --json hosts` and poll remaining valid keyring accounts
  const statusRes = execGh(['auth', 'status', '--json', 'hosts'], {
    cwd,
    env,
    timeoutMs: 8000
  });
  let hostAccounts = [];
  if (!statusRes.error && statusRes.stdout.trim()) {
    try {
      const parsedStatus = JSON.parse(statusRes.stdout);
      const hostsMap = parsedStatus?.hosts;
      if (hostsMap && typeof hostsMap === 'object') {
        const matchedKey = Object.keys(hostsMap).find((k) => k.toLowerCase() === host);
        if (matchedKey && Array.isArray(hostsMap[matchedKey])) {
          hostAccounts = hostsMap[matchedKey];
        }
      }
    } catch {
      // Fall through to abort with lastSummary
    }
  }

  const validLogins = [];
  const seen = new Set(savedGhUser ? [savedGhUser] : []);
  const orderedEntries = [
    ...hostAccounts.filter((e) => e?.active),
    ...hostAccounts.filter((e) => !e?.active)
  ];
  for (const entry of orderedEntries) {
    if (entry?.state === 'success' && typeof entry.login === 'string') {
      const login = entry.login.trim();
      if (login && !seen.has(login)) {
        seen.add(login);
        validLogins.push(login);
      }
    }
  }

  for (const login of validLogins) {
    const tokRes = fetchUserToken(login);
    if (!tokRes.ok) {
      tried.push(`${login}(无token)`);
      lastSummary = tokRes.summary;
      continue;
    }
    tried.push(login);
    const viewRes = runViewWithToken(tokRes.token);
    if (viewRes.ok) {
      return { data: viewRes.data, matchedGhUser: login, matchedToken: tokRes.token };
    }
    if (viewRes.kind === 'no_repo_context' || viewRes.kind === 'network') {
      return fatalResult(viewRes.kind, viewRes.summary, tried);
    }
    lastSummary = viewRes.summary;
  }

  return fatalResult('auth_or_not_found', lastSummary || summarizeStderr(statusRes), tried);
}

function extractCanonicalPrIdentity(prData, fallbackHost) {
  let host = (fallbackHost || 'github.com').toLowerCase();
  let owner = null;
  let repoName = null;
  let number = Number(prData.number);
  try {
    const u = new URL(prData.url);
    host = u.hostname.toLowerCase();
    const m = u.pathname.match(/^\/([^/]+)\/([^/]+)\/pull\/(\d+)/i);
    if (m) {
      owner = m[1];
      repoName = m[2];
      number = Number(m[3]);
    }
  } catch {
    // Keep fallback if URL malformed
  }
  if (!owner || !repoName || !Number.isInteger(number)) {
    return null;
  }
  const reviewId = buildPrReviewId(host, owner, repoName, number);
  if (!isValidDirName(reviewId)) return null;
  return {
    reviewId,
    host,
    repo: `${owner}/${repoName}`,
    owner,
    repoName,
    number
  };
}

const POST_CLOSE_STAGES = new Set(['comment', 'approve']);

function removeStaleCommentFile(reviewDir) {
  const commentPath = path.join(reviewDir, 'COMMENT.md');
  try {
    if (fs.existsSync(commentPath)) {
      fs.rmSync(commentPath, { force: true });
    }
  } catch {
    // Ignore cleanup errors
  }
}

export function detectCommentLeak(body) {
  if (!body) return null;
  const patterns = [
    /(?:^|[^A-Za-z0-9_])([A-Za-z]:[\\/](?:Users|Workspace|Cache)[\\/][^\s`"')\]>]+)/i,
    /(?:^|[^A-Za-z0-9_/:])(\/Users\/[^\s/]+\/[^\s`"')\]>]+)/,
    /(?:^|[^A-Za-z0-9_.-])(\.ja[\\/](?:reviews|notes|memory)[\\/][^\s`"')\]>]*)/i
  ];
  for (const re of patterns) {
    const m = re.exec(body);
    if (m) return m[1];
  }
  return null;
}

function splitRounds(rows) {
  let lastCloseIdx = -1;
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    if (rows[i].stage === 'close') {
      lastCloseIdx = i;
      break;
    }
  }
  const tail = rows.slice(lastCloseIdx + 1);
  const postCloseRows = [];
  let openStart = 0;
  while (openStart < tail.length && POST_CLOSE_STAGES.has(tail[openStart].stage)) {
    postCloseRows.push(tail[openStart]);
    openStart += 1;
  }
  return {
    lastCloseIdx,
    prevCloseRow: lastCloseIdx >= 0 ? rows[lastCloseIdx] : null,
    postCloseRows,
    currentRoundRows: tail.slice(openStart)
  };
}

function inheritSessionFromCurrentRound(currentRoundRows) {
  for (let i = currentRoundRows.length - 1; i >= 0; i -= 1) {
    const row = currentRoundRows[i];
    if (row.stage === 'map' || row.stage === 'probe' || row.stage === 'resume') {
      if (!row.id && !row.path) return null;
      return {
        host: row.host ?? null,
        id: row.id ?? null,
        path: row.path ?? null
      };
    }
  }
  return null;
}

function buildCodeNoteSkeleton({ reviewId, targetType, today, baselineText }) {
  return [
    `# ${reviewId}`,
    '',
    `- 类型：${targetType}`,
    `- 更新：${today}`,
    `- 基准：${baselineText}`,
    '- 会话：[sessions.jsonl](./sessions.jsonl)',
    '',
    '## 整体方案审视',
    '',
    '## 切片清单',
    ''
  ].join('\n');
}

function buildDesignNoteSkeleton({ reviewId, today }) {
  return [
    `# ${reviewId}`,
    '',
    '- 类型：design',
    `- 更新：${today}`,
    '- 对象：（填入方案文件路径、讨论范围或远端链接）',
    '- 会话：[sessions.jsonl](./sessions.jsonl)',
    '',
    '## 整体方案审视',
    '',
    '## 一手实证与场景压测',
    '',
    '## 替代形态与取舍记录',
    ''
  ].join('\n');
}

export function findUncheckedSlices(noteText) {
  if (!noteText) return [];
  const unchecked = [];
  let inFence = false;
  let fenceChar = '';
  let fenceLen = 0;
  let inSlicesSection = false;
  for (const line of noteText.split(/\r?\n/)) {
    if (!inFence) {
      const openMatch = /^\s*(`{3,}|~{3,})/.exec(line);
      if (openMatch && !(openMatch[1][0] === '`' && line.slice(openMatch[0].length).includes('`'))) {
        inFence = true;
        fenceChar = openMatch[1][0];
        fenceLen = openMatch[1].length;
        continue;
      }
    } else {
      const closeRe = fenceChar === '`' ? /^\s*(`{3,})\s*$/ : /^\s*(~{3,})\s*$/;
      const closeMatch = closeRe.exec(line);
      if (closeMatch && closeMatch[1].length >= fenceLen) {
        inFence = false;
        fenceChar = '';
        fenceLen = 0;
      }
      continue;
    }
    const heading = /^(#{1,6})\s+(.+?)\s*$/.exec(line);
    if (heading) {
      if (heading[1] === '##' && heading[2].trim() === '切片清单') {
        inSlicesSection = true;
      } else if (heading[1].length <= 2) {
        inSlicesSection = false;
      }
      continue;
    }
    if (!inSlicesSection) continue;
    const m = /^\s*-\s*\[\s\]\s*(.*)$/.exec(line);
    if (m) {
      const label = m[1].trim().slice(0, 60) || '(未命名切片)';
      unchecked.push(label);
    }
  }
  return unchecked;
}

function listExistingReviews(reviewsRoot) {
  if (!fs.existsSync(reviewsRoot)) return [];
  let entries;
  try {
    entries = fs.readdirSync(reviewsRoot, { withFileTypes: true });
  } catch {
    return [];
  }
  const items = [];
  for (const d of entries) {
    if (!d.isDirectory()) continue;
    const dirPath = path.join(reviewsRoot, d.name);
    const notePath = path.join(dirPath, 'NOTE.md');
    const sessionsPath = path.join(dirPath, 'sessions.jsonl');
    if (!fs.existsSync(notePath) && !fs.existsSync(sessionsPath)) continue;
    const rows = readSessionsJsonl(sessionsPath);
    const firstTyped = rows.find((r) => r.target_type);
    const lastRow = rows.length > 0 ? rows[rows.length - 1] : null;
    const targetType = firstTyped?.target_type ?? lastRow?.target_type ?? 'unknown';
    const stage = lastRow?.stage ?? 'unknown';
    const ts = lastRow?.ts ?? '';
    const latestPrRow = [...rows].reverse().find((r) => r.pr_url);
    items.push({
      id: d.name,
      targetType,
      stage,
      ts,
      prUrl: latestPrRow?.pr_url ?? null,
      reviewedSha: [...rows].reverse().find((r) => r.reviewed_sha)?.reviewed_sha ?? null
    });
  }
  items.sort((a, b) => (b.ts || '').localeCompare(a.ts || ''));
  return items;
}

function formatExistingReviewsHint(reviewsRoot) {
  const items = listExistingReviews(reviewsRoot);
  if (items.length === 0) {
    return '当前 `.ja/reviews/` 下尚无审查记录，请先运行 `jr pr <PR>`、`jr local <目录名>` 或 `jr design <目录名>`。';
  }
  return `当前已有评审标识：${items.map((x) => `${x.id}(${x.targetType})`).join('、')}。`;
}

function formatGhCommandHint(matchedGhUser, host) {
  if (!matchedGhUser) return null;
  const { primary: tokenEnv } = ghTokenEnvName(host);
  const hostArg = host && host !== 'github.com' ? ` --hostname ${host}` : '';
  return `命中 GitHub 账号：\`${matchedGhUser}\`（如需手动运行 \`gh\`，请单次注入 \`${tokenEnv}\`：Bash \`${tokenEnv}=$(gh auth token${hostArg} --user ${matchedGhUser}) gh ...\`；PowerShell 赋值 \`$env:${tokenEnv}\` 用后请 \`Remove-Item Env:${tokenEnv}\`）`;
}

function renderListCommand(reviewsRoot, filterType, env, homedir) {
  const allItems = listExistingReviews(reviewsRoot);
  const filtered = filterType ? allItems.filter((x) => x.targetType === filterType) : allItems;
  const titleSuffix = filterType ? `（类型：${filterType}）` : '';
  const lines = [`# 审查记录列表${titleSuffix}`];

  if (filtered.length === 0) {
    lines.push('', `当前无匹配的审查记录（\`${reviewsRoot}\`）。`);
  } else {
    lines.push('');
    for (const item of filtered) {
      const statusText =
        item.stage === 'close' || POST_CLOSE_STAGES.has(item.stage)
          ? `已收尾 (${item.stage})`
          : `进行中 (${item.stage})`;
      const dateText = item.ts ? item.ts.slice(0, 10) : '未知日期';
      const detailParts = [];
      if (item.prUrl) detailParts.push(item.prUrl);
      if (item.reviewedSha) detailParts.push(`已审SHA:${item.reviewedSha.slice(0, 8)}`);
      const detail = detailParts.length > 0 ? ` | ${detailParts.join(' ')}` : '';
      lines.push(`- \`${item.id}\` | ${item.targetType} | ${statusText} | ${dateText}${detail}`);
    }
  }

  lines.push(
    '',
    '续接或开启审查请运行：`jr pr <PR编号或链接>`、`jr local <目录名>` 或 `jr design <目录名>`。'
  );
  if (!detectSessionFromEnv(env, homedir)) {
    lines.push('若已知当前宿主会话 ID 或日志路径，可在命令中附加 `--session <当前会话路径或ID>`。');
  }
  return { exitCode: 0, stdout: `${lines.join('\n')}\n`, stderr: '' };
}

export function runJrCli(argv, options = {}) {
  const cwd = options.cwd ?? process.cwd();
  const env = options.env ?? process.env;
  const homedir = options.homedir ?? os.homedir();
  const now = options.now instanceof Date ? options.now : new Date();
  const nowMs = now.getTime();
  const nowIso = now.toISOString();
  const today = toLocalDateString(now);
  const execGh = options.execGh ?? defaultExecGh;
  const reviewsRoot = path.join(cwd, '.ja', 'reviews');

  const [subcmd, ...rest] = argv;

  // Bare `jr`
  if (!subcmd) {
    return { exitCode: 0, stdout: `请阅读 ${SKILL_MD_PATH}\n`, stderr: '' };
  }

  // `jr list`
  if (subcmd === 'list') {
    if (rest.length > 0) {
      return { exitCode: 1, stdout: '', stderr: '用法：jr list（不接受额外参数）。\n' };
    }
    return renderListCommand(reviewsRoot, null, env, homedir);
  }

  // Bare `jr pr` / `jr local` / `jr design` (strictly zero trailing tokens) -> symmetric read-only list
  if ((subcmd === 'pr' || subcmd === 'local' || subcmd === 'design') && rest.length === 0) {
    return renderListCommand(reviewsRoot, subcmd, env, homedir);
  }

  // `jr pr <target> [--repo ...] [--gh-user ...] [--session ...] [--force]`
  if (subcmd === 'pr') {
    const parsedArgs = parseSubcommandFlags(
      rest,
      new Set(['repo', 'gh-user', 'session']),
      new Set(['force'])
    );
    if (parsedArgs.error) {
      return { exitCode: 1, stdout: '', stderr: `${parsedArgs.error}\n` };
    }
    if (parsedArgs.positionals.length !== 1) {
      return {
        exitCode: 1,
        stdout: '',
        stderr: formatPositionalError(
          parsedArgs.positionals,
          '用法：jr pr <PR编号或完整链接> [--repo <[host/]owner/repo>] [--gh-user <账号>] [--session <路径或ID>] [--force]'
        )
      };
    }

    const parsedTarget = parsePrTarget(parsedArgs.positionals[0], parsedArgs.flags.repo);
    if (parsedTarget.error) {
      return { exitCode: 1, stdout: '', stderr: `${parsedTarget.error}\n` };
    }

    // Pre-read savedGhUser ONLY when { host, owner, repoName, number } is already known
    let savedGhUser = null;
    if (parsedTarget.owner && parsedTarget.repoName) {
      const preId = buildPrReviewId(
        parsedTarget.host,
        parsedTarget.owner,
        parsedTarget.repoName,
        parsedTarget.number
      );
      if (isValidDirName(preId)) {
        const preSessions = readSessionsJsonl(path.join(reviewsRoot, preId, 'sessions.jsonl'));
        for (let i = preSessions.length - 1; i >= 0; i -= 1) {
          if (typeof preSessions[i].gh_user === 'string' && preSessions[i].gh_user) {
            savedGhUser = preSessions[i].gh_user;
            break;
          }
        }
      }
    }

    const ghRes = resolvePrViaGh({
      parsed: parsedTarget,
      explicitGhUser: parsedArgs.flags['gh-user'] ?? null,
      savedGhUser,
      cwd,
      env,
      execGh
    });
    if (ghRes.error) {
      return { exitCode: ghRes.exitCode ?? 2, stdout: '', stderr: `${ghRes.error}\n` };
    }

    const prData = ghRes.data;
    const identity = extractCanonicalPrIdentity(prData, parsedTarget.host);
    if (!identity) {
      return {
        exitCode: 2,
        stdout: '',
        stderr: `错误：无法从 gh 返回的 PR URL "${prData.url}" 生成合法目录标识。\n`
      };
    }

    const { reviewId, host, repo, number } = identity;
    const reviewDir = path.join(reviewsRoot, reviewId);
    const notePath = path.join(reviewDir, 'NOTE.md');
    const sessionsPath = path.join(reviewDir, 'sessions.jsonl');
    const prevRows = readSessionsJsonl(sessionsPath);

    // Deterministic directory identity lock
    const firstTyped = prevRows.find((r) => r.target_type);
    if (firstTyped) {
      if (firstTyped.target_type !== 'pr') {
        return {
          exitCode: 1,
          stdout: '',
          stderr: `错误：评审标识 "${reviewId}" 已用于 ${firstTyped.target_type} 类型审查，不能混用。\n`
        };
      }
      if (
        (firstTyped.pr_host || 'github.com').toLowerCase() !== host ||
        (firstTyped.repo || '').toLowerCase() !== repo.toLowerCase() ||
        Number(firstTyped.pr_number) !== number
      ) {
        return {
          exitCode: 1,
          stdout: '',
          stderr: `错误：目录 "${reviewId}" 已绑定至其他 PR（${firstTyped.repo}#${firstTyped.pr_number}），发生标识冲突。\n`
        };
      }
    }

    const hasNote = fs.existsSync(notePath);
    const { lastCloseIdx, prevCloseRow, currentRoundRows } = splitRounds(prevRows);
    const envSession = detectSessionFromEnv(env, homedir);
    const session =
      envSession ??
      resolveManualSession(parsedArgs.flags.session, env, homedir) ?? {
        host: null,
        id: null,
        path: null
      };
    const currentBytes = statSizeOrNull(session.path);
    const currentTokens = extractContextTokens(session.path);

    fs.mkdirSync(reviewDir, { recursive: true });
    const baselineText = `${repo}#${number} (${prData.baseRefName}@${(prData.baseRefOid || '').slice(0, 8)} -> ${prData.headRefName}@${prData.headRefOid})`;
    if (!hasNote) {
      fs.writeFileSync(
        notePath,
        buildCodeNoteSkeleton({ reviewId, targetType: 'pr', today, baselineText }),
        'utf8'
      );
    }

    const effectiveGhUser = ghRes.matchedGhUser ?? savedGhUser ?? null;
    const banners = [];
    let promptFile = 'jr-map.md';
    let lockedBaseHeadSha = null;
    let lockedBaseSha = null;
    let activeDigCount = 0;
    let isDeltaMode = false;

    if (hasNote && currentRoundRows.length > 0) {
      // State B: Unclosed resume
      const digCount = currentRoundRows.filter((r) => r.stage === 'dig').length;
      const latestMapRow = [...currentRoundRows].reverse().find((r) => r.stage === 'map');
      const roundStartHeadSha = latestMapRow?.start_head_sha ?? prData.headRefOid;
      const forceFull = Boolean(parsedArgs.flags.force);
      const isForceFullRound = latestMapRow?.force_full === true;
      const isDeltaRound = lastCloseIdx >= 0 && !isForceFullRound;

      if (forceFull && digCount > 0) {
        return {
          exitCode: 1,
          stdout: '',
          stderr: `错误：评审 "${reviewId}" 本轮已有 ${digCount} 批 dig 记录，请先运行 \`jr close ${reviewId}\` 结清本轮，再附加 \`--force\` 重新全量审。\n`
        };
      }

      if (forceFull && digCount === 0) {
        // Explicitly upgrade current unclosed map to full re-review at latest Head
        removeStaleCommentFile(reviewDir);
        isDeltaMode = false;
        promptFile = 'jr-map.md';
        const mapEntry = {
          ts: nowIso,
          cmd: 'pr',
          target_type: 'pr',
          stage: 'map',
          pr_host: host,
          repo,
          pr_number: number,
          pr_url: prData.url,
          base_ref: prData.baseRefName,
          base_sha: prData.baseRefOid,
          head_ref: prData.headRefName,
          start_head_sha: prData.headRefOid,
          force_full: true,
          gh_user: effectiveGhUser,
          host: session.host,
          id: session.id,
          path: session.path,
          bytes: currentBytes,
          tokens: currentTokens,
          reanchored: false
        };
        if (prData.headRefOid !== roundStartHeadSha) {
          mapEntry.previous_head_sha = roundStartHeadSha;
        }
        if (prevCloseRow?.reviewed_sha) {
          mapEntry.previous_reviewed_sha = prevCloseRow.reviewed_sha;
        }
        appendSessionJsonl(sessionsPath, mapEntry);
        banners.push(
          `> 【强制全量重审】已按 \`--force\` 基于当前提交 \`${prData.headRefOid.slice(0, 8)}\` 切换为全量复审，请按下方指引重建 \`NOTE.md\`。`
        );
      } else if (prData.headRefOid !== roundStartHeadSha && digCount === 0) {
        // Zero sunk dig work -> cleanly advance baseline SHA while preserving delta/force mode
        isDeltaMode = isDeltaRound;
        promptFile = isDeltaRound ? 'jr-map-delta.md' : 'jr-map.md';
        const mapEntry = {
          ts: nowIso,
          cmd: 'pr',
          target_type: 'pr',
          stage: 'map',
          pr_host: host,
          repo,
          pr_number: number,
          pr_url: prData.url,
          base_ref: prData.baseRefName,
          base_sha: prData.baseRefOid,
          head_ref: prData.headRefName,
          start_head_sha: prData.headRefOid,
          previous_head_sha: roundStartHeadSha,
          gh_user: effectiveGhUser,
          host: session.host,
          id: session.id,
          path: session.path,
          bytes: currentBytes,
          tokens: currentTokens,
          reanchored: false
        };
        if (isForceFullRound) mapEntry.force_full = true;
        else if (isDeltaRound) mapEntry.previous_reviewed_sha = prevCloseRow?.reviewed_sha ?? null;
        appendSessionJsonl(sessionsPath, mapEntry);
        banners.push(
          `> 【基准自动更新】远端 PR 已从 \`${roundStartHeadSha.slice(0, 8)}\` 推进至 \`${prData.headRefOid.slice(0, 8)}\`，且本轮尚未进入 \`dig\`，已自动切换至最新基准，请同步核对 \`NOTE.md\`。`
        );
      } else {
        activeDigCount = digCount;
        isDeltaMode = isDeltaRound;
        appendSessionJsonl(sessionsPath, {
          ts: nowIso,
          cmd: 'pr',
          target_type: 'pr',
          stage: 'resume',
          pr_host: host,
          repo,
          pr_number: number,
          pr_url: prData.url,
          start_head_sha: roundStartHeadSha,
          live_head_sha: prData.headRefOid,
          gh_user: effectiveGhUser,
          host: session.host,
          id: session.id,
          path: session.path,
          bytes: currentBytes,
          tokens: currentTokens,
          reanchored: false
        });
        if (prData.headRefOid !== roundStartHeadSha) {
          lockedBaseHeadSha = roundStartHeadSha;
          lockedBaseSha = latestMapRow?.base_sha || prData.baseRefOid;
          promptFile = null;
          banners.push(
            `> 【远端新提交提醒】本轮已完成 ${digCount} 批 \`dig\`（锁定基准 \`${roundStartHeadSha.slice(0, 8)}\`），远端最新已变为 \`${prData.headRefOid.slice(0, 8)}\`。请勿按新 Head 覆盖 \`NOTE.md\`：先读 \`${notePath}\`，若原基准切片均已标 \`- [x]\` 请直接运行 \`jr close ${reviewId}\` 结清本轮（若仍有未核切片则先按原锁定 SHA 完成 \`jr dig ${reviewId}\` 再 \`close\`），结清后再重跑 \`jr pr\` 增量复核新提交。`
          );
        } else if (digCount > 0) {
          promptFile = null;
          banners.push(
            `> 【续审提示】本轮已完成 ${digCount} 批 \`dig\` 记录：先读 \`${notePath}\` 恢复现状，已标 \`- [x]\` 的切片勿推翻重写，直接续接 \`jr dig ${reviewId}\` 或 \`jr close ${reviewId}\`。`
          );
        } else {
          promptFile = isDeltaRound ? 'jr-map-delta.md' : 'jr-map.md';
          banners.push(
            `> 【续审提示】当前存在未结清建图记录：先读 \`${notePath}\` 恢复现状，补齐切片后运行 \`jr dig ${reviewId}\`。`
          );
        }
      }
    } else if (hasNote && lastCloseIdx >= 0) {
      // State C: Post-close delta re-review (read-only short-circuit when head_sha unchanged unless --force)
      const forceFull = Boolean(parsedArgs.flags.force);
      if (prevCloseRow?.reviewed_sha && prevCloseRow.reviewed_sha === prData.headRefOid && !forceFull) {
        const gapDays = formatDaysSince(prevCloseRow.ts, nowMs);
        const gapStr = gapDays !== null ? `（距上次收尾 ${gapDays} 天）` : '';
        const noChangeLines = [
          `> 【无新提交】当前远端 \`head_sha\`（\`${prData.headRefOid.slice(0, 8)}\`）与上次收尾 \`reviewed_sha\` 一致，无新增提交，未开启新轮。若用户明确要求基于同一提交重头全量审，请附加 \`--force\` 重新运行。`,
          '',
          '---',
          '## 当前评审环境',
          `- 评审标识：\`${reviewId}\``,
          `- 审查类型：远端 PR（\`pr\`）`,
          `- PR 链接：${prData.url}`,
          `- PR 标题：${prData.title}（状态：${prData.state}${prData.isDraft ? ', Draft' : ''}）`
        ];
        const noChangeSizeLine = formatPrSizeLine(prData);
        if (noChangeSizeLine) noChangeLines.push(noChangeSizeLine);
        noChangeLines.push(`- 已审基准 SHA：\`${prevCloseRow.reviewed_sha}\`${gapStr}`);
        const ghHint = formatGhCommandHint(effectiveGhUser, host);
        if (ghHint) noChangeLines.push(`- ${ghHint}`);
        noChangeLines.push(
          `- 评审笔记：\`${notePath}\``,
          `- 下一步：无需增量复核（如需基于同一提交重头全量审，运行 \`jr pr ${prData.url} --force\`）`,
          `- 当前日期：${today}`
        );
        return {
          exitCode: 0,
          stdout: `${noChangeLines.join('\n')}\n`,
          stderr: ''
        };
      }

      removeStaleCommentFile(reviewDir);
      isDeltaMode = !forceFull;
      promptFile = forceFull ? 'jr-map.md' : 'jr-map-delta.md';
      const mapEntry = {
        ts: nowIso,
        cmd: 'pr',
        target_type: 'pr',
        stage: 'map',
        pr_host: host,
        repo,
        pr_number: number,
        pr_url: prData.url,
        base_ref: prData.baseRefName,
        base_sha: prData.baseRefOid,
        head_ref: prData.headRefName,
        start_head_sha: prData.headRefOid,
        previous_reviewed_sha: prevCloseRow?.reviewed_sha ?? null,
        gh_user: effectiveGhUser,
        host: session.host,
        id: session.id,
        path: session.path,
        bytes: currentBytes,
        tokens: currentTokens,
        reanchored: false
      };
      if (forceFull) {
        mapEntry.force_full = true;
        banners.push(
          `> 【强制全量重审】已按 \`--force\` 基于当前提交 \`${prData.headRefOid.slice(0, 8)}\` 开启全量复审，请按下方指引重审。`
        );
      }
      appendSessionJsonl(sessionsPath, mapEntry);
    } else {
      // State A: Fresh review
      appendSessionJsonl(sessionsPath, {
        ts: nowIso,
        cmd: 'pr',
        target_type: 'pr',
        stage: 'map',
        pr_host: host,
        repo,
        pr_number: number,
        pr_url: prData.url,
        base_ref: prData.baseRefName,
        base_sha: prData.baseRefOid,
        head_ref: prData.headRefName,
        start_head_sha: prData.headRefOid,
        gh_user: effectiveGhUser,
        host: session.host,
        id: session.id,
        path: session.path,
        bytes: currentBytes,
        tokens: currentTokens,
        reanchored: false
      });
    }

    const metaLines = [
      '---',
      '## 当前评审环境',
      `- 评审标识：\`${reviewId}\``,
      `- 审查类型：远端 PR（\`pr\`）`,
      `- PR 链接：${prData.url}`,
      `- PR 标题：${prData.title}（状态：${prData.state}${prData.isDraft ? ', Draft' : ''}）`
    ];
    const prSizeLine = formatPrSizeLine(prData);
    if (prSizeLine) metaLines.push(prSizeLine);
    if (lockedBaseHeadSha) {
      metaLines.push(
        `- 本轮锁定基线：\`${prData.baseRefName}\`（\`${lockedBaseSha}\`）`,
        `- 本轮锁定基准 SHA：\`${lockedBaseHeadSha}\`（已完成 ${activeDigCount} 批 dig）`,
        `- 远端最新未审 Head：\`${prData.headRefName}\`（\`${prData.headRefOid}\`，待本轮 close 后增量复核）`
      );
    } else {
      metaLines.push(
        `- 基准分支：\`${prData.baseRefName}\`（\`${prData.baseRefOid}\`）`,
        `- 当前 Head：\`${prData.headRefName}\`（\`${prData.headRefOid}\`）`
      );
    }
    if (isDeltaMode && prevCloseRow?.reviewed_sha) {
      const gapDays = formatDaysSince(prevCloseRow.ts, nowMs);
      const gapStr = gapDays !== null ? `（距上次收尾 ${gapDays} 天）` : '';
      metaLines.push(`- 上次已审 SHA：\`${prevCloseRow.reviewed_sha}\`${gapStr}`);
    }
    const ghHint = formatGhCommandHint(effectiveGhUser, host);
    if (ghHint) metaLines.push(`- ${ghHint}`);

    const repoSpec = host !== 'github.com' ? `${host}/${repo}` : repo;
    const apiHostArg = host !== 'github.com' ? ` --hostname ${host}` : '';
    let readHint;
    if (lockedBaseHeadSha) {
      readHint = `\`jr\` 不拉取代码；本轮已锁定原基准 \`${lockedBaseHeadSha.slice(0, 8)}\`，勿直接用 \`gh pr diff\` 拉进未审新提交，改用 \`gh api${apiHostArg} -H "Accept: application/vnd.github.v3.diff" repos/${repo}/compare/${lockedBaseSha}...${lockedBaseHeadSha}\`（404 或超限时在本地只读仓按原锁定 SHA 核对）。`;
    } else if (isDeltaMode && prevCloseRow?.reviewed_sha) {
      readHint = `\`jr\` 不拉取代码；增量差异可试 \`gh api${apiHostArg} -H "Accept: application/vnd.github.v3.diff" repos/${repo}/compare/${prevCloseRow.reviewed_sha}...${prData.headRefOid}\`（若因强推/变基报 404、混入基线提交或超限报 406，改看全量 \`gh pr diff ${number} -R ${repoSpec}\` 或在本地只读仓核对）；周边源码到本机对应仓只读查或用 \`gh api\` 读取。`;
    } else {
      readHint = `\`jr\` 不拉取代码；查差异用 \`gh pr diff ${number} -R ${repoSpec}\`（详情用 \`gh pr view ${number} -R ${repoSpec}\`），需看周边源码时到本机对应仓只读查或用 \`gh api\` 读取。`;
    }
    metaLines.push(`- 只读取证：${readHint}`);
    const prNextStep = lockedBaseHeadSha
      ? `\`jr close ${reviewId}\`（原基准切片均已 \`- [x]\` 时）或 \`jr dig ${reviewId}\`（原基准仍有未核切片时）`
      : activeDigCount > 0
        ? `\`jr dig ${reviewId}\`（仍有未核切片时）或 \`jr close ${reviewId}\`（切片均已 \`- [x]\` 时）`
        : `\`jr dig ${reviewId}\``;
    metaLines.push(
      `- 评审笔记：\`${notePath}\``,
      `- 下一步命令：${prNextStep}`,
      `- 当前日期：${today}`
    );
    if (!envSession && !parsedArgs.flags.session) {
      metaLines.push(
        `- 会话提示：若已知当前宿主会话 ID 或日志路径，后续可在命令附加 \`--session <当前会话路径或ID>\`。`
      );
    }

    const bodyParts = [];
    if (banners.length > 0) bodyParts.push(banners.join('\n\n'));
    if (promptFile) bodyParts.push(readPrompt(promptFile));
    bodyParts.push(metaLines.join('\n'));
    return {
      exitCode: 0,
      stdout: `${bodyParts.join('\n\n')}\n`,
      stderr: ''
    };
  }

  // `jr local <dir> [--session ...]` and `jr design <dir> [--session ...]`
  if (subcmd === 'local' || subcmd === 'design') {
    const parsedArgs = parseSubcommandFlags(rest, new Set(['session']));
    if (parsedArgs.error) {
      return { exitCode: 1, stdout: '', stderr: `${parsedArgs.error}\n` };
    }
    if (parsedArgs.positionals.length !== 1) {
      return {
        exitCode: 1,
        stdout: '',
        stderr: formatPositionalError(
          parsedArgs.positionals,
          `用法：jr ${subcmd} <目录名> [--session <路径或ID>]`
        )
      };
    }

    const reviewId = parsedArgs.positionals[0].trim().toLowerCase();
    if (!isValidDirName(reviewId)) {
      return {
        exitCode: 1,
        stdout: '',
        stderr: `无效目录名 "${parsedArgs.positionals[0]}"。仅允许字母、数字、中文、._-，不可含空格、斜杠、..、末尾点或 Windows 保留名。\n`
      };
    }

    const reviewDir = path.join(reviewsRoot, reviewId);
    const notePath = path.join(reviewDir, 'NOTE.md');
    const sessionsPath = path.join(reviewDir, 'sessions.jsonl');
    const prevRows = readSessionsJsonl(sessionsPath);

    // Deterministic directory identity lock
    const firstTyped = prevRows.find((r) => r.target_type);
    if (firstTyped && firstTyped.target_type !== subcmd) {
      const suggestion = subcmd === 'local' ? `${reviewId}-code` : `${reviewId}-design`;
      return {
        exitCode: 1,
        stdout: '',
        stderr: `错误：评审标识 "${reviewId}" 已用于 ${firstTyped.target_type} 类型审查，请另起名称（如 "${suggestion}"）。\n`
      };
    }

    const hasNote = fs.existsSync(notePath);
    const { lastCloseIdx, prevCloseRow, currentRoundRows } = splitRounds(prevRows);
    const envSession = detectSessionFromEnv(env, homedir);
    const session =
      envSession ??
      resolveManualSession(parsedArgs.flags.session, env, homedir) ?? {
        host: null,
        id: null,
        path: null
      };
    const currentBytes = statSizeOrNull(session.path);
    const currentTokens = extractContextTokens(session.path);

    fs.mkdirSync(reviewDir, { recursive: true });
    if (!hasNote) {
      const skeleton =
        subcmd === 'local'
          ? buildCodeNoteSkeleton({
              reviewId,
              targetType: 'local',
              today,
              baselineText: '（请填入目标仓库路径、对比基线 SHA 及是否包含未提交改动）'
            })
          : buildDesignNoteSkeleton({ reviewId, today });
      fs.writeFileSync(notePath, skeleton, 'utf8');
    }

    const banners = [];
    let promptFile = subcmd === 'local' ? 'jr-map.md' : 'jr-design.md';
    let localActiveDigCount = 0;

    if (hasNote && currentRoundRows.length > 0) {
      // State B: Unclosed resume
      const isDeltaRound = lastCloseIdx >= 0;
      if (subcmd === 'local') {
        const digCount = currentRoundRows.filter((r) => r.stage === 'dig').length;
        localActiveDigCount = digCount;
        appendSessionJsonl(sessionsPath, {
          ts: nowIso,
          cmd: 'local',
          target_type: 'local',
          stage: 'resume',
          host: session.host,
          id: session.id,
          path: session.path,
          bytes: currentBytes,
          tokens: currentTokens,
          reanchored: false
        });
        if (digCount > 0) {
          promptFile = null;
          banners.push(
            `> 【续审提示】本轮已完成 ${digCount} 批 \`dig\` 记录：先读 \`${notePath}\` 恢复现状，已标 \`- [x]\` 的切片勿推翻重写，直接续接 \`jr dig ${reviewId}\` 或 \`jr close ${reviewId}\`。`
          );
        } else {
          promptFile = isDeltaRound ? 'jr-map-delta.md' : 'jr-map.md';
          banners.push(
            `> 【续审提示】当前存在未结清建图记录：先读 \`${notePath}\` 恢复现状，补齐切片后运行 \`jr dig ${reviewId}\`。`
          );
        }
      } else {
        // `design` State B: also supports 50K / compaction calibration & anchor reset!
        promptFile = isDeltaRound ? 'jr-design-delta.md' : 'jr-design.md';
        let anchorIdx = -1;
        for (let i = currentRoundRows.length - 1; i >= 0; i -= 1) {
          if (currentRoundRows[i].stage === 'probe' || currentRoundRows[i].reanchored === true) {
            anchorIdx = i;
            break;
          }
        }
        const anchor = anchorIdx >= 0 ? currentRoundRows[anchorIdx] : null;
        const roundsSinceAnchor =
          anchorIdx >= 0
            ? currentRoundRows.slice(anchorIdx + 1).filter((r) => r.stage === 'resume').length
            : 0;
        const lastRow =
          currentRoundRows.length > 0 ? currentRoundRows[currentRoundRows.length - 1] : null;
        const reanchorInfo = evaluateReanchor({
          anchor,
          roundsSinceAnchor: Math.max(1, roundsSinceAnchor + 1),
          lastRow,
          expectedRetryCmd: 'design',
          sessionPath: session.path,
          currentBytes,
          currentTokens,
          nowMs
        });
        const rowToAppend = {
          ts: nowIso,
          cmd: 'design',
          target_type: 'design',
          stage: 'resume',
          host: session.host,
          id: session.id,
          path: session.path,
          bytes: currentBytes,
          tokens: currentTokens,
          reanchored: reanchorInfo.shouldReanchor
        };
        if (reanchorInfo.shouldReanchor) rowToAppend.reason = reanchorInfo.reanchorReason;
        if (reanchorInfo.isRetryReanchor) rowToAppend.retried = true;
        appendSessionJsonl(sessionsPath, rowToAppend);

        if (reanchorInfo.shouldReanchor) {
          banners.push(
            `> 【设计审查中程校准：${reanchorReasonText(reanchorInfo)}】先读 \`${notePath}\` 采信已落盘的一手依据与探针记录（不重复翻查已确认模块），聚焦剩余未核实的系统接缝，完成后运行 \`jr close ${reviewId}\`。`
          );
        } else {
          banners.push(
            `> 【续审提示（${reanchorInfo.progressText}）】先读 \`${notePath}\` 恢复当前查证进展，完成后运行 \`jr close ${reviewId}\`。`
          );
        }
      }
    } else if (hasNote && lastCloseIdx >= 0) {
      // State C: Post-close delta re-review
      promptFile = subcmd === 'local' ? 'jr-map-delta.md' : 'jr-design-delta.md';
      appendSessionJsonl(sessionsPath, {
        ts: nowIso,
        cmd: subcmd,
        target_type: subcmd,
        stage: subcmd === 'local' ? 'map' : 'probe',
        host: session.host,
        id: session.id,
        path: session.path,
        bytes: currentBytes,
        tokens: currentTokens,
        reanchored: false
      });
      const gapDays = formatDaysSince(prevCloseRow?.ts, nowMs);
      const gapStr = gapDays !== null ? `（距上次收尾 ${gapDays} 天）` : '';
      banners.push(`> 【修订复审${gapStr}】当前已存在上一轮审查记录，先读 \`${notePath}\` 再按下方复审指引推进。`);
    } else {
      // State A: Fresh review
      appendSessionJsonl(sessionsPath, {
        ts: nowIso,
        cmd: subcmd,
        target_type: subcmd,
        stage: subcmd === 'local' ? 'map' : 'probe',
        host: session.host,
        id: session.id,
        path: session.path,
        bytes: currentBytes,
        tokens: currentTokens,
        reanchored: false
      });
    }

    const nextCmdDisplay =
      subcmd === 'local'
        ? localActiveDigCount > 0
          ? `\`jr dig ${reviewId}\`（仍有未核切片时）或 \`jr close ${reviewId}\`（切片均已 \`- [x]\` 时）`
          : `\`jr dig ${reviewId}\``
        : `\`jr close ${reviewId}\`（大型方案分批查证中途需校准时可重跑 \`jr design ${reviewId}\`）`;
    const typeLabel =
      subcmd === 'local' ? '本地有代码改动（`local`）' : '方案与架构设计（`design`）';
    const metaLines = [
      '---',
      '## 当前评审环境',
      `- 评审标识：\`${reviewId}\``,
      `- 审查类型：${typeLabel}`
    ];
    if (subcmd === 'local' && promptFile !== null) {
      metaLines.push(
        '- 只读取证：先在目标仓运行 `git status -sb`、`git log -n 10 --oneline` 与 `git diff --stat` / `git diff`（含暂存区 `--cached` 与未跟踪新文件）确认本次检视范围与基线 SHA。'
      );
    }
    metaLines.push(
      `- 评审笔记：\`${notePath}\``,
      `- 下一步命令：${nextCmdDisplay}`,
      `- 当前日期：${today}`
    );
    if (!envSession && !parsedArgs.flags.session) {
      metaLines.push(
        `- 会话提示：若已知当前宿主会话 ID 或日志路径，后续可在命令附加 \`--session <当前会话路径或ID>\`。`
      );
    }

    const bodyParts = [];
    if (banners.length > 0) bodyParts.push(banners.join('\n\n'));
    if (promptFile) bodyParts.push(readPrompt(promptFile));
    bodyParts.push(metaLines.join('\n'));
    return {
      exitCode: 0,
      stdout: `${bodyParts.join('\n\n')}\n`,
      stderr: ''
    };
  }

  // `jr dig <id> [--session ...]`
  if (subcmd === 'dig') {
    const parsedArgs = parseSubcommandFlags(rest, new Set(['session']));
    if (parsedArgs.error) {
      return { exitCode: 1, stdout: '', stderr: `${parsedArgs.error}\n` };
    }
    if (parsedArgs.positionals.length !== 1) {
      return {
        exitCode: 1,
        stdout: '',
        stderr: formatPositionalError(
          parsedArgs.positionals,
          '用法：jr dig <评审标识> [--session <路径或ID>]',
          formatExistingReviewsHint(reviewsRoot)
        )
      };
    }

    const reviewId = parsedArgs.positionals[0].trim().toLowerCase();
    if (!isValidDirName(reviewId)) {
      return { exitCode: 1, stdout: '', stderr: `无效评审标识 "${parsedArgs.positionals[0]}"。\n` };
    }

    const reviewDir = path.join(reviewsRoot, reviewId);
    const notePath = path.join(reviewDir, 'NOTE.md');
    const sessionsPath = path.join(reviewDir, 'sessions.jsonl');

    if (!fs.existsSync(notePath)) {
      return {
        exitCode: 1,
        stdout: '',
        stderr: `错误：未找到评审记录 "${reviewId}"（${notePath}）。${formatExistingReviewsHint(reviewsRoot)}\n`
      };
    }

    const prevRows = readSessionsJsonl(sessionsPath);
    const firstTyped = prevRows.find((r) => r.target_type);
    const targetType = firstTyped?.target_type ?? 'local';

    if (targetType === 'design') {
      return {
        exitCode: 1,
        stdout: '',
        stderr: `"${reviewId}" 为方案与架构设计审查（两步流），无需运行 jr dig；中途恢复/校准请运行 \`jr design ${reviewId}\`，完成查证后请直接运行 \`jr close ${reviewId}\`。\n`
      };
    }

    const { currentRoundRows } = splitRounds(prevRows);
    if (currentRoundRows.length === 0) {
      const startCmd = targetType === 'pr' ? 'jr pr <PR>' : `jr local ${reviewId}`;
      return {
        exitCode: 1,
        stdout: '',
        stderr: `错误：评审 "${reviewId}" 上一轮已收尾（close），请先运行 \`${startCmd}\` 开启新一轮复核后再执行 \`jr dig\`。\n`
      };
    }

    const session =
      detectSessionFromEnv(env, homedir) ??
      resolveManualSession(parsedArgs.flags.session, env, homedir) ??
      inheritSessionFromCurrentRound(currentRoundRows) ?? { host: null, id: null, path: null };
    const currentBytes = statSizeOrNull(session.path);
    const currentTokens = extractContextTokens(session.path);

    const priorDigRows = currentRoundRows.filter((r) => r.stage === 'dig');

    let digMetaSuffix = '';
    let digGhUser = null;
    let digPrHost = 'github.com';
    let digPrRepo = null;
    let lockedBaseSha = null;
    let movedResume = null;
    if (targetType === 'pr') {
      const latestMapRow = [...currentRoundRows].reverse().find((r) => r.stage === 'map');
      const fallbackPrRow = [...prevRows].reverse().find((r) => r.repo);
      digGhUser =
        [...currentRoundRows].reverse().find((r) => typeof r.gh_user === 'string' && r.gh_user)
          ?.gh_user ??
        (latestMapRow
          ? null
          : ([...prevRows].reverse().find((r) => typeof r.gh_user === 'string' && r.gh_user)
              ?.gh_user ?? null));
      digPrHost =
        [...currentRoundRows].reverse().find((r) => r.pr_host)?.pr_host ??
        [...prevRows].reverse().find((r) => r.pr_host)?.pr_host ??
        'github.com';
      digPrRepo = latestMapRow?.repo ?? fallbackPrRow?.repo ?? null;
      lockedBaseSha = latestMapRow?.base_sha ?? fallbackPrRow?.base_sha ?? null;
      if (digGhUser) {
        const hostTag = digPrHost !== 'github.com' ? ` (${digPrHost})` : '';
        digMetaSuffix += ` | gh 账号：\`${digGhUser}\`${hostTag}`;
      }
      const latestMapIdx = currentRoundRows.map((r) => r.stage).lastIndexOf('map');
      const postMapRows = latestMapIdx >= 0 ? currentRoundRows.slice(latestMapIdx + 1) : currentRoundRows;
      movedResume =
        [...postMapRows]
          .reverse()
          .find(
            (r) =>
              r.stage === 'resume' &&
              r.start_head_sha &&
              r.live_head_sha &&
              r.live_head_sha !== r.start_head_sha
          ) ?? null;
      if (movedResume) {
        digMetaSuffix += ` | 锁定基准：\`${movedResume.start_head_sha.slice(0, 8)}\`（勿用 \`gh pr diff\`）`;
      }
    }

    const buildDigExtraLines = (includeGhTokenHint) => {
      const extra = [];
      if (includeGhTokenHint && digGhUser) {
        const hint = formatGhCommandHint(digGhUser, digPrHost);
        if (hint) extra.push(`> ${hint}`);
      }
      if (movedResume && digPrRepo && lockedBaseSha) {
        const apiHostArg = digPrHost !== 'github.com' ? ` --hostname ${digPrHost}` : '';
        extra.push(
          `> 锁定基准取证：改用 \`gh api${apiHostArg} -H "Accept: application/vnd.github.v3.diff" repos/${digPrRepo}/compare/${lockedBaseSha}...${movedResume.start_head_sha}\`（404 或超限时在本地只读仓按原锁定 SHA 核对）。`
        );
      }
      return extra;
    };

    // First entry into `dig` in this round -> establish initial `dig` anchor and emit full `jr-dig.md`
    if (priorDigRows.length === 0) {
      appendSessionJsonl(sessionsPath, {
        ts: nowIso,
        cmd: 'dig',
        target_type: targetType,
        stage: 'dig',
        host: session.host,
        id: session.id,
        path: session.path,
        bytes: currentBytes,
        tokens: currentTokens,
        initial_dig: true,
        reanchored: false
      });

      const headerLines = [
        `当前评审：\`${reviewId}\`（${targetType}） | 笔记：\`${notePath}\`${digMetaSuffix} | 深挖第 1 批 | 日期：${today}`,
        ...buildDigExtraLines(true)
      ];
      return {
        exitCode: 0,
        stdout: `${headerLines.join('\n')}\n\n---\n\n${readPrompt('jr-dig.md')}\n`,
        stderr: ''
      };
    }

    let anchorIdx = -1;
    for (let i = currentRoundRows.length - 1; i >= 0; i -= 1) {
      if (
        currentRoundRows[i].stage === 'dig' &&
        (currentRoundRows[i].initial_dig === true || currentRoundRows[i].reanchored === true)
      ) {
        anchorIdx = i;
        break;
      }
    }
    const anchor = anchorIdx >= 0 ? currentRoundRows[anchorIdx] : priorDigRows[0];
    const roundsSinceAnchor =
      anchorIdx >= 0
        ? currentRoundRows.slice(anchorIdx + 1).filter((r) => r.stage === 'dig').length + 1
        : priorDigRows.length;
    const lastRow = currentRoundRows[currentRoundRows.length - 1];

    const reanchorInfo = evaluateReanchor({
      anchor,
      roundsSinceAnchor,
      lastRow,
      expectedRetryCmd: 'dig',
      sessionPath: session.path,
      currentBytes,
      currentTokens,
      nowMs
    });

    const rowToAppend = {
      ts: nowIso,
      cmd: 'dig',
      target_type: targetType,
      stage: 'dig',
      host: session.host,
      id: session.id,
      path: session.path,
      bytes: currentBytes,
      tokens: currentTokens,
      reanchored: reanchorInfo.shouldReanchor
    };
    if (reanchorInfo.shouldReanchor) rowToAppend.reason = reanchorInfo.reanchorReason;
    if (reanchorInfo.isRetryReanchor) rowToAppend.retried = true;
    appendSessionJsonl(sessionsPath, rowToAppend);

    const alertPrefix = reanchorInfo.shouldReanchor
      ? `【${reanchorInfo.isRetryReanchor ? '中程召回（补读）' : '中程召回'}：${reanchorReasonText(reanchorInfo)}；请完整阅读下方校准与标准】 `
      : '';
    const digHeaderLines = [
      `${alertPrefix}当前评审：\`${reviewId}\`（${targetType}） | 笔记：\`${notePath}\`${digMetaSuffix} | ${reanchorInfo.progressText} | 日期：${today}`,
      ...buildDigExtraLines(reanchorInfo.shouldReanchor)
    ];
    const sections = [digHeaderLines.join('\n')];

    if (reanchorInfo.shouldReanchor) {
      sections.push(readPrompt('jr-dig-reanchor.md'));
      sections.push(readPrompt('jr-dig.md'));
    } else {
      sections.push(readPrompt('jr-dig-brief.md'));
    }

    return {
      exitCode: 0,
      stdout: `${sections.join('\n\n---\n\n')}\n`,
      stderr: ''
    };
  }

  // `jr close <id> [--gh-user ...] [--session ...]`
  if (subcmd === 'close') {
    const parsedArgs = parseSubcommandFlags(rest, new Set(['gh-user', 'session']));
    if (parsedArgs.error) {
      return { exitCode: 1, stdout: '', stderr: `${parsedArgs.error}\n` };
    }
    if (parsedArgs.positionals.length !== 1) {
      return {
        exitCode: 1,
        stdout: '',
        stderr: formatPositionalError(
          parsedArgs.positionals,
          '用法：jr close <评审标识> [--gh-user <账号>] [--session <路径或ID>]',
          formatExistingReviewsHint(reviewsRoot)
        )
      };
    }

    const reviewId = parsedArgs.positionals[0].trim().toLowerCase();
    if (!isValidDirName(reviewId)) {
      return { exitCode: 1, stdout: '', stderr: `无效评审标识 "${parsedArgs.positionals[0]}"。\n` };
    }

    const reviewDir = path.join(reviewsRoot, reviewId);
    const notePath = path.join(reviewDir, 'NOTE.md');
    const sessionsPath = path.join(reviewDir, 'sessions.jsonl');

    if (!fs.existsSync(notePath)) {
      return {
        exitCode: 1,
        stdout: '',
        stderr: `错误：未找到评审记录 "${reviewId}"（${notePath}）。${formatExistingReviewsHint(reviewsRoot)}\n`
      };
    }

    const prevRows = readSessionsJsonl(sessionsPath);
    const firstTyped = prevRows.find((r) => r.target_type);
    const targetType = firstTyped?.target_type ?? 'local';
    const closePromptName =
      targetType === 'pr'
        ? 'jr-close-pr.md'
        : targetType === 'design'
          ? 'jr-close-design.md'
          : 'jr-close-local.md';

    const commentPath = path.join(reviewDir, 'COMMENT.md');
    const { lastCloseIdx, prevCloseRow, currentRoundRows } = splitRounds(prevRows);

    // Idempotent replay when latest round is already closed (even after post-close comment/approve)
    if (lastCloseIdx >= 0 && currentRoundRows.length === 0 && prevCloseRow) {
      const restartCmd = targetType === 'pr' ? 'jr pr <PR>' : `jr ${targetType} ${reviewId}`;
      const replayMeta = [
        `【幂等重放：本轮审查已于 ${prevCloseRow.ts} 收尾（未重查远端；若需审查新改动请先运行 ${restartCmd} 开启新轮）】`,
        `当前评审：\`${reviewId}\`（${targetType}） | 笔记：\`${notePath}\`${targetType === 'pr' ? ` | 评论草稿：\`${commentPath}\`` : ''}`
      ];
      if (targetType === 'pr') {
        replayMeta.push(
          `已落盘基准：reviewed_sha=\`${prevCloseRow.reviewed_sha || '未知'}\` | head_check=\`${prevCloseRow.head_check || 'ok'}\` | head_moved=\`${Boolean(prevCloseRow.head_moved)}\`${prevCloseRow.live_head_sha ? ` | live_head_sha=\`${prevCloseRow.live_head_sha}\`` : ''}${prevCloseRow.pr_state ? ` | pr_state=${prevCloseRow.pr_state}` : ''}`
        );
      }
      return {
        exitCode: 0,
        stdout: `${replayMeta.join('\n')}\n\n---\n\n${readPrompt(closePromptName)}\n`,
        stderr: ''
      };
    }

    // Deterministic workflow adherence gate
    if (targetType === 'pr' || targetType === 'local') {
      const hasDig = currentRoundRows.some((r) => r.stage === 'dig');
      if (!hasDig) {
        return {
          exitCode: 1,
          stdout: '',
          stderr: `错误：评审 "${reviewId}" 本轮尚未执行 \`jr dig ${reviewId}\` 完成代码与影响面核验，请先运行 \`jr dig ${reviewId}\`。\n`
        };
      }
      const uncheckedSlices = findUncheckedSlices(fs.readFileSync(notePath, 'utf8'));
      if (uncheckedSlices.length > 0) {
        const preview = uncheckedSlices
          .slice(0, 3)
          .map((s) => `\`${s}\``)
          .join('、');
        const more = uncheckedSlices.length > 3 ? ` 等共 ${uncheckedSlices.length} 项` : '';
        return {
          exitCode: 1,
          stdout: '',
          stderr: `错误：\`NOTE.md\` 的 \`## 切片清单\` 中仍有 ${uncheckedSlices.length} 个未完成切片（${preview}${more}），尚未写入 close。请先补查并标为 \`- [x]\`（或运行 \`jr dig ${reviewId}\` 继续深挖）后再运行 \`jr close ${reviewId}\`。\n`
        };
      }
    } else if (targetType === 'design') {
      const hasProbe = currentRoundRows.some(
        (r) => r.stage === 'probe' || r.stage === 'resume'
      );
      if (!hasProbe) {
        return {
          exitCode: 1,
          stdout: '',
          stderr: `错误：设计审查 "${reviewId}" 本轮尚无探查记录，请先运行 \`jr design ${reviewId}\`。\n`
        };
      }
    }

    const session =
      detectSessionFromEnv(env, homedir) ??
      resolveManualSession(parsedArgs.flags.session, env, homedir) ??
      inheritSessionFromCurrentRound(currentRoundRows) ?? { host: null, id: null, path: null };
    const currentBytes = statSizeOrNull(session.path);
    const currentTokens = extractContextTokens(session.path);

    if (targetType === 'pr') {
      const latestMapRow = [...currentRoundRows].reverse().find((r) => r.stage === 'map');
      const fallbackPrRow = [...prevRows].reverse().find((r) => r.repo && r.pr_number);
      const prMeta = latestMapRow ?? fallbackPrRow;
      const prHost = prMeta?.pr_host || 'github.com';
      const prRepo = prMeta?.repo;
      const prNumber = prMeta?.pr_number;
      const startHeadSha = prMeta?.start_head_sha ?? null;
      const savedGhUser =
        [...currentRoundRows].reverse().find((r) => typeof r.gh_user === 'string' && r.gh_user)
          ?.gh_user ??
        prMeta?.gh_user ??
        null;

      let headCheck = 'ok';
      let headMoved = false;
      let liveHeadSha = startHeadSha;
      let prState = 'OPEN';
      let matchedCloseGhUser = null;
      const alerts = [];

      if (prRepo && prNumber) {
        const recheckTarget = {
          isUrl: false,
          host: prHost,
          repo: prRepo,
          owner: prRepo.split('/')[0],
          repoName: prRepo.split('/')[1],
          number: Number(prNumber)
        };
        const ghRes = resolvePrViaGh({
          parsed: recheckTarget,
          explicitGhUser: parsedArgs.flags['gh-user'] ?? null,
          savedGhUser,
          cwd,
          env,
          execGh
        });
        if (ghRes.error) {
          // Graceful degradation on close so completed review is never locked out by transient network drop
          headCheck = 'skipped_error';
          alerts.push(
            `> 【远端最新状态复验未成功】${ghRes.error}以下按本轮起始锁定基准 \`${startHeadSha}\` 收尾。`
          );
        } else {
          matchedCloseGhUser = ghRes.matchedGhUser ?? null;
          liveHeadSha = ghRes.data.headRefOid;
          prState = ghRes.data.state;
          if (startHeadSha && liveHeadSha !== startHeadSha) {
            headMoved = true;
            alerts.push(
              `> 【远端新提交告警】检视起始锁定 \`head_sha\` 为 \`${startHeadSha}\`，当前远端最新已变为 \`${liveHeadSha}\`（未计入本次已审基线 \`reviewed_sha\`）。请在轨 A 首行显式标明本次结论仅覆盖 \`${startHeadSha}\`。`
            );
          }
          if (prState !== 'OPEN') {
            alerts.push(`> 【PR 状态变更提醒】当前远端 PR 状态已变为 \`${prState}\`。`);
          }
        }
      }

      const effectiveCloseGhUser = matchedCloseGhUser ?? savedGhUser ?? null;

      appendSessionJsonl(sessionsPath, {
        ts: nowIso,
        cmd: 'close',
        target_type: 'pr',
        stage: 'close',
        pr_host: prHost,
        repo: prRepo ?? null,
        pr_number: prNumber ?? null,
        pr_url: prMeta?.pr_url ?? null,
        reviewed_sha: startHeadSha,
        live_head_sha: liveHeadSha,
        head_moved: headMoved,
        pr_state: prState,
        head_check: headCheck,
        gh_user: effectiveCloseGhUser,
        host: session.host,
        id: session.id,
        path: session.path,
        bytes: currentBytes,
        tokens: currentTokens,
        reanchored: false
      });

      const closeGhSuffix = effectiveCloseGhUser
        ? ` | gh 账号：\`${effectiveCloseGhUser}\`${prHost !== 'github.com' ? ` (${prHost})` : ''}`
        : '';
      const headerLines = [
        `当前评审：\`${reviewId}\`（pr） | 笔记：\`${notePath}\` | 评论草稿：\`${commentPath}\` | 已审基准 SHA：\`${startHeadSha}\` | 远端状态：${prState}${closeGhSuffix} | 日期：${today}`
      ];
      if (alerts.length > 0) {
        headerLines.push('', ...alerts);
      }
      return {
        exitCode: 0,
        stdout: `${headerLines.join('\n')}\n\n---\n\n${readPrompt('jr-close-pr.md')}\n`,
        stderr: ''
      };
    }

    // `local` or `design` close (zero `gh` calls)
    appendSessionJsonl(sessionsPath, {
      ts: nowIso,
      cmd: 'close',
      target_type: targetType,
      stage: 'close',
      host: session.host,
      id: session.id,
      path: session.path,
      bytes: currentBytes,
      tokens: currentTokens,
      reanchored: false
    });

    const header = `当前评审：\`${reviewId}\`（${targetType}） | 笔记：\`${notePath}\` | 日期：${today}`;
    return {
      exitCode: 0,
      stdout: `${header}\n\n---\n\n${readPrompt(closePromptName)}\n`,
      stderr: ''
    };
  }

  // `jr comment <id> [--gh-user <账号>]` and `jr approve <id> [--gh-user <账号>]`
  if (subcmd === 'comment' || subcmd === 'approve') {
    const parsedArgs = parseSubcommandFlags(rest, new Set(['gh-user']));
    if (parsedArgs.error) {
      return { exitCode: 1, stdout: '', stderr: `${parsedArgs.error}\n` };
    }
    if (parsedArgs.positionals.length !== 1) {
      return {
        exitCode: 1,
        stdout: '',
        stderr: formatPositionalError(
          parsedArgs.positionals,
          `用法：jr ${subcmd} <评审标识> [--gh-user <账号>]`,
          formatExistingReviewsHint(reviewsRoot)
        )
      };
    }

    const reviewId = parsedArgs.positionals[0].trim().toLowerCase();
    if (!isValidDirName(reviewId)) {
      return { exitCode: 1, stdout: '', stderr: `无效评审标识 "${parsedArgs.positionals[0]}"。\n` };
    }

    const reviewDir = path.join(reviewsRoot, reviewId);
    const notePath = path.join(reviewDir, 'NOTE.md');
    const sessionsPath = path.join(reviewDir, 'sessions.jsonl');
    const commentPath = path.join(reviewDir, 'COMMENT.md');

    if (!fs.existsSync(notePath)) {
      return {
        exitCode: 1,
        stdout: '',
        stderr: `错误：未找到评审记录 "${reviewId}"（${notePath}）。${formatExistingReviewsHint(reviewsRoot)}\n`
      };
    }

    const prevRows = readSessionsJsonl(sessionsPath);
    const firstTyped = prevRows.find((r) => r.target_type);
    const targetType = firstTyped?.target_type ?? 'local';
    if (targetType !== 'pr') {
      return {
        exitCode: 1,
        stdout: '',
        stderr: `错误：评审 "${reviewId}" 类型为 ${targetType}，仅远端 PR 审查支持 \`jr ${subcmd}\`。\n`
      };
    }

    const { lastCloseIdx, prevCloseRow, postCloseRows, currentRoundRows } = splitRounds(prevRows);
    if (lastCloseIdx < 0 || !prevCloseRow) {
      return {
        exitCode: 1,
        stdout: '',
        stderr: `错误：评审 "${reviewId}" 尚未执行 \`jr close ${reviewId}\` 收尾，不能执行 \`jr ${subcmd}\`。\n`
      };
    }
    if (currentRoundRows.length > 0) {
      return {
        exitCode: 1,
        stdout: '',
        stderr: `错误：评审 "${reviewId}" 存在未结清的新一轮审查，请先完成并运行 \`jr close ${reviewId}\` 后再执行 \`jr ${subcmd}\`。\n`
      };
    }

    const reviewedSha = prevCloseRow.reviewed_sha;
    const prRepo = prevCloseRow.repo;
    const prNumber = prevCloseRow.pr_number;
    const prHost = prevCloseRow.pr_host || 'github.com';
    const prUrl = prevCloseRow.pr_url || `https://${prHost}/${prRepo}/pull/${prNumber}`;
    if (!reviewedSha || !prRepo || !prNumber) {
      return {
        exitCode: 1,
        stdout: '',
        stderr: `错误：评审 "${reviewId}" 收尾记录缺少 PR 标识或 reviewed_sha，无法执行安全门禁校验。\n`
      };
    }

    let bodySha256 = null;
    if (subcmd === 'comment') {
      if (!fs.existsSync(commentPath)) {
        return {
          exitCode: 1,
          stdout: '',
          stderr: `错误：未找到评论草稿 \`${commentPath}\`。如本轮确需对外评论，请先将轨 B 干净正文写入该文件后再运行 \`jr comment ${reviewId}\`。\n`
        };
      }
      const rawBody = fs.readFileSync(commentPath, 'utf8');
      const trimmedBody = rawBody.trim();
      if (!trimmedBody || /^无须对外评论[。.]?$/.test(trimmedBody)) {
        return {
          exitCode: 1,
          stdout: '',
          stderr: `错误：\`${commentPath}\` 为空或标明“无须对外评论”，已阻止发布。\n`
        };
      }
      const leakHit = detectCommentLeak(trimmedBody);
      if (leakHit) {
        return {
          exitCode: 1,
          stdout: '',
          stderr: `错误：检测到 \`${commentPath}\` 包含疑似本机绝对路径或私有目录片段（\`${leakHit}\`），已阻止发布。请脱敏清理后重试。\n`
        };
      }
      bodySha256 = crypto.createHash('sha256').update(trimmedBody, 'utf8').digest('hex');
      const dupComment = postCloseRows.find(
        (r) => r.stage === 'comment' && r.published_sha === reviewedSha && r.body_sha256 === bodySha256
      );
      if (dupComment) {
        const urlHint = dupComment.comment_url ? `（${dupComment.comment_url}）` : '';
        return {
          exitCode: 1,
          stdout: '',
          stderr: `错误：当前基准 \`${reviewedSha.slice(0, 8)}\` 已于 ${dupComment.ts} 发布过相同内容的评论${urlHint}，已阻止重复发布。\n`
        };
      }
    } else {
      const dupApprove = postCloseRows.find(
        (r) => r.stage === 'approve' && r.approved_sha === reviewedSha
      );
      if (dupApprove) {
        return {
          exitCode: 1,
          stdout: '',
          stderr: `错误：当前基准 \`${reviewedSha.slice(0, 8)}\` 已于 ${dupApprove.ts} 执行过 approve，已阻止重复批准。\n`
        };
      }
    }

    const savedGhUser =
      [...postCloseRows].reverse().find((r) => typeof r.gh_user === 'string' && r.gh_user)
        ?.gh_user ??
      prevCloseRow.gh_user ??
      null;
    const [owner, repoName] = prRepo.split('/');
    const ghRes = resolvePrViaGh({
      parsed: {
        isUrl: false,
        host: prHost,
        repo: prRepo,
        owner,
        repoName,
        number: Number(prNumber)
      },
      explicitGhUser: parsedArgs.flags['gh-user'] ?? null,
      savedGhUser,
      allowFallback: false,
      cwd,
      env,
      execGh
    });
    if (ghRes.error) {
      return { exitCode: ghRes.exitCode ?? 2, stdout: '', stderr: `${ghRes.error}\n` };
    }

    if (ghRes.data.state !== 'OPEN') {
      return {
        exitCode: 1,
        stdout: '',
        stderr: `错误：远端 PR 状态已变为 \`${ghRes.data.state}\`（非 OPEN），已阻止执行 \`jr ${subcmd}\`。\n`
      };
    }
    if (ghRes.data.headRefOid !== reviewedSha) {
      return {
        exitCode: 1,
        stdout: '',
        stderr: `错误：远端 PR 最新 head_sha（\`${ghRes.data.headRefOid.slice(0, 8)}\`）与本轮已审基准 reviewed_sha（\`${reviewedSha.slice(0, 8)}\`）不一致，已阻止执行 \`jr ${subcmd}\`。请先运行 \`jr pr ${prUrl}\` 增量复核新提交后再操作。\n`
      };
    }

    const repoSpec = prHost !== 'github.com' ? `${prHost}/${prRepo}` : prRepo;
    const writeEnv = buildGhTokenEnv(env, prHost, ghRes.matchedToken);
    const effectiveWriteGhUser = ghRes.matchedGhUser ?? null;
    const userLine = effectiveWriteGhUser
      ? `\n- 使用账号：\`${effectiveWriteGhUser}\`${prHost !== 'github.com' ? ` (${prHost})` : ''}`
      : '';

    if (subcmd === 'comment') {
      const postRes = execGh(
        ['pr', 'comment', String(prNumber), '-R', repoSpec, '--body-file', commentPath],
        { cwd, env: writeEnv, timeoutMs: 15000 }
      );
      if (postRes.error || postRes.status !== 0) {
        return {
          exitCode: 2,
          stdout: '',
          stderr: `错误：调用 \`gh pr comment\` 发布评论失败（${summarizeStderr(postRes)}）。未记录发布状态，请告知用户。\n`
        };
      }
      const commentUrl =
        postRes.stdout
          .trim()
          .split(/\r?\n/)
          .map((l) => l.trim())
          .find((l) => /^https?:\/\//i.test(l)) ||
        postRes.stdout.trim() ||
        null;

      appendSessionJsonl(sessionsPath, {
        ts: nowIso,
        cmd: 'comment',
        target_type: 'pr',
        stage: 'comment',
        pr_host: prHost,
        repo: prRepo,
        pr_number: prNumber,
        pr_url: prUrl,
        published_sha: reviewedSha,
        comment_url: commentUrl,
        body_sha256: bodySha256,
        gh_user: effectiveWriteGhUser
      });

      const urlLine = commentUrl ? `\n- 评论链接：${commentUrl}` : '';
      return {
        exitCode: 0,
        stdout: `已发布评论到 ${prRepo}#${prNumber}（已审基准 SHA：\`${reviewedSha.slice(0, 8)}\`）${urlLine}\n- 来源草稿：\`${commentPath}\`${userLine}\n`,
        stderr: ''
      };
    }

    const approveRes = execGh(['pr', 'review', String(prNumber), '-R', repoSpec, '--approve'], {
      cwd,
      env: writeEnv,
      timeoutMs: 15000
    });
    if (approveRes.error || approveRes.status !== 0) {
      return {
        exitCode: 2,
        stdout: '',
        stderr: `错误：调用 \`gh pr review --approve\` 失败（${summarizeStderr(approveRes)}）。未记录批准状态，请告知用户。\n`
      };
    }

    appendSessionJsonl(sessionsPath, {
      ts: nowIso,
      cmd: 'approve',
      target_type: 'pr',
      stage: 'approve',
      pr_host: prHost,
      repo: prRepo,
      pr_number: prNumber,
      pr_url: prUrl,
      approved_sha: reviewedSha,
      gh_user: effectiveWriteGhUser
    });

    return {
      exitCode: 0,
      stdout: `已 approve ${prRepo}#${prNumber}（已审基准 SHA：\`${reviewedSha.slice(0, 8)}\`）\n- PR 链接：${prUrl}${userLine}\n`,
      stderr: ''
    };
  }

  return {
    exitCode: 1,
    stdout: '',
    stderr: `未知命令 "${subcmd}"。可用：jr / jr list / jr pr <PR> / jr local <目录名> / jr design <目录名> / jr dig <评审标识> / jr close <评审标识> / jr comment <评审标识> / jr approve <评审标识>\n`
  };
}

function reanchorReasonText(info) {
  return info.reanchorReason || '上下文校准';
}

function isExecutedDirectly() {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(__filename);
  } catch {
    return path.resolve(process.argv[1]) === path.resolve(__filename);
  }
}

if (isExecutedDirectly()) {
  const result = runJrCli(process.argv.slice(2));
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  process.exitCode = result.exitCode;
}
