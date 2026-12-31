import type { PreSendShortcutItem } from './types';

export const INPUT_PLACEHOLDER = '{{input}}';

export function normalizeTextForCompare(text: string): string {
  return text.replace(/\r\n?/g, '\n').replace(/\u00A0/g, ' ');
}

export function applyAppend(currentInput: string, snippet: string): {
  nextText: string;
  textToAppend: string;
} {
  if (snippet.length === 0) {
    return { nextText: currentInput, textToAppend: '' };
  }

  if (currentInput.trim().length === 0) {
    return { nextText: snippet, textToAppend: snippet };
  }

  const needsNewline = !currentInput.endsWith('\n') && !snippet.startsWith('\n');
  const textToAppend = needsNewline ? `\n${snippet}` : snippet;
  return {
    nextText: `${currentInput}${textToAppend}`,
    textToAppend,
  };
}

export interface TemplateResult {
  nextText: string;
  hasPlaceholder: boolean;
  singleWrap: { prefix: string; suffix: string } | null;
}

export function applyTemplate(currentInput: string, template: string): TemplateResult {
  const parts = template.split(INPUT_PLACEHOLDER);
  if (parts.length === 1) {
    return {
      nextText: template,
      hasPlaceholder: false,
      singleWrap: null,
    };
  }

  const nextText = parts.join(currentInput);
  return {
    nextText,
    hasPlaceholder: true,
    singleWrap:
      parts.length === 2 ? { prefix: parts[0]!, suffix: parts[1]! } : null,
  };
}

function separatorAfterPrefix(prefix: string): string {
  if (prefix.length === 0 || /[\s\n]$/.test(prefix)) return '';
  if (prefix.startsWith('@') && !prefix.includes('\n')) return ' ';
  return '\n';
}

export interface PreSendTransformPlan {
  changed: boolean;
  nextText: string;
  prefixToInsert: string;
  suffixToInsert: string;
  requiresFullReplace: boolean;
}

/**
 * Applies active `pre-send` items in visual left-to-right order:
 * - Pure prefix items (no `{{input}}`) preserve visual left-to-right ordering at the start.
 * - Template items with a single `{{input}}` check non-empty prefix/suffix independently.
 * - Multi-placeholder templates fall back to full `split/join` replacement.
 * - Normalizes `\r\n` and `\u00A0` before dedup comparisons so retries do not double-insert.
 */
export function buildPreSendPlan(
  currentInput: string,
  activeItems: PreSendShortcutItem[],
): PreSendTransformPlan {
  if (activeItems.length === 0) {
    return {
      changed: false,
      nextText: currentInput,
      prefixToInsert: '',
      suffixToInsert: '',
      requiresFullReplace: false,
    };
  }

  let workingText = currentInput;
  const prefixesToInsert: string[] = [];
  const suffixesToInsert: string[] = [];
  let requiresFullReplace = false;

  // Separate pure-prefix items to assemble them left-to-right before the body,
  // while still respecting template items in their declared order.
  const purePrefixes: string[] = [];
  const templates: string[] = [];

  for (const item of activeItems) {
    if (!item.content) continue;
    if (item.content.includes(INPUT_PLACEHOLDER)) {
      templates.push(item.content);
    } else {
      purePrefixes.push(item.content);
    }
  }

  // 1. Check pure prefixes left-to-right against the existing leading text
  const normWorking = normalizeTextForCompare(workingText);
  let scanCursor = 0;
  const missingPrefixes: string[] = [];

  for (const rawPrefix of purePrefixes) {
    const normPrefix = normalizeTextForCompare(rawPrefix);
    const remaining = normWorking.slice(scanCursor);
    const trimmedOffset = remaining.length - remaining.trimStart().length;
    const candidateSlice = remaining.slice(trimmedOffset);

    if (normPrefix.length > 0 && candidateSlice.startsWith(normPrefix)) {
      scanCursor += trimmedOffset + normPrefix.length;
    } else {
      missingPrefixes.push(rawPrefix);
    }
  }

  if (missingPrefixes.length > 0) {
    let combinedPrefix = '';
    for (let i = 0; i < missingPrefixes.length; i++) {
      const part = missingPrefixes[i]!;
      combinedPrefix += part;
      const hasMore = i < missingPrefixes.length - 1 || workingText.length > 0;
      if (hasMore) {
        combinedPrefix += separatorAfterPrefix(part);
      }
    }
    prefixesToInsert.push(combinedPrefix);
    workingText = `${combinedPrefix}${workingText}`;
  }

  // 2. Apply template pre-send items
  for (const template of templates) {
    const parts = template.split(INPUT_PLACEHOLDER);
    if (parts.length === 2) {
      const prefix = parts[0]!;
      const suffix = parts[1]!;
      const normCurrent = normalizeTextForCompare(workingText);
      const normPrefix = normalizeTextForCompare(prefix);
      const normSuffix = normalizeTextForCompare(suffix);

      const needPrefix =
        prefix.length > 0 && !normCurrent.startsWith(normPrefix);
      const needSuffix =
        suffix.length > 0 && !normCurrent.endsWith(normSuffix);

      if (needPrefix) {
        prefixesToInsert.unshift(prefix);
        workingText = `${prefix}${workingText}`;
      }
      if (needSuffix) {
        suffixesToInsert.push(suffix);
        workingText = `${workingText}${suffix}`;
      }
    } else if (parts.length > 2) {
      const replaced = parts.join(workingText);
      if (normalizeTextForCompare(replaced) !== normalizeTextForCompare(workingText)) {
        workingText = replaced;
        requiresFullReplace = true;
      }
    }
  }

  const prefixToInsert = prefixesToInsert.join('');
  const suffixToInsert = suffixesToInsert.join('');
  const changed = workingText !== currentInput;

  return {
    changed,
    nextText: workingText,
    prefixToInsert,
    suffixToInsert,
    requiresFullReplace,
  };
}
