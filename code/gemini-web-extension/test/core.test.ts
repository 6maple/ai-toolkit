import { describe, expect, it } from 'vitest';
import {
  applyAppend,
  applyTemplate,
  buildPreSendPlan,
} from '../src/lib/actions';
import {
  parseGeminiLocation,
  shouldCommitPendingBind,
} from '../src/lib/conversation';
import {
  createDefaultConfig,
  deleteGroupFromConfig,
  deleteItemFromConfig,
  normalizeConfig,
  parseImportedConfig,
  resolveActiveGroup,
  resolvePreSendEnabled,
} from '../src/lib/defaults';
import {
  convStorageKey,
  loadConversationState,
  saveConversationState,
  selectExpiredConversationKeys,
  type StorageAreaLike,
} from '../src/lib/storage';
import type { PreSendShortcutItem } from '../src/lib/types';

function createMemoryStorage(): StorageAreaLike {
  const map = new Map<string, unknown>();
  return {
    async get(keys) {
      if (keys == null) {
        return Object.fromEntries(map.entries());
      }
      const list = Array.isArray(keys) ? keys : [keys];
      const out: Record<string, unknown> = {};
      for (const k of list) {
        if (map.has(k)) out[k] = map.get(k);
      }
      return out;
    },
    async set(items) {
      for (const [k, v] of Object.entries(items)) {
        map.set(k, v);
      }
    },
    async remove(keys) {
      const list = Array.isArray(keys) ? keys : [keys];
      for (const k of list) {
        map.delete(k);
      }
    },
  };
}

describe('actions: append & template', () => {
  it('appends with newline when non-empty and raw when empty', () => {
    expect(applyAppend('', 'hello').nextText).toBe('hello');
    expect(applyAppend('   ', 'hello').nextText).toBe('hello');
    expect(applyAppend('line1', 'line2').nextText).toBe('line1\nline2');
    expect(applyAppend('line1\n', 'line2').nextText).toBe('line1\nline2');
  });

  it('replaces {{input}} safely even when user input contains $&, $1, $$', () => {
    const res = applyTemplate('cost is $100 and $& and $$', 'Prefix:\n{{input}}\nSuffix');
    expect(res.nextText).toBe('Prefix:\ncost is $100 and $& and $$\nSuffix');
    expect(res.singleWrap).toEqual({ prefix: 'Prefix:\n', suffix: '\nSuffix' });
  });

  it('strips {{input}} when input is empty', () => {
    const res = applyTemplate('', '背景：\n{{input}}');
    expect(res.nextText).toBe('背景：\n');
  });
});

describe('actions: buildPreSendPlan', () => {
  const p1: PreSendShortcutItem = {
    id: 'p1',
    label: '连接器',
    type: 'pre-send',
    content: '@local-shell-mcp',
    defaultEnabled: true,
  };
  const p2: PreSendShortcutItem = {
    id: 'p2',
    label: '项目A',
    type: 'pre-send',
    content: '[项目: ai-toolkit]',
    defaultEnabled: true,
  };
  const suffixOnly: PreSendShortcutItem = {
    id: 's1',
    label: '简短',
    type: 'pre-send',
    content: '{{input}}\n请简短回答',
    defaultEnabled: true,
  };

  it('preserves visual left-to-right order for multiple pure prefixes and deduplicates on retry', () => {
    const first = buildPreSendPlan('帮我查日志', [p1, p2]);
    expect(first.changed).toBe(true);
    expect(first.nextText).toBe('@local-shell-mcp [项目: ai-toolkit]\n帮我查日志');
    expect(first.prefixToInsert).toBe('@local-shell-mcp [项目: ai-toolkit]\n');
    expect(first.requiresFullReplace).toBe(false);

    // Retry with Quill non-breaking spaces should not double-prepend
    const quillText = first.nextText.replace(/ /g, '\u00A0');
    const second = buildPreSendPlan(quillText, [p1, p2]);
    expect(second.changed).toBe(false);
    expect(second.prefixToInsert).toBe('');
  });

  it('handles pure-suffix templates without falsely skipping on empty prefix', () => {
    const first = buildPreSendPlan('解释一下', [suffixOnly]);
    expect(first.changed).toBe(true);
    expect(first.nextText).toBe('解释一下\n请简短回答');
    expect(first.prefixToInsert).toBe('');
    expect(first.suffixToInsert).toBe('\n请简短回答');

    const second = buildPreSendPlan(first.nextText, [suffixOnly]);
    expect(second.changed).toBe(false);
  });

  it('handles $& / $1 in user text safely during template pre-send', () => {
    const wrap: PreSendShortcutItem = {
      id: 'w1',
      label: '包裹',
      type: 'pre-send',
      content: 'START {{input}} END',
      defaultEnabled: true,
    };
    const res = buildPreSendPlan('regex $1 $& $$', [wrap]);
    expect(res.nextText).toBe('START regex $1 $& $$ END');
  });
});

describe('defaults & normalization', () => {
  it('normalizes malformed config, strips dirty fields, removes dangling refs', () => {
    const normalized = normalizeConfig({
      version: 99,
      defaultGroupId: 'missing',
      items: [
        { id: 'a', label: 'A', type: 'copy', content: 'x', defaultEnabled: true },
        { id: 'a', label: 'Duplicate', type: 'copy', content: 'y' },
        { id: 'b', label: 'B', type: 'pre-send', content: '@mcp', defaultEnabled: 1 },
        { id: 'bad', label: '', type: 'unknown', content: 'z' },
      ],
      groups: [
        { id: 'g1', name: '组1', itemIds: ['a', 'dangling', 'b', 'a'] },
      ],
    });

    expect(normalized.items).toHaveLength(2);
    expect('defaultEnabled' in normalized.items[0]!).toBe(false);
    expect(normalized.items[1]).toEqual({
      id: 'b',
      label: 'B',
      type: 'pre-send',
      content: '@mcp',
      defaultEnabled: true,
    });
    expect(normalized.groups[0]?.itemIds).toEqual(['a', 'b']);
    expect(normalized.defaultGroupId).toBe('g1');
  });

  it('rejects malformed JSON imports cleanly', () => {
    expect(parseImportedConfig('{bad').ok).toBe(false);
    expect(parseImportedConfig('[]').ok).toBe(false);
    expect(parseImportedConfig('{}').ok).toBe(false);
  });

  it('cleans references when deleting item and protects last group', () => {
    const cfg = createDefaultConfig();
    const afterItemDel = deleteItemFromConfig(cfg, 'item_copy_example');
    expect(afterItemDel.groups[0]?.itemIds).not.toContain('item_copy_example');

    const afterLastGroupDel = deleteGroupFromConfig(afterItemDel, 'group_general');
    expect(afterLastGroupDel.groups).toHaveLength(1);
    expect(resolveActiveGroup(afterLastGroupDel, 'deleted_id').id).toBe('group_general');
  });

  it('resolves sparse pre-send toggles with live default fallback', () => {
    const item: PreSendShortcutItem = {
      id: 'p1',
      label: 'P1',
      type: 'pre-send',
      content: '@mcp',
      defaultEnabled: true,
    };
    expect(resolvePreSendEnabled(item, undefined)).toBe(true);
    expect(resolvePreSendEnabled(item, { p1: false })).toBe(false);
    expect(resolvePreSendEnabled(item, { other: false })).toBe(true);
  });
});

describe('conversation URL parsing & pending bind', () => {
  it('parses /app, /u/<n>/app/<id>, and /gem/<gid>/<id>', () => {
    expect(parseGeminiLocation('/app')).toEqual({
      kind: 'new',
      key: null,
      accountPrefix: '',
    });
    expect(parseGeminiLocation('/app/abc123')).toEqual({
      kind: 'conversation',
      key: 'app:abc123',
      accountPrefix: '',
    });
    expect(parseGeminiLocation('/u/1/app/abc123')).toEqual({
      kind: 'conversation',
      key: 'u1:app:abc123',
      accountPrefix: 'u1:',
    });
    expect(parseGeminiLocation('/u/0/gem/gem42/chat99')).toEqual({
      kind: 'conversation',
      key: 'u0:gem:gem42:chat99',
      accountPrefix: 'u0:',
    });
    expect(parseGeminiLocation('/gem/gem42')).toEqual({
      kind: 'new',
      key: null,
      accountPrefix: '',
    });
  });

  it('only commits pendingBind after recent send to an unrecorded conversation', () => {
    const from = parseGeminiLocation('/app');
    const to = parseGeminiLocation('/app/new123');

    // No send triggered (user clicked old chat in sidebar) -> must NOT bind
    expect(
      shouldCommitPendingBind({
        pendingBind: null,
        from,
        to,
        targetHasExistingRecord: false,
        now: 1000,
      }),
    ).toBe(false);

    // Send triggered & new conversation -> binds
    expect(
      shouldCommitPendingBind({
        pendingBind: { timestamp: 900, accountPrefix: '' },
        from,
        to,
        targetHasExistingRecord: false,
        now: 1500,
      }),
    ).toBe(true);

    // Target already has a saved record -> must NOT overwrite
    expect(
      shouldCommitPendingBind({
        pendingBind: { timestamp: 900, accountPrefix: '' },
        from,
        to,
        targetHasExistingRecord: true,
        now: 1500,
      }),
    ).toBe(false);
  });
});

describe('storage: per-conversation keys & LRU pruning', () => {
  it('prunes oldest conv:* keys when exceeding limit while keeping config', async () => {
    const storage = createMemoryStorage();
    await storage.set({ config: createDefaultConfig() });
    await saveConversationState('app:1', { groupId: 'g1' }, storage, 2);
    await new Promise((r) => setTimeout(r, 5));
    await saveConversationState('app:2', { groupId: 'g2' }, storage, 2);
    await new Promise((r) => setTimeout(r, 5));
    await saveConversationState('app:3', { groupId: 'g3' }, storage, 2);

    expect(await loadConversationState('app:1', storage)).toBeNull();
    expect((await loadConversationState('app:2', storage))?.groupId).toBe('g2');
    expect((await loadConversationState('app:3', storage))?.groupId).toBe('g3');

    const expired = selectExpiredConversationKeys(
      {
        config: {},
        [convStorageKey('a')]: { updatedAt: 10 },
        [convStorageKey('b')]: { updatedAt: 20 },
        [convStorageKey('c')]: { updatedAt: 30 },
      },
      2,
    );
    expect(expired).toEqual([convStorageKey('a')]);
  });
});
