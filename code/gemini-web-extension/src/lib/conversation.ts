export interface ParsedGeminiLocation {
  kind: 'new' | 'conversation';
  /** Stable conversation key (null when on a new unsaved chat) */
  key: string | null;
  /** Optional multi-account prefix such as "u1:" */
  accountPrefix: string;
}

export interface PendingBindState {
  timestamp: number;
  accountPrefix: string;
}

export const PENDING_BIND_MAX_AGE_MS = 15_000;

/**
 * Parses Gemini web URL pathnames including multi-account `/u/<n>` and `/gem/<gid>/<id>`.
 */
export function parseGeminiLocation(pathname: string): ParsedGeminiLocation {
  const cleanPath = pathname.replace(/\/+$/, '') || '/';
  const accountMatch = cleanPath.match(/^\/u\/(\d+)(\/.*)?$/);
  const accountPrefix = accountMatch ? `u${accountMatch[1]}:` : '';
  const rest = accountMatch ? (accountMatch[2] || '/') : cleanPath;

  const appMatch = rest.match(/^\/app\/([^/?#]+)$/);
  if (appMatch) {
    return {
      kind: 'conversation',
      key: `${accountPrefix}app:${appMatch[1]}`,
      accountPrefix,
    };
  }

  const gemChatMatch = rest.match(/^\/gem\/([^/?#]+)\/([^/?#]+)$/);
  if (gemChatMatch) {
    return {
      kind: 'conversation',
      key: `${accountPrefix}gem:${gemChatMatch[1]}:${gemChatMatch[2]}`,
      accountPrefix,
    };
  }

  return {
    kind: 'new',
    key: null,
    accountPrefix,
  };
}

/**
 * Only binds in-memory new-chat state to the newly created conversation ID if:
 * 1. The user just triggered a send on a `new` chat (pendingBind is fresh),
 * 2. The account matches,
 * 3. The target conversation ID has no existing saved record (prevents overwriting old chats).
 */
export function shouldCommitPendingBind(params: {
  pendingBind: PendingBindState | null;
  from: ParsedGeminiLocation;
  to: ParsedGeminiLocation;
  targetHasExistingRecord: boolean;
  now: number;
  maxAgeMs?: number;
}): boolean {
  const {
    pendingBind,
    from,
    to,
    targetHasExistingRecord,
    now,
    maxAgeMs = PENDING_BIND_MAX_AGE_MS,
  } = params;

  if (!pendingBind) return false;
  if (now - pendingBind.timestamp > maxAgeMs) return false;
  if (from.kind !== 'new' || to.kind !== 'conversation' || !to.key) return false;
  if (pendingBind.accountPrefix !== to.accountPrefix) return false;
  if (targetHasExistingRecord) return false;

  return true;
}
