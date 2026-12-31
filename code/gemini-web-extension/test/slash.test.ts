import { describe, expect, it } from 'vitest';
import { normalizeConfig } from '../src/lib/defaults';
import {
  applyLocalSkillSelection,
  DEFAULT_SKILL_LOAD_TEMPLATE,
  filterLocalSkills,
  findActiveSlashQuery,
  formatLocalSkillLoadText,
  renderLocalSkillTemplate,
} from '../src/lib/slash';
import type { LocalSkill } from '../src/lib/types';

const sampleSkills: LocalSkill[] = [
  {
    name: 'ja',
    description: 'ban auto use.',
    path: 'C:\\path\\to\\skills\\ja\\SKILL.md',
  },
  {
    name: 'jr',
    description: 'ban auto use.',
    path: 'C:\\path\\to\\skills\\jr\\SKILL.md',
  },
  {
    name: 'orca-cli',
    description: 'Operate Orca worktrees',
    path: 'C:\\path\\to\\skills\\orca-cli\\SKILL.md',
  },
];

describe('findActiveSlashQuery', () => {
  it('triggers at start of text and after whitespace', () => {
    expect(findActiveSlashQuery('/ja', 3)).toEqual({
      start: 0,
      end: 3,
      query: 'ja',
    });
    expect(findActiveSlashQuery('hello /j', 8)).toEqual({
      start: 6,
      end: 8,
      query: 'j',
    });
    expect(findActiveSlashQuery('第一行\n/', 5)).toEqual({
      start: 4,
      end: 5,
      query: '',
    });
  });

  it('ignores slashes inside URLs or paths or after whitespace following query', () => {
    expect(findActiveSlashQuery('https://gemini.google.com', 25)).toBeNull();
    expect(findActiveSlashQuery('/ja grill', 9)).toBeNull();
    expect(findActiveSlashQuery('foo/bar', 7)).toBeNull();
  });
});

describe('filterLocalSkills', () => {
  it('returns all skills for empty query and filters by name/description', () => {
    expect(filterLocalSkills(sampleSkills, '').map((s) => s.name)).toEqual([
      'ja',
      'jr',
      'orca-cli',
    ]);
    expect(filterLocalSkills(sampleSkills, 'j').map((s) => s.name)).toEqual([
      'ja',
      'jr',
    ]);
    expect(filterLocalSkills(sampleSkills, 'worktree').map((s) => s.name)).toEqual([
      'orca-cli',
    ]);
  });
});

describe('applyLocalSkillSelection', () => {
  it('replaces /query with strict skill load instruction and updates caret', () => {
    const match = findActiveSlashQuery('hello /ja grill', 9)!;
    const res = applyLocalSkillSelection(
      'hello /ja grill',
      match,
      sampleSkills[0]!,
    );
    const expectedInsert = formatLocalSkillLoadText(sampleSkills[0]!);
    expect(res.nextText).toBe(`hello ${expectedInsert} grill`);
    expect(res.nextCaret).toBe(6 + expectedInsert.length);
  });

  it('supports custom templates with path, name, description, and cursor placeholders', () => {
    const match = findActiveSlashQuery('请执行 /or', 7)!;
    const res = applyLocalSkillSelection(
      '请执行 /or',
      match,
      sampleSkills[2]!,
      '使用 {{name}}（{{description}}）\n路径：{{path}}\n任务：{{cursor}}\n结束',
    );
    expect(res.nextText).toBe(
      '请执行 使用 orca-cli（Operate Orca worktrees）\n路径：C:\\path\\to\\skills\\orca-cli\\SKILL.md\n任务：\n结束',
    );
    expect(res.nextCaret).toBe(
      '请执行 使用 orca-cli（Operate Orca worktrees）\n路径：C:\\path\\to\\skills\\orca-cli\\SKILL.md\n任务：'
        .length,
    );
  });

  it('falls back to default template when empty and preserves $ literally', () => {
    const dollarSkill: LocalSkill = {
      name: 's$1',
      description: 'price $&',
      path: 'C:\\skills\\$&\\SKILL.md',
    };
    expect(renderLocalSkillTemplate(dollarSkill, '').text).toBe(
      '严格装载 "C:\\skills\\$&\\SKILL.md" ',
    );
    expect(normalizeConfig({ items: [], groups: [] }).skillLoadTemplate).toBe(
      DEFAULT_SKILL_LOAD_TEMPLATE,
    );
    expect(
      normalizeConfig({
        items: [],
        groups: [],
        skillLoadTemplate: '读 {{path}} \n',
      }).skillLoadTemplate,
    ).toBe('读 {{path}} \n');
  });
});