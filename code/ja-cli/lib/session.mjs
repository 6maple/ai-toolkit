import fs from 'node:fs';
import path from 'node:path';

export const CONTEXT_TOKEN_REANCHOR_DELTA = 50_000;
export const RAW_LOG_REANCHOR_BYTES = 100 * 1024;
export const ZSTD_LOG_REANCHOR_BYTES = 25 * 1024;
export const FALLBACK_REANCHOR_ROUNDS = 3;
export const FALLBACK_REANCHOR_MS = 30 * 60 * 1000;
export const RETRY_REANCHOR_WINDOW_MS = 60 * 1000;
const TAIL_READ_BYTES = 256 * 1024;

const VALID_DIR_NAME = /^[\p{L}\p{N}_][\p{L}\p{N}._-]*$/u;
const WINDOWS_RESERVED_NAME = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\..*)?$/i;

export function toLocalDateString(now) {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function isValidDirName(name) {
  if (typeof name !== 'string' || name.length === 0 || name.length > 100) return false;
  if (name.includes('..') || name.endsWith('.')) return false;
  if (!VALID_DIR_NAME.test(name)) return false;
  if (WINDOWS_RESERVED_NAME.test(name)) return false;
  return true;
}

export function statOrNull(filePath) {
  if (!filePath) return null;
  try {
    const st = fs.statSync(filePath);
    return st.isFile() ? st : null;
  } catch {
    return null;
  }
}

export function statSizeOrNull(filePath) {
  const st = statOrNull(filePath);
  return st ? st.size : null;
}

function readTailText(filePath, maxBytes = TAIL_READ_BYTES) {
  let fd;
  try {
    fd = fs.openSync(filePath, 'r');
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.size === 0) return '';
    const length = Math.min(st.size, maxBytes);
    const start = st.size - length;
    const buf = Buffer.allocUnsafe(length);
    const bytesRead = fs.readSync(fd, buf, 0, length, start);
    let text = buf.toString('utf8', 0, bytesRead);
    if (start > 0) {
      const firstNl = text.indexOf('\n');
      if (firstNl >= 0) text = text.slice(firstNl + 1);
    }
    return text;
  } catch {
    return '';
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // Ignore close errors
      }
    }
  }
}

export function extractContextTokens(filePath) {
  if (!filePath || /\.zstd?$/i.test(filePath)) return null;
  const text = readTailText(filePath);
  if (!text) return null;
  const lines = text.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i];
    if (
      !line ||
      (!line.includes('usage') && !line.includes('token_count') && !line.includes('input_tokens'))
    ) {
      continue;
    }
    let obj;
    try {
      obj = JSON.parse(line);
    } catch {
      continue;
    }
    if (!obj || typeof obj !== 'object') continue;

    // Antigravity: top-level PLANNER_RESPONSE (input_tokens excludes cache_read_tokens)
    if (typeof obj.input_tokens === 'number') {
      const ctx = (Number(obj.input_tokens) || 0) + (Number(obj.cache_read_tokens) || 0);
      if (ctx > 0) return ctx;
    }

    // Claude Code: assistant message.usage (input_tokens excludes cache tokens)
    if (obj.type === 'assistant' && obj.message && obj.message.model !== '<synthetic>') {
      const u = obj.message.usage;
      if (u && typeof u === 'object') {
        const ctx =
          (Number(u.input_tokens) || 0) +
          (Number(u.cache_creation_input_tokens) || 0) +
          (Number(u.cache_read_input_tokens) || 0);
        if (ctx > 0) return ctx;
      }
    }

    // Codex: event_msg token_count (OpenAI input_tokens already includes cached_input_tokens)
    if (obj.type === 'event_msg' && obj.payload?.type === 'token_count') {
      const u = obj.payload?.info?.last_token_usage;
      if (u && typeof u === 'object') {
        const ctx = Number(u.input_tokens) || Number(u.total_tokens) || 0;
        if (ctx > 0) return ctx;
      }
    }

    // DSH uncompressed JSONL: data.usage (inputTokens + cacheReadTokens)
    const dshUsage = obj.data?.usage;
    if (dshUsage && typeof dshUsage === 'object' && typeof dshUsage.inputTokens === 'number') {
      const ctx = (Number(dshUsage.inputTokens) || 0) + (Number(dshUsage.cacheReadTokens) || 0);
      if (ctx > 0) return ctx;
    }
  }
  return null;
}

export function expandHome(rawPath, homedir) {
  if (!rawPath) return rawPath;
  if (rawPath === '~') return homedir;
  if (rawPath.startsWith('~/') || rawPath.startsWith('~\\')) {
    return path.join(homedir, rawPath.slice(2));
  }
  return rawPath;
}

function findCodexRolloutPath(codexHome, threadId, maxDepth = 4) {
  const sessionsDir = path.join(codexHome, 'sessions');
  const suffix = `${threadId}.jsonl`;
  function walk(dir, depth) {
    if (depth > maxDepth) return null;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return null;
    }
    entries.sort((a, b) => b.name.localeCompare(a.name));
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isFile() && entry.name.endsWith(suffix)) {
        return full;
      }
      if (entry.isDirectory()) {
        const hit = walk(full, depth + 1);
        if (hit) return hit;
      }
    }
    return null;
  }
  return walk(sessionsDir, 0);
}

function findClaudeSessionPath(claudeConfigDir, sessionId) {
  const projectsDir = path.join(claudeConfigDir, 'projects');
  const targetName = `${sessionId}.jsonl`;
  let entries;
  try {
    entries = fs.readdirSync(projectsDir, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const candidate = path.join(projectsDir, entry.name, targetName);
    if (statSizeOrNull(candidate) !== null) return candidate;
  }
  return null;
}

export function detectSessionFromEnv(env, homedir) {
  const agyId = env.ANTIGRAVITY_CONVERSATION_ID?.trim();
  if (agyId) {
    const appDataDir =
      env.ANTIGRAVITY_APP_DATA_DIR?.trim() || path.join(homedir, '.gemini', 'antigravity');
    const transcriptPath = path.join(
      appDataDir,
      'brain',
      agyId,
      '.system_generated',
      'logs',
      'transcript.jsonl'
    );
    return { host: 'antigravity', id: agyId, path: transcriptPath };
  }

  const codexId = env.CODEX_THREAD_ID?.trim() || env.CODEX_SESSION_ID?.trim();
  if (codexId) {
    const codexHome = env.CODEX_HOME?.trim() || path.join(homedir, '.codex');
    const rolloutPath = findCodexRolloutPath(codexHome, codexId);
    return { host: 'codex', id: codexId, path: rolloutPath };
  }

  const claudeId = env.CLAUDE_CODE_SESSION_ID?.trim();
  if (claudeId) {
    const claudeDir = env.CLAUDE_CONFIG_DIR?.trim() || path.join(homedir, '.claude');
    const sessionPath = findClaudeSessionPath(claudeDir, claudeId);
    return { host: 'claude', id: claudeId, path: sessionPath };
  }

  return null;
}

export function resolveManualSession(rawArg, env, homedir) {
  const trimmed = rawArg?.trim();
  if (!trimmed) return null;
  const expanded = expandHome(trimmed, homedir);
  if (statSizeOrNull(expanded) !== null) {
    return { host: 'manual', id: trimmed, path: expanded };
  }
  if (!trimmed.includes('/') && !trimmed.includes('\\')) {
    const appDataDir =
      env.ANTIGRAVITY_APP_DATA_DIR?.trim() || path.join(homedir, '.gemini', 'antigravity');
    const agyTranscript = path.join(
      appDataDir,
      'brain',
      trimmed,
      '.system_generated',
      'logs',
      'transcript.jsonl'
    );
    if (statSizeOrNull(agyTranscript) !== null) {
      return { host: 'antigravity', id: trimmed, path: agyTranscript };
    }
  }
  return { host: 'manual', id: trimmed, path: null };
}

export function parseJsonlText(text) {
  if (!text) return [];
  const rows = [];
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const obj = JSON.parse(trimmed);
      if (obj && typeof obj === 'object') rows.push(obj);
    } catch {
      // Skip malformed line without crashing
    }
  }
  return rows;
}

export function readSessionsJsonl(filePath) {
  if (!fs.existsSync(filePath)) return [];
  try {
    return parseJsonlText(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return [];
  }
}

export function appendSessionJsonl(filePath, entry) {
  fs.appendFileSync(filePath, `${JSON.stringify(entry)}\n`, 'utf8');
}

export function countTextLines(text) {
  if (!text) return 0;
  return text.split(/\r?\n/).length;
}

export function countFileLines(filePath) {
  try {
    return countTextLines(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return 0;
  }
}

export function formatDaysSince(prevIso, nowMs) {
  const prevMs = Date.parse(prevIso);
  if (Number.isNaN(prevMs)) return null;
  const days = Math.floor((nowMs - prevMs) / (24 * 60 * 60 * 1000));
  return days >= 0 ? days : 0;
}

export function evaluateReanchor({
  anchor,
  roundsSinceAnchor,
  lastRow,
  expectedRetryCmd,
  sessionPath,
  currentBytes,
  currentTokens,
  nowMs
}) {
  const lastRowMs = lastRow ? Date.parse(lastRow.ts) : NaN;
  const sinceLastMs = Number.isNaN(lastRowMs) ? Infinity : nowMs - lastRowMs;
  const isRetryReanchor = Boolean(
    lastRow &&
      expectedRetryCmd &&
      lastRow.cmd === expectedRetryCmd &&
      lastRow.reanchored === true &&
      !lastRow.retried &&
      sinceLastMs >= 0 &&
      sinceLastMs <= RETRY_REANCHOR_WINDOW_MS
  );

  const sameFile = Boolean(sessionPath && anchor?.path && sessionPath === anchor.path);
  const hasTokenAnchor = Boolean(
    sameFile && currentTokens !== null && typeof anchor?.tokens === 'number'
  );
  const hasByteAnchor = Boolean(
    sameFile && currentBytes !== null && typeof anchor?.bytes === 'number'
  );

  let shouldReanchor = false;
  let reanchorReason = '';

  const checkFallback = () => {
    if (!anchor || roundsSinceAnchor < 1) return;
    const anchorMs = Date.parse(anchor.ts);
    const elapsedMs = Number.isNaN(anchorMs) ? 0 : nowMs - anchorMs;
    if (roundsSinceAnchor >= FALLBACK_REANCHOR_ROUNDS) {
      shouldReanchor = true;
      reanchorReason = `距上次核心引导已连续 ${roundsSinceAnchor} 轮`;
    } else if (elapsedMs >= FALLBACK_REANCHOR_MS) {
      shouldReanchor = true;
      reanchorReason = `距上次核心引导已过 ${Math.round(elapsedMs / 60000)} 分钟`;
    }
  };

  if (isRetryReanchor) {
    shouldReanchor = true;
    reanchorReason = lastRow.reason || '同轮补读';
  } else if (anchor) {
    if (hasTokenAnchor) {
      const tokenDelta = currentTokens - anchor.tokens;
      if (tokenDelta < 0) {
        shouldReanchor = true;
        reanchorReason = `会话上下文已压缩（${Math.round(anchor.tokens / 1000)}k → ${Math.round(currentTokens / 1000)}k tokens）`;
      } else if (tokenDelta > 0) {
        if (roundsSinceAnchor >= 1 && tokenDelta >= CONTEXT_TOKEN_REANCHOR_DELTA) {
          shouldReanchor = true;
          reanchorReason = `会话上下文已增长 ${Math.round(tokenDelta / 1000)}k tokens`;
        }
      } else {
        checkFallback();
      }
    } else if (hasByteAnchor) {
      const delta = currentBytes - anchor.bytes;
      if (delta < 0) {
        shouldReanchor = true;
        reanchorReason = '会话日志已缩容或压缩';
      } else if (delta > 0) {
        const threshold = /\.zstd?$/i.test(sessionPath)
          ? ZSTD_LOG_REANCHOR_BYTES
          : RAW_LOG_REANCHOR_BYTES;
        if (roundsSinceAnchor >= 1 && delta >= threshold) {
          shouldReanchor = true;
          reanchorReason = `会话日志已增长 ${Math.round(delta / 1024)} KB`;
        }
      } else {
        checkFallback();
      }
    } else {
      checkFallback();
    }
  }

  let progressText;
  if (hasTokenAnchor && currentTokens > anchor.tokens) {
    progressText = `距上次校准：+${Math.round((currentTokens - anchor.tokens) / 1000)}k / ${Math.round(CONTEXT_TOKEN_REANCHOR_DELTA / 1000)}k tokens`;
  } else if (!hasTokenAnchor && hasByteAnchor && currentBytes > anchor.bytes) {
    const thrKb = /\.zstd?$/i.test(sessionPath)
      ? Math.round(ZSTD_LOG_REANCHOR_BYTES / 1024)
      : Math.round(RAW_LOG_REANCHOR_BYTES / 1024);
    progressText = `距上次校准：+${Math.round((currentBytes - anchor.bytes) / 1024)} / ${thrKb} KB`;
  } else {
    const displayRound = Math.min(roundsSinceAnchor + 1, FALLBACK_REANCHOR_ROUNDS);
    progressText = `距上次校准：第 ${displayRound}/${FALLBACK_REANCHOR_ROUNDS} 轮`;
  }

  return {
    shouldReanchor,
    reanchorReason,
    isRetryReanchor,
    hasTokenAnchor,
    hasByteAnchor,
    progressText
  };
}
