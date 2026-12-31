import {
  ArrowDown,
  ArrowUp,
  Check,
  Download,
  FolderKanban,
  Library,
  Plus,
  RotateCcw,
  Save,
  Search,
  Star,
  Terminal,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ACTION_META, ActionIcon } from '@/components/ActionIcon';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import {
  createDefaultConfig,
  createId,
  deleteGroupFromConfig,
  deleteItemFromConfig,
  getGroupItems,
  parseImportedConfig,
} from '@/lib/defaults';
import {
  DEFAULT_SKILL_LOAD_TEMPLATE,
  renderLocalSkillTemplate,
} from '@/lib/slash';
import { loadConfig, saveConfig, subscribeConfigChanges } from '@/lib/storage';
import type {
  ActionType,
  ExtensionConfig,
  LocalSkill,
  ShortcutGroup,
  ShortcutItem,
} from '@/lib/types';

const ACTION_TYPES: ActionType[] = ['copy', 'append', 'template', 'pre-send'];

const PREVIEW_SKILL: LocalSkill = {
  name: 'demo-skill',
  description: '示例本地 Skill 说明',
  path: '~/.agents/skills/demo-skill/SKILL.md',
};

const SKILL_TEMPLATE_VARS: ReadonlyArray<{ token: string; hint: string }> = [
  { token: '{{path}}', hint: 'SKILL.md 完整路径' },
  { token: '{{name}}', hint: 'Skill 名称' },
  { token: '{{description}}', hint: 'Skill 描述' },
  { token: '{{cursor}}', hint: '插入后光标位置' },
];

interface ItemDraft {
  id: string;
  isNew: boolean;
  label: string;
  type: ActionType;
  content: string;
  defaultEnabled: boolean;
  groupIds: string[];
}

function draftFromItem(item: ShortcutItem, groups: ShortcutGroup[]): ItemDraft {
  return {
    id: item.id,
    isNew: false,
    label: item.label,
    type: item.type,
    content: item.content,
    defaultEnabled: item.type === 'pre-send' ? item.defaultEnabled : false,
    groupIds: groups.filter((g) => g.itemIds.includes(item.id)).map((g) => g.id),
  };
}

function isItemDraftDirty(
  draft: ItemDraft | null,
  config: ExtensionConfig,
): boolean {
  if (!draft) return false;
  if (draft.isNew) return true;
  const saved = config.items.find((i) => i.id === draft.id);
  if (!saved) return true;
  const savedDefault = saved.type === 'pre-send' ? saved.defaultEnabled : false;
  const savedGroupIds = config.groups
    .filter((g) => g.itemIds.includes(saved.id))
    .map((g) => g.id);
  if (draft.label !== saved.label) return true;
  if (draft.type !== saved.type) return true;
  if (draft.content !== saved.content) return true;
  if (draft.type === 'pre-send' && draft.defaultEnabled !== savedDefault) {
    return true;
  }
  if (draft.groupIds.length !== savedGroupIds.length) return true;
  return draft.groupIds.some((id) => !savedGroupIds.includes(id));
}

export function OptionsApp() {
  const [config, setConfig] = useState<ExtensionConfig>(() => createDefaultConfig());
  const [loaded, setLoaded] = useState(false);
  const [itemDraft, setItemDraft] = useState<ItemDraft | null>(null);
  const [selectedGroupId, setSelectedGroupId] = useState<string>('');
  const [groupNameDraft, setGroupNameDraft] = useState<string>('');
  const [skillTemplateDraft, setSkillTemplateDraft] = useState<string>(
    DEFAULT_SKILL_LOAD_TEMPLATE,
  );
  const [searchQuery, setSearchQuery] = useState('');
  const [typeFilter, setTypeFilter] = useState<ActionType | 'all'>('all');
  const [confirmDeleteItemId, setConfirmDeleteItemId] = useState<string | null>(null);
  const [confirmDeleteGroupId, setConfirmDeleteGroupId] = useState<string | null>(null);
  const [toast, setToast] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const itemNameInputRef = useRef<HTMLInputElement>(null);
  const groupNameInputRef = useRef<HTMLInputElement>(null);
  const skillTemplateRef = useRef<HTMLTextAreaElement>(null);

  const showToast = (text: string, kind: 'ok' | 'err' = 'ok') => {
    setToast({ kind, text });
    window.setTimeout(() => {
      setToast((prev) => (prev?.text === text ? null : prev));
    }, 2600);
  };

  useEffect(() => {
    let active = true;
    void loadConfig().then((initial) => {
      if (!active) return;
      setConfig(initial);
      const firstItem = initial.items[0];
      setItemDraft(firstItem ? draftFromItem(firstItem, initial.groups) : null);
      setSelectedGroupId(initial.defaultGroupId);
      const defaultGroup =
        initial.groups.find((g) => g.id === initial.defaultGroupId) ??
        initial.groups[0];
      setGroupNameDraft(defaultGroup?.name ?? '');
      setSkillTemplateDraft(initial.skillLoadTemplate);
      setLoaded(true);
    });

    const unsubscribe = subscribeConfigChanges((next) => {
      setConfig(next);
    });

    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  const persist = async (next: ExtensionConfig): Promise<ExtensionConfig | null> => {
    try {
      const saved = await saveConfig(next);
      setConfig(saved);
      return saved;
    } catch {
      showToast('保存配置失败，请重试', 'err');
      return null;
    }
  };

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return config.items.filter((item) => {
      if (typeFilter !== 'all' && item.type !== typeFilter) return false;
      if (!q) return true;
      return (
        item.label.toLowerCase().includes(q) ||
        item.content.toLowerCase().includes(q)
      );
    });
  }, [config.items, searchQuery, typeFilter]);

  const selectedGroup =
    config.groups.find((group) => group.id === selectedGroupId) ??
    config.groups[0]!;

  const groupCountsByItemId = useMemo(() => {
    const counts = new Map<string, number>();
    for (const group of config.groups) {
      for (const id of group.itemIds) {
        counts.set(id, (counts.get(id) ?? 0) + 1);
      }
    }
    return counts;
  }, [config.groups]);

  const itemDirty = isItemDraftDirty(itemDraft, config);
  const itemLabelEmpty = itemDraft !== null && itemDraft.label.trim().length === 0;

  const groupNameDirty = groupNameDraft !== selectedGroup.name;
  const groupNameEmpty = groupNameDraft.trim().length === 0;

  const handleSelectItem = (item: ShortcutItem) => {
    setItemDraft(draftFromItem(item, config.groups));
    setConfirmDeleteItemId(null);
  };

  const handleStartNewItem = () => {
    setItemDraft({
      id: createId('item'),
      isNew: true,
      label: '',
      type: 'append',
      content: '',
      defaultEnabled: false,
      groupIds: [selectedGroup.id],
    });
    setConfirmDeleteItemId(null);
    window.requestAnimationFrame(() => itemNameInputRef.current?.focus());
  };

  const handleSaveItemDraft = async () => {
    if (!itemDraft) return;
    const trimmedLabel = itemDraft.label.trim();
    if (!trimmedLabel) {
      itemNameInputRef.current?.focus();
      showToast('请先填写显示名称', 'err');
      return;
    }

    const nextItem: ShortcutItem =
      itemDraft.type === 'pre-send'
        ? {
            id: itemDraft.id,
            label: trimmedLabel,
            type: 'pre-send',
            content: itemDraft.content,
            defaultEnabled: itemDraft.defaultEnabled,
          }
        : {
            id: itemDraft.id,
            label: trimmedLabel,
            type: itemDraft.type,
            content: itemDraft.content,
          };

    const exists = config.items.some((i) => i.id === nextItem.id);
    const nextItems = exists
      ? config.items.map((i) => (i.id === nextItem.id ? nextItem : i))
      : [nextItem, ...config.items];

    const targetGroupSet = new Set(itemDraft.groupIds);
    const nextGroups = config.groups.map((group) => {
      const hasItem = group.itemIds.includes(nextItem.id);
      const shouldHave = targetGroupSet.has(group.id);
      if (hasItem === shouldHave) return group;
      return {
        ...group,
        itemIds: shouldHave
          ? [...group.itemIds, nextItem.id]
          : group.itemIds.filter((id) => id !== nextItem.id),
      };
    });

    const saved = await persist({
      ...config,
      items: nextItems,
      groups: nextGroups,
    });
    if (saved) {
      const persistedItem = saved.items.find((i) => i.id === nextItem.id);
      setItemDraft(
        persistedItem ? draftFromItem(persistedItem, saved.groups) : null,
      );
      showToast(exists ? '已保存快捷项修改' : '已新建并保存快捷项');
    }
  };

  const handleResetItemDraft = () => {
    if (!itemDraft) return;
    if (itemDraft.isNew) {
      const fallback = config.items[0];
      setItemDraft(fallback ? draftFromItem(fallback, config.groups) : null);
      return;
    }
    const saved = config.items.find((i) => i.id === itemDraft.id);
    setItemDraft(saved ? draftFromItem(saved, config.groups) : null);
  };

  const handleDeleteItem = async (itemId: string) => {
    const next = deleteItemFromConfig(config, itemId);
    const saved = await persist(next);
    setConfirmDeleteItemId(null);
    if (saved) {
      const first = saved.items[0];
      setItemDraft(first ? draftFromItem(first, saved.groups) : null);
      showToast('已删除快捷项并清理各分组引用');
    }
  };

  const handleSelectGroup = (group: ShortcutGroup) => {
    setSelectedGroupId(group.id);
    setGroupNameDraft(group.name);
    setConfirmDeleteGroupId(null);
  };

  const handleCreateGroup = async () => {
    const newGroup: ShortcutGroup = {
      id: createId('group'),
      name: `项目分组 ${config.groups.length + 1}`,
      itemIds: [],
    };
    const saved = await persist({
      ...config,
      groups: [...config.groups, newGroup],
    });
    if (saved) {
      setSelectedGroupId(newGroup.id);
      setGroupNameDraft(newGroup.name);
      setConfirmDeleteGroupId(null);
      showToast('已新建分组');
    }
  };

  const handleSaveGroupName = async () => {
    const trimmed = groupNameDraft.trim();
    if (!trimmed) {
      groupNameInputRef.current?.focus();
      showToast('请先填写分组名称', 'err');
      return;
    }
    const saved = await persist({
      ...config,
      groups: config.groups.map((g) =>
        g.id === selectedGroup.id ? { ...g, name: trimmed } : g,
      ),
    });
    if (saved) {
      setGroupNameDraft(trimmed);
      showToast('已保存分组名称');
    }
  };

  const handleSetDefaultGroup = async (groupId: string) => {
    const saved = await persist({ ...config, defaultGroupId: groupId });
    if (saved) showToast('已设为新会话默认分组');
  };

  const handleDeleteGroup = async (groupId: string) => {
    if (config.groups.length <= 1) return;
    const next = deleteGroupFromConfig(config, groupId);
    const saved = await persist(next);
    setConfirmDeleteGroupId(null);
    if (saved) {
      const nextGroup =
        saved.groups.find((g) => g.id === saved.defaultGroupId) ??
        saved.groups[0]!;
      setSelectedGroupId(nextGroup.id);
      setGroupNameDraft(nextGroup.name);
      if (itemDraft) {
        setItemDraft({
          ...itemDraft,
          groupIds: itemDraft.groupIds.filter((id) => id !== groupId),
        });
      }
      showToast('已删除分组');
    }
  };

  const handleToggleItemInGroup = async (itemId: string, groupId: string) => {
    const saved = await persist({
      ...config,
      groups: config.groups.map((group) => {
        if (group.id !== groupId) return group;
        const exists = group.itemIds.includes(itemId);
        return {
          ...group,
          itemIds: exists
            ? group.itemIds.filter((id) => id !== itemId)
            : [...group.itemIds, itemId],
        };
      }),
    });
    if (saved && itemDraft && itemDraft.id === itemId && !itemDraft.isNew) {
      const updated = saved.items.find((i) => i.id === itemId);
      if (updated && !itemDirty) {
        setItemDraft(draftFromItem(updated, saved.groups));
      }
    }
  };

  const handleMoveItemInGroup = async (
    groupId: string,
    index: number,
    delta: -1 | 1,
  ) => {
    const group = config.groups.find((g) => g.id === groupId);
    if (!group) return;
    const targetIndex = index + delta;
    if (targetIndex < 0 || targetIndex >= group.itemIds.length) return;

    const reordered = [...group.itemIds];
    const [moved] = reordered.splice(index, 1);
    reordered.splice(targetIndex, 0, moved!);

    await persist({
      ...config,
      groups: config.groups.map((g) =>
        g.id === groupId ? { ...g, itemIds: reordered } : g,
      ),
    });
  };

  const handleExportJson = () => {
    const blob = new Blob([JSON.stringify(config, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `gemini-prompt-bar-config-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast('已导出 JSON 配置文件');
  };

  const handleImportFile = async (file: File | undefined) => {
    if (!file) return;
    const text = await file.text();
    const parsed = parseImportedConfig(text);
    if (!parsed.ok) {
      showToast(parsed.error, 'err');
      return;
    }
    const saved = await persist(parsed.config);
    if (saved) {
      const first = saved.items[0];
      setItemDraft(first ? draftFromItem(first, saved.groups) : null);
      const defGroup =
        saved.groups.find((g) => g.id === saved.defaultGroupId) ??
        saved.groups[0]!;
      setSelectedGroupId(defGroup.id);
      setGroupNameDraft(defGroup.name);
      setSkillTemplateDraft(saved.skillLoadTemplate);
      showToast(
        `已导入 ${saved.items.length} 个快捷项、${saved.groups.length} 个分组`,
      );
    }
  };

  const skillTemplateDirty = skillTemplateDraft !== config.skillLoadTemplate;
  const skillTemplatePreview = useMemo(
    () => renderLocalSkillTemplate(PREVIEW_SKILL, skillTemplateDraft),
    [skillTemplateDraft],
  );

  const handleInsertSkillTemplateVar = (token: string) => {
    const el = skillTemplateRef.current;
    if (!el) {
      setSkillTemplateDraft((prev) => `${prev}${token}`);
      return;
    }
    const start = el.selectionStart ?? skillTemplateDraft.length;
    const end = el.selectionEnd ?? skillTemplateDraft.length;
    const next = `${skillTemplateDraft.slice(0, start)}${token}${skillTemplateDraft.slice(end)}`;
    setSkillTemplateDraft(next);
    const nextCaret = start + token.length;
    window.requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(nextCaret, nextCaret);
    });
  };

  const handleSaveSkillTemplate = async () => {
    if (skillTemplateDraft.length === 0) {
      showToast('模板不能为空', 'err');
      return;
    }
    const saved = await persist({
      ...config,
      skillLoadTemplate: skillTemplateDraft,
    });
    if (saved) {
      setSkillTemplateDraft(saved.skillLoadTemplate);
      showToast('已保存斜杠 Skill 模板');
    }
  };

  const handleResetSkillTemplate = async () => {
    const saved = await persist({
      ...config,
      skillLoadTemplate: DEFAULT_SKILL_LOAD_TEMPLATE,
    });
    if (saved) {
      setSkillTemplateDraft(saved.skillLoadTemplate);
      showToast('已恢复默认斜杠 Skill 模板');
    }
  };

  const selectedGroupItems = getGroupItems(config, selectedGroup);
  const unassignedItems = config.items.filter(
    (item) => !selectedGroup.itemIds.includes(item.id),
  );

  if (!loaded) {
    return (
      <div className="flex min-h-screen items-center justify-center text-sm text-muted-foreground">
        正在加载配置...
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-5xl px-6 py-8">
      <header className="mb-6 flex flex-wrap items-center justify-between gap-4 border-b border-border pb-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-foreground">
            Gemini Prompt Bar
          </h1>
          <p className="mt-1 text-xs text-muted-foreground">
            共 {config.items.length} 个快捷项 · {config.groups.length} 个分组 ·
            编辑后点击「保存」写入本机存储并实时同步到 Gemini 页面
          </p>
        </div>

        <div className="flex items-center gap-2">
          <input
            ref={fileInputRef}
            type="file"
            accept="application/json,.json"
            className="hidden"
            onChange={(e) => {
              void handleImportFile(e.target.files?.[0]);
              e.target.value = '';
            }}
          />
          <Button
            variant="outline"
            size="sm"
            onClick={() => fileInputRef.current?.click()}
          >
            <Upload className="size-3.5" />
            导入 JSON
          </Button>
          <Button variant="outline" size="sm" onClick={handleExportJson}>
            <Download className="size-3.5" />
            导出 JSON
          </Button>
        </div>
      </header>

      {toast && (
        <div
          className={`mb-4 flex items-center justify-between rounded-lg border px-3.5 py-2 text-xs font-medium ${
            toast.kind === 'err'
              ? 'border-destructive/40 bg-destructive/10 text-destructive'
              : 'border-primary/30 bg-secondary text-secondary-foreground'
          }`}
        >
          <span>{toast.text}</span>
          <button
            type="button"
            className="cursor-pointer opacity-70 hover:opacity-100"
            onClick={() => setToast(null)}
          >
            <X className="size-3.5" />
          </button>
        </div>
      )}

      <Tabs defaultValue="items">
        <TabsList>
          <TabsTrigger value="items">
            <Library className="size-3.5" />
            快捷项库 ({config.items.length})
          </TabsTrigger>
          <TabsTrigger value="groups">
            <FolderKanban className="size-3.5" />
            分组编排 ({config.groups.length})
          </TabsTrigger>
          <TabsTrigger value="slash">
            <Terminal className="size-3.5" />
            增强输入
          </TabsTrigger>
        </TabsList>

        <TabsContent value="items">
          <div className="grid grid-cols-1 gap-5 md:grid-cols-[300px_1fr]">
            {/* Left item list */}
            <div className="flex flex-col gap-3 rounded-xl border border-border bg-card p-3.5">
              <div className="flex items-center gap-2">
                <div className="relative flex-1">
                  <Search className="pointer-events-none absolute left-2.5 top-2.5 size-4 text-muted-foreground" />
                  <Input
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="搜索标题或内容..."
                    className="pl-8"
                  />
                </div>
                <Button size="sm" onClick={handleStartNewItem}>
                  <Plus className="size-3.5" />
                  新建
                </Button>
              </div>

              <div className="flex flex-wrap gap-1">
                <button
                  type="button"
                  onClick={() => setTypeFilter('all')}
                  className={`cursor-pointer rounded-md px-2 py-1 text-xs font-medium transition-colors ${
                    typeFilter === 'all'
                      ? 'bg-secondary text-secondary-foreground'
                      : 'text-muted-foreground hover:bg-muted'
                  }`}
                >
                  全部
                </button>
                {ACTION_TYPES.map((t) => (
                  <button
                    key={t}
                    type="button"
                    onClick={() => setTypeFilter(t)}
                    className={`inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-xs font-medium transition-colors ${
                      typeFilter === t
                        ? 'bg-secondary text-secondary-foreground'
                        : 'text-muted-foreground hover:bg-muted'
                    }`}
                  >
                    <ActionIcon type={t} className="size-3" />
                    {ACTION_META[t].shortLabel}
                  </button>
                ))}
              </div>

              <div className="flex max-h-[520px] flex-col gap-1.5 overflow-y-auto pr-0.5">
                {itemDraft?.isNew && (
                  <div className="flex flex-col gap-1 rounded-lg border border-dashed border-primary/60 bg-secondary/40 px-3 py-2 text-left">
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex min-w-0 items-center gap-1.5 text-sm font-medium text-foreground">
                        <ActionIcon
                          type={itemDraft.type}
                          className="size-3.5 shrink-0 text-primary"
                        />
                        <span className="truncate">
                          {itemDraft.label.trim() || '（未命名新建项）'}
                        </span>
                      </span>
                      <span className="shrink-0 rounded bg-primary/15 px-1.5 py-0.5 text-[11px] text-primary">
                        未保存
                      </span>
                    </div>
                  </div>
                )}

                {filteredItems.length === 0 && !itemDraft?.isNew ? (
                  <p className="py-8 text-center text-xs text-muted-foreground">
                    暂无匹配的快捷项
                  </p>
                ) : (
                  filteredItems.map((item) => {
                    const active = !itemDraft?.isNew && itemDraft?.id === item.id;
                    const groupCount = groupCountsByItemId.get(item.id) ?? 0;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => handleSelectItem(item)}
                        className={`flex w-full cursor-pointer flex-col gap-1 rounded-lg border px-3 py-2 text-left transition-colors ${
                          active
                            ? 'border-primary/50 bg-secondary/60'
                            : 'border-transparent hover:bg-muted/70'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="inline-flex min-w-0 items-center gap-1.5 text-sm font-medium text-foreground">
                            <ActionIcon
                              type={item.type}
                              className="size-3.5 shrink-0 text-primary"
                            />
                            <span className="truncate">{item.label}</span>
                          </span>
                          <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">
                            {groupCount} 组
                          </span>
                        </div>
                        <p className="line-clamp-1 text-xs text-muted-foreground">
                          {item.content || '（空内容）'}
                        </p>
                      </button>
                    );
                  })
                )}
              </div>
            </div>

            {/* Right item editor */}
            <div className="rounded-xl border border-border bg-card p-5">
              {!itemDraft ? (
                <div className="flex h-64 flex-col items-center justify-center gap-3 text-sm text-muted-foreground">
                  <p>点击左侧「新建」创建第一条快捷提示词</p>
                  <Button size="sm" onClick={handleStartNewItem}>
                    <Plus className="size-3.5" />
                    新建快捷项
                  </Button>
                </div>
              ) : (
                <div className="flex flex-col gap-5">
                  <div>
                    <label className="mb-1.5 block text-xs font-medium text-muted-foreground">
                      显示名称（快捷栏胶囊标题）
                    </label>
                    <Input
                      ref={itemNameInputRef}
                      value={itemDraft.label}
                      onChange={(e) =>
                        setItemDraft({ ...itemDraft, label: e.target.value })
                      }
                      aria-invalid={itemLabelEmpty}
                      placeholder="例如：ai-toolkit / 先给方案 / @lpc"
                      className={
                        itemLabelEmpty
                          ? 'border-destructive focus-visible:border-destructive focus-visible:ring-destructive/30'
                          : undefined
                      }
                    />
                    {itemLabelEmpty && (
                      <p className="mt-1.5 text-xs text-destructive">
                        请填写显示名称后再保存。
                      </p>
                    )}
                  </div>

                  <div>
                    <label className="mb-1.5 block text-xs font-medium text-muted-foreground">
                      动作类型（快捷栏以对应图标区分）
                    </label>
                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                      {ACTION_TYPES.map((t) => {
                        const active = itemDraft.type === t;
                        return (
                          <button
                            key={t}
                            type="button"
                            onClick={() => setItemDraft({ ...itemDraft, type: t })}
                            className={`flex cursor-pointer items-center justify-center gap-1.5 rounded-lg border px-2.5 py-2 text-xs font-medium transition-colors ${
                              active
                                ? 'border-primary bg-secondary text-secondary-foreground'
                                : 'border-border bg-card text-muted-foreground hover:bg-muted hover:text-foreground'
                            }`}
                          >
                            <ActionIcon type={t} className="size-3.5" />
                            {ACTION_META[t].label}
                          </button>
                        );
                      })}
                    </div>
                    <p className="mt-1.5 text-xs text-muted-foreground">
                      {ACTION_META[itemDraft.type].description}
                    </p>
                  </div>

                  {itemDraft.type === 'pre-send' && (
                    <label className="flex cursor-pointer items-center gap-2.5 rounded-lg border border-border bg-muted/50 px-3 py-2.5 text-xs">
                      <Checkbox
                        checked={itemDraft.defaultEnabled}
                        onCheckedChange={(checked) =>
                          setItemDraft({
                            ...itemDraft,
                            defaultEnabled: Boolean(checked),
                          })
                        }
                      />
                      <span className="font-medium text-foreground">
                        新会话默认开启此开关
                      </span>
                      <span className="text-muted-foreground">
                        （具体会话内可单独点关/点开）
                      </span>
                    </label>
                  )}

                  <div>
                    <div className="mb-1.5 flex items-center justify-between">
                      <label className="text-xs font-medium text-muted-foreground">
                        预设文本 / 模板内容
                      </label>
                      {(itemDraft.type === 'template' ||
                        itemDraft.type === 'pre-send') && (
                        <button
                          type="button"
                          onClick={() =>
                            setItemDraft({
                              ...itemDraft,
                              content: itemDraft.content.includes('{{input}}')
                                ? itemDraft.content
                                : `${itemDraft.content}${itemDraft.content ? '\n' : ''}{{input}}`,
                            })
                          }
                          className="cursor-pointer rounded bg-muted px-2 py-0.5 font-mono text-[11px] text-primary hover:bg-secondary"
                        >
                          + 插入 {'{{input}}'}
                        </button>
                      )}
                    </div>
                    <Textarea
                      rows={6}
                      value={itemDraft.content}
                      onChange={(e) =>
                        setItemDraft({ ...itemDraft, content: e.target.value })
                      }
                      placeholder={
                        itemDraft.type === 'template'
                          ? '例如：\n当前项目：ai-toolkit\n\n{{input}}\n\n请先给方案再动手。'
                          : itemDraft.type === 'pre-send'
                            ? '例如：@lpc（不写 {{input}} 默认加到最前面）'
                            : '输入要复制或追加的提示词文本...'
                      }
                      className="font-mono text-xs leading-relaxed"
                    />
                  </div>

                  <div>
                    <label className="mb-2 block text-xs font-medium text-muted-foreground">
                      所属分组（可多选，同一快捷项可出现在多个分组）
                    </label>
                    <div className="flex flex-wrap gap-2">
                      {config.groups.map((group) => {
                        const checked = itemDraft.groupIds.includes(group.id);
                        return (
                          <button
                            key={group.id}
                            type="button"
                            onClick={() =>
                              setItemDraft({
                                ...itemDraft,
                                groupIds: checked
                                  ? itemDraft.groupIds.filter(
                                      (id) => id !== group.id,
                                    )
                                  : [...itemDraft.groupIds, group.id],
                              })
                            }
                            className={`inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
                              checked
                                ? 'border-primary bg-secondary text-secondary-foreground'
                                : 'border-border bg-card text-muted-foreground hover:bg-muted'
                            }`}
                          >
                            {checked && <Check className="size-3" />}
                            {group.name}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
                    <div className="flex items-center gap-2">
                      <Button
                        size="sm"
                        disabled={itemLabelEmpty || !itemDirty}
                        onClick={() => void handleSaveItemDraft()}
                      >
                        <Save className="size-3.5" />
                        保存
                      </Button>
                      {itemDirty && (
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={handleResetItemDraft}
                        >
                          <RotateCcw className="size-3.5" />
                          {itemDraft.isNew ? '取消新建' : '放弃修改'}
                        </Button>
                      )}
                      {itemDirty && !itemLabelEmpty && (
                        <span className="text-xs text-muted-foreground">
                          有未保存更改
                        </span>
                      )}
                    </div>

                    {!itemDraft.isNew && (
                      <div className="flex items-center gap-3">
                        <span className="text-xs text-muted-foreground">
                          ID: <code className="font-mono">{itemDraft.id}</code>
                        </span>
                        {confirmDeleteItemId === itemDraft.id ? (
                          <div className="flex items-center gap-2">
                            <Button
                              variant="destructive"
                              size="xs"
                              onClick={() => void handleDeleteItem(itemDraft.id)}
                            >
                              确认删除
                            </Button>
                            <Button
                              variant="ghost"
                              size="xs"
                              onClick={() => setConfirmDeleteItemId(null)}
                            >
                              取消
                            </Button>
                          </div>
                        ) : (
                          <Button
                            variant="destructive"
                            size="xs"
                            onClick={() => setConfirmDeleteItemId(itemDraft.id)}
                          >
                            <Trash2 className="size-3.5" />
                            删除快捷项
                          </Button>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>
        </TabsContent>

        <TabsContent value="groups">
          <div className="grid grid-cols-1 gap-5 md:grid-cols-[260px_1fr]">
            {/* Left group list */}
            <div className="flex flex-col gap-3 rounded-xl border border-border bg-card p-3.5">
              <Button
                size="sm"
                onClick={() => void handleCreateGroup()}
                className="w-full"
              >
                <Plus className="size-3.5" />
                新建分组
              </Button>
              <div className="flex flex-col gap-1.5">
                {config.groups.map((group) => {
                  const active = group.id === selectedGroup.id;
                  const isDefault = group.id === config.defaultGroupId;
                  return (
                    <button
                      key={group.id}
                      type="button"
                      onClick={() => handleSelectGroup(group)}
                      className={`flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg border px-3 py-2 text-left text-sm transition-colors ${
                        active
                          ? 'border-primary/50 bg-secondary/60 font-medium text-foreground'
                          : 'border-transparent text-foreground hover:bg-muted/70'
                      }`}
                    >
                      <span className="flex min-w-0 items-center gap-1.5">
                        {isDefault && (
                          <Star className="size-3.5 shrink-0 fill-primary text-primary" />
                        )}
                        <span className="truncate">{group.name}</span>
                      </span>
                      <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">
                        {group.itemIds.length}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Right group editor */}
            <div className="flex flex-col gap-5 rounded-xl border border-border bg-card p-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-48 flex-1">
                  <label className="mb-1.5 block text-xs font-medium text-muted-foreground">
                    分组名称
                  </label>
                  <div className="flex items-center gap-2">
                    <Input
                      ref={groupNameInputRef}
                      value={groupNameDraft}
                      onChange={(e) => setGroupNameDraft(e.target.value)}
                      aria-invalid={groupNameEmpty}
                      placeholder="例如：ai-toolkit"
                      className={
                        groupNameEmpty
                          ? 'border-destructive focus-visible:border-destructive focus-visible:ring-destructive/30'
                          : undefined
                      }
                    />
                    <Button
                      size="sm"
                      disabled={groupNameEmpty || !groupNameDirty}
                      onClick={() => void handleSaveGroupName()}
                    >
                      <Save className="size-3.5" />
                      保存
                    </Button>
                  </div>
                  {groupNameEmpty && (
                    <p className="mt-1.5 text-xs text-destructive">
                      请填写分组名称后再保存。
                    </p>
                  )}
                </div>
                <div className="flex items-center gap-2 pt-5">
                  {selectedGroup.id !== config.defaultGroupId ? (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => void handleSetDefaultGroup(selectedGroup.id)}
                    >
                      <Star className="size-3.5" />
                      设为默认组
                    </Button>
                  ) : (
                    <span className="inline-flex h-8 items-center gap-1 rounded-lg bg-secondary px-2.5 text-xs font-medium text-secondary-foreground">
                      <Star className="size-3.5 fill-current" />
                      新会话默认组
                    </span>
                  )}

                  {config.groups.length > 1 &&
                    (confirmDeleteGroupId === selectedGroup.id ? (
                      <div className="flex items-center gap-1.5">
                        <Button
                          variant="destructive"
                          size="sm"
                          onClick={() => void handleDeleteGroup(selectedGroup.id)}
                        >
                          确认删除
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => setConfirmDeleteGroupId(null)}
                        >
                          取消
                        </Button>
                      </div>
                    ) : (
                      <Button
                        variant="destructive"
                        size="sm"
                        onClick={() => setConfirmDeleteGroupId(selectedGroup.id)}
                      >
                        <Trash2 className="size-3.5" />
                        删除
                      </Button>
                    ))}
                </div>
              </div>

              {/* Live bar preview */}
              <div className="rounded-lg border border-border bg-muted/40 p-3">
                <p className="mb-2 text-[11px] font-medium text-muted-foreground">
                  Gemini 输入框下方单排效果预览
                </p>
                <div className="flex items-center gap-2 overflow-x-auto pb-0.5">
                  <span className="inline-flex h-7 shrink-0 items-center rounded-full border border-border bg-card px-2.5 text-xs font-medium text-foreground">
                    ▾ {groupNameDraft.trim() || selectedGroup.name}
                  </span>
                  <span className="h-4 w-px shrink-0 bg-border" />
                  {selectedGroupItems.length === 0 ? (
                    <span className="text-xs text-muted-foreground">
                      （本组暂无快捷项，从下方添加）
                    </span>
                  ) : (
                    selectedGroupItems.map((item) => {
                      const activePreview =
                        item.type === 'pre-send' && item.defaultEnabled;
                      return (
                        <span
                          key={item.id}
                          className={`inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full border px-2.5 text-xs ${
                            activePreview
                              ? 'border-primary bg-secondary text-secondary-foreground'
                              : 'border-border bg-card text-foreground'
                          }`}
                        >
                          <ActionIcon type={item.type} className="size-3" />
                          {item.label}
                        </span>
                      );
                    })
                  )}
                </div>
              </div>

              {/* Ordered items in this group */}
              <div>
                <h3 className="mb-2 text-xs font-medium text-muted-foreground">
                  本组快捷项（按从左到右顺序平铺）
                </h3>
                {selectedGroupItems.length === 0 ? (
                  <p className="rounded-lg border border-dashed border-border py-6 text-center text-xs text-muted-foreground">
                    还没有加入任何快捷项
                  </p>
                ) : (
                  <div className="flex flex-col gap-1.5">
                    {selectedGroupItems.map((item, idx) => (
                      <div
                        key={item.id}
                        className="flex items-center justify-between gap-3 rounded-lg border border-border bg-background/60 px-3 py-2"
                      >
                        <div className="flex min-w-0 items-center gap-2">
                          <ActionIcon
                            type={item.type}
                            className="size-3.5 shrink-0 text-primary"
                          />
                          <span className="truncate text-sm font-medium text-foreground">
                            {item.label}
                          </span>
                          <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">
                            {ACTION_META[item.type].shortLabel}
                          </span>
                        </div>
                        <div className="flex shrink-0 items-center gap-1">
                          <Button
                            variant="ghost"
                            size="icon"
                            disabled={idx === 0}
                            onClick={() =>
                              void handleMoveItemInGroup(selectedGroup.id, idx, -1)
                            }
                            title="前移"
                          >
                            <ArrowUp className="size-3.5" />
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon"
                            disabled={idx === selectedGroupItems.length - 1}
                            onClick={() =>
                              void handleMoveItemInGroup(selectedGroup.id, idx, 1)
                            }
                            title="后移"
                          >
                            <ArrowDown className="size-3.5" />
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon"
                            onClick={() =>
                              void handleToggleItemInGroup(
                                item.id,
                                selectedGroup.id,
                              )
                            }
                            title="从本组移出（不删除快捷项本身）"
                          >
                            <X className="size-3.5" />
                          </Button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Remaining items from unified library */}
              <div>
                <h3 className="mb-2 text-xs font-medium text-muted-foreground">
                  点击加入本组的其他快捷项（支持跨组复用）
                </h3>
                {unassignedItems.length === 0 ? (
                  <p className="text-xs text-muted-foreground">
                    全部快捷项均已加入本组。
                  </p>
                ) : (
                  <div className="flex flex-wrap gap-2">
                    {unassignedItems.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() =>
                          void handleToggleItemInGroup(item.id, selectedGroup.id)
                        }
                        className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-dashed border-border bg-card px-3 py-1 text-xs text-foreground transition-colors hover:border-primary hover:bg-secondary/50"
                      >
                        <Plus className="size-3 text-primary" />
                        <ActionIcon
                          type={item.type}
                          className="size-3 text-muted-foreground"
                        />
                        {item.label}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        </TabsContent>

        <TabsContent value="slash">
          <div className="rounded-xl border border-border bg-card p-5">
            <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold text-foreground">
                  斜杠（/）装载本地 Skill 模板
                </h2>
                <p className="mt-1 text-xs text-muted-foreground">
                  在增强输入框中输入 <code className="rounded bg-muted px-1 py-0.5">/</code>{' '}
                  并选中本地 Skill 后，会按下方模板插入文本（保留末尾空格与换行）。
                </p>
              </div>
              <div className="flex items-center gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={skillTemplateDraft === DEFAULT_SKILL_LOAD_TEMPLATE}
                  onClick={() => void handleResetSkillTemplate()}
                >
                  <RotateCcw className="size-3.5" />
                  恢复默认
                </Button>
                <Button
                  size="sm"
                  disabled={!skillTemplateDirty || skillTemplateDraft.length === 0}
                  onClick={() => void handleSaveSkillTemplate()}
                >
                  <Save className="size-3.5" />
                  保存模板
                </Button>
              </div>
            </div>

            <div className="mb-3 flex flex-wrap items-center gap-1.5">
              <span className="text-xs text-muted-foreground">点击插入变量：</span>
              {SKILL_TEMPLATE_VARS.map((v) => (
                <button
                  key={v.token}
                  type="button"
                  onClick={() => handleInsertSkillTemplateVar(v.token)}
                  title={v.hint}
                  className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-border bg-muted/50 px-2 py-0.5 font-mono text-xs text-foreground transition-colors hover:border-primary hover:bg-secondary"
                >
                  <span>{v.token}</span>
                  <span className="font-sans text-[11px] text-muted-foreground">
                    {v.hint}
                  </span>
                </button>
              ))}
            </div>

            <Textarea
              ref={skillTemplateRef}
              rows={4}
              value={skillTemplateDraft}
              onChange={(e) => setSkillTemplateDraft(e.target.value)}
              placeholder={DEFAULT_SKILL_LOAD_TEMPLATE}
              className="font-mono text-xs"
            />

            <div className="mt-4 rounded-lg border border-border bg-muted/30 p-3">
              <div className="mb-1.5 flex items-center justify-between text-xs text-muted-foreground">
                <span>效果预览（示例 Skill：demo-skill）</span>
                <span>光标位置：第 {skillTemplatePreview.caretOffset} 字符</span>
              </div>
              <pre className="whitespace-pre-wrap break-all font-mono text-xs text-foreground">
                {skillTemplatePreview.text.slice(0, skillTemplatePreview.caretOffset)}
                <span className="inline-block h-3.5 w-0.5 align-middle bg-primary" />
                {skillTemplatePreview.text.slice(skillTemplatePreview.caretOffset)}
              </pre>
            </div>
          </div>
        </TabsContent>
      </Tabs>
    </div>
  );
}
