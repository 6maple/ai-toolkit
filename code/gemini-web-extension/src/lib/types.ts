export type ActionType = 'copy' | 'append' | 'template' | 'pre-send';

interface ShortcutItemBase {
  id: string;
  label: string;
  content: string;
}

export interface CopyShortcutItem extends ShortcutItemBase {
  type: 'copy';
}

export interface AppendShortcutItem extends ShortcutItemBase {
  type: 'append';
}

export interface TemplateShortcutItem extends ShortcutItemBase {
  type: 'template';
}

export interface PreSendShortcutItem extends ShortcutItemBase {
  type: 'pre-send';
  defaultEnabled: boolean;
}

export type ShortcutItem =
  | CopyShortcutItem
  | AppendShortcutItem
  | TemplateShortcutItem
  | PreSendShortcutItem;

export interface ShortcutGroup {
  id: string;
  name: string;
  itemIds: string[];
}

export interface ExtensionConfig {
  version: 1;
  defaultGroupId: string;
  skillLoadTemplate: string;
  items: ShortcutItem[];
  groups: ShortcutGroup[];
}

export interface ConversationState {
  groupId?: string;
  /** Sparse user overrides only; unset items dynamically read item.defaultEnabled */
  toggles?: Record<string, boolean>;
  updatedAt: number;
}

export interface LocalSkill {
  name: string;
  description: string;
  path: string;
}

export interface LocalSkillsResponse {
  ok: boolean;
  skills: LocalSkill[];
  error?: string;
}

export type RuntimeMessage =
  | { type: 'OPEN_OPTIONS' }
  | { type: 'FETCH_LOCAL_SKILLS' };
