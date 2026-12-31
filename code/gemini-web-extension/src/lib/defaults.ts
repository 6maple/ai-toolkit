import { DEFAULT_SKILL_LOAD_TEMPLATE } from './slash';
import type {
  ActionType,
  ExtensionConfig,
  PreSendShortcutItem,
  ShortcutGroup,
  ShortcutItem,
} from './types';

const VALID_TYPES = new Set<ActionType>(['copy', 'append', 'template', 'pre-send']);

export function createId(prefix: string): string {
  const random =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().slice(0, 8)
      : Math.random().toString(36).slice(2, 10);
  return `${prefix}_${random}`;
}

export function createDefaultConfig(): ExtensionConfig {
  const items: ShortcutItem[] = [
    {
      id: 'item_copy_example',
      label: '项目路径',
      type: 'copy',
      content: '当前项目根目录：D:\\Workspace\\your-project',
    },
    {
      id: 'item_append_example',
      label: '先给方案',
      type: 'append',
      content: '请先给出简洁方案和风险评估，等我确认后再动手修改。',
    },
    {
      id: 'item_template_example',
      label: '深度审查',
      type: 'template',
      content: '请以批判性视角审查以下内容，优先指出真实风险和更简做法：\n\n{{input}}',
    },
    {
      id: 'item_presend_example',
      label: '自动前缀',
      type: 'pre-send',
      content: '[请结合当前项目上下文回答]',
      defaultEnabled: false,
    },
  ];

  const groups: ShortcutGroup[] = [
    {
      id: 'group_general',
      name: '通用',
      itemIds: items.map((item) => item.id),
    },
  ];

  return {
    version: 1,
    defaultGroupId: 'group_general',
    skillLoadTemplate: DEFAULT_SKILL_LOAD_TEMPLATE,
    items,
    groups,
  };
}

function normalizeItem(raw: unknown): ShortcutItem | null {
  if (!raw || typeof raw !== 'object') return null;
  const candidate = raw as Record<string, unknown>;
  const id = typeof candidate.id === 'string' ? candidate.id.trim() : '';
  const label = typeof candidate.label === 'string' ? candidate.label.trim() : '';
  const type = candidate.type as ActionType;
  const content = typeof candidate.content === 'string' ? candidate.content : '';

  if (!id || !label || !VALID_TYPES.has(type)) return null;

  if (type === 'pre-send') {
    return {
      id,
      label,
      type: 'pre-send',
      content,
      defaultEnabled: Boolean(candidate.defaultEnabled),
    };
  }

  return {
    id,
    label,
    type,
    content,
  };
}

export function normalizeConfig(raw: unknown): ExtensionConfig {
  if (!raw || typeof raw !== 'object') {
    return createDefaultConfig();
  }

  const obj = raw as Record<string, unknown>;
  const rawItems = Array.isArray(obj.items) ? obj.items : [];
  const items: ShortcutItem[] = [];
  const itemIds = new Set<string>();

  for (const entry of rawItems) {
    const normalized = normalizeItem(entry);
    if (!normalized || itemIds.has(normalized.id)) continue;
    itemIds.add(normalized.id);
    items.push(normalized);
  }

  const rawGroups = Array.isArray(obj.groups) ? obj.groups : [];
  const groups: ShortcutGroup[] = [];
  const groupIds = new Set<string>();

  for (const entry of rawGroups) {
    if (!entry || typeof entry !== 'object') continue;
    const candidate = entry as Record<string, unknown>;
    const id = typeof candidate.id === 'string' ? candidate.id.trim() : '';
    const name = typeof candidate.name === 'string' ? candidate.name.trim() : '';
    if (!id || !name || groupIds.has(id)) continue;

    const rawRefs = Array.isArray(candidate.itemIds) ? candidate.itemIds : [];
    const uniqueRefs: string[] = [];
    const seenRefs = new Set<string>();
    for (const ref of rawRefs) {
      if (typeof ref !== 'string') continue;
      if (!itemIds.has(ref) || seenRefs.has(ref)) continue;
      seenRefs.add(ref);
      uniqueRefs.push(ref);
    }

    groupIds.add(id);
    groups.push({ id, name, itemIds: uniqueRefs });
  }

  if (groups.length === 0) {
    groups.push({
      id: 'group_general',
      name: '通用',
      itemIds: items.map((item) => item.id),
    });
  }

  const rawDefaultGroupId =
    typeof obj.defaultGroupId === 'string' ? obj.defaultGroupId.trim() : '';
  const defaultGroupId = groups.some((g) => g.id === rawDefaultGroupId)
    ? rawDefaultGroupId
    : groups[0]!.id;

  const skillLoadTemplate =
    typeof obj.skillLoadTemplate === 'string' && obj.skillLoadTemplate.length > 0
      ? obj.skillLoadTemplate
      : DEFAULT_SKILL_LOAD_TEMPLATE;

  return {
    version: 1,
    defaultGroupId,
    skillLoadTemplate,
    items,
    groups,
  };
}

export function parseImportedConfig(
  jsonText: string,
): { ok: true; config: ExtensionConfig } | { ok: false; error: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return { ok: false, error: 'JSON 格式无效，无法解析。' };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, error: '配置根节点必须是 JSON 对象。' };
  }

  const obj = parsed as Record<string, unknown>;
  if (!Array.isArray(obj.items) || !Array.isArray(obj.groups)) {
    return { ok: false, error: '配置缺少必需的 items 或 groups 数组字段。' };
  }

  return { ok: true, config: normalizeConfig(parsed) };
}

export function resolveActiveGroup(
  config: ExtensionConfig,
  groupId?: string,
): ShortcutGroup {
  if (groupId) {
    const found = config.groups.find((g) => g.id === groupId);
    if (found) return found;
  }
  const fallback = config.groups.find((g) => g.id === config.defaultGroupId);
  return fallback ?? config.groups[0]!;
}

export function getGroupItems(
  config: ExtensionConfig,
  group: ShortcutGroup,
): ShortcutItem[] {
  const byId = new Map(config.items.map((item) => [item.id, item]));
  const result: ShortcutItem[] = [];
  for (const id of group.itemIds) {
    const item = byId.get(id);
    if (item) result.push(item);
  }
  return result;
}

export function resolvePreSendEnabled(
  item: PreSendShortcutItem,
  sparseToggles?: Record<string, boolean>,
): boolean {
  if (sparseToggles && Object.prototype.hasOwnProperty.call(sparseToggles, item.id)) {
    return Boolean(sparseToggles[item.id]);
  }
  return item.defaultEnabled;
}

export function deleteItemFromConfig(
  config: ExtensionConfig,
  itemId: string,
): ExtensionConfig {
  return {
    ...config,
    items: config.items.filter((item) => item.id !== itemId),
    groups: config.groups.map((group) => ({
      ...group,
      itemIds: group.itemIds.filter((id) => id !== itemId),
    })),
  };
}

export function deleteGroupFromConfig(
  config: ExtensionConfig,
  groupId: string,
): ExtensionConfig {
  if (config.groups.length <= 1) return config;
  const remaining = config.groups.filter((group) => group.id !== groupId);
  if (remaining.length === 0) return config;
  const defaultGroupId = remaining.some((g) => g.id === config.defaultGroupId)
    ? config.defaultGroupId
    : remaining[0]!.id;
  return {
    ...config,
    defaultGroupId,
    groups: remaining,
  };
}
