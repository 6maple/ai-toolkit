import type { LocalSkill } from './types';

export interface SlashTriggerMatch {
  /** Index of the leading `/` character */
  start: number;
  /** Caret index right after the query */
  end: number;
  /** Text after `/` up to the caret (no whitespace) */
  query: string;
}

export interface SlashSelectionResult {
  nextText: string;
  nextCaret: number;
}

/**
 * Detects an active `/query` token directly before `caret`.
 * Only triggers when `/` is at index 0 or immediately preceded by whitespace,
 * and no whitespace appears between `/` and `caret`.
 */
export function findActiveSlashQuery(
  text: string,
  caret: number,
): SlashTriggerMatch | null {
  const safeCaret = Math.max(0, Math.min(caret, text.length));
  const before = text.slice(0, safeCaret);
  const slashIndex = before.lastIndexOf('/');
  if (slashIndex === -1) return null;

  if (slashIndex > 0) {
    const prevChar = before[slashIndex - 1]!;
    if (!/\s/.test(prevChar)) return null;
  }

  const query = before.slice(slashIndex + 1);
  if (/\s/.test(query)) return null;

  return {
    start: slashIndex,
    end: safeCaret,
    query,
  };
}

export function filterLocalSkills(
  skills: LocalSkill[],
  query: string,
): LocalSkill[] {
  const q = query.trim().toLowerCase();
  if (!q) return skills;
  return skills.filter((skill) => {
    return (
      skill.name.toLowerCase().includes(q) ||
      skill.description.toLowerCase().includes(q) ||
      skill.path.toLowerCase().includes(q)
    );
  });
}

export const DEFAULT_SKILL_LOAD_TEMPLATE = '严格装载 "{{path}}" ';

export function renderLocalSkillTemplate(
  skill: LocalSkill,
  template: string = DEFAULT_SKILL_LOAD_TEMPLATE,
): { text: string; caretOffset: number } {
  const tpl = template.length > 0 ? template : DEFAULT_SKILL_LOAD_TEMPLATE;
  const rendered = tpl
    .replace(/\{\{\s*path\s*\}\}/g, () => skill.path)
    .replace(/\{\{\s*name\s*\}\}/g, () => skill.name)
    .replace(/\{\{\s*description\s*\}\}/g, () => skill.description);

  const cursorMatch = /\{\{\s*cursor\s*\}\}/.exec(rendered);
  if (cursorMatch) {
    const before = rendered.slice(0, cursorMatch.index);
    const after = rendered
      .slice(cursorMatch.index + cursorMatch[0].length)
      .replace(/\{\{\s*cursor\s*\}\}/g, '');
    return {
      text: `${before}${after}`,
      caretOffset: before.length,
    };
  }

  return {
    text: rendered,
    caretOffset: rendered.length,
  };
}

export function formatLocalSkillLoadText(
  skill: LocalSkill,
  template: string = DEFAULT_SKILL_LOAD_TEMPLATE,
): string {
  return renderLocalSkillTemplate(skill, template).text;
}

export function applyLocalSkillSelection(
  text: string,
  match: SlashTriggerMatch,
  skill: LocalSkill,
  template: string = DEFAULT_SKILL_LOAD_TEMPLATE,
): SlashSelectionResult {
  const prefix = text.slice(0, match.start);
  const suffix = text.slice(match.end);
  const { text: inserted, caretOffset } = renderLocalSkillTemplate(skill, template);
  const nextText = `${prefix}${inserted}${suffix}`;
  return {
    nextText,
    nextCaret: prefix.length + caretOffset,
  };
}