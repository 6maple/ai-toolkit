import { createDefaultConfig, normalizeConfig } from './defaults';
import type { ConversationState, ExtensionConfig } from './types';

export const CONFIG_STORAGE_KEY = 'config';
export const CONV_STORAGE_PREFIX = 'conv:';
export const MAX_CONVERSATION_RECORDS = 200;

export interface StorageAreaLike {
  get(keys?: string | string[] | null): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string | string[]): Promise<void>;
}

interface BrowserStorageGlobal {
  storage?: {
    local?: StorageAreaLike;
    onChanged?: {
      addListener(
        cb: (
          changes: Record<string, { oldValue?: unknown; newValue?: unknown }>,
          areaName: string,
        ) => void,
      ): void;
      removeListener(
        cb: (
          changes: Record<string, { oldValue?: unknown; newValue?: unknown }>,
          areaName: string,
        ) => void,
      ): void;
    };
  };
}

function getExtensionApi(): BrowserStorageGlobal | undefined {
  const g = globalThis as {
    browser?: BrowserStorageGlobal;
    chrome?: BrowserStorageGlobal;
  };
  return g.browser ?? g.chrome;
}

function getDefaultStorage(): StorageAreaLike {
  const area = getExtensionApi()?.storage?.local;
  if (!area) {
    throw new Error('Extension storage.local API is unavailable');
  }
  return area;
}

export function convStorageKey(conversationKey: string): string {
  return `${CONV_STORAGE_PREFIX}${conversationKey}`;
}

export function selectExpiredConversationKeys(
  allItems: Record<string, unknown>,
  maxRecords: number = MAX_CONVERSATION_RECORDS,
): string[] {
  const entries: Array<{ key: string; updatedAt: number }> = [];

  for (const [key, value] of Object.entries(allItems)) {
    if (!key.startsWith(CONV_STORAGE_PREFIX)) continue;
    const updatedAt =
      value && typeof value === 'object' && typeof (value as ConversationState).updatedAt === 'number'
        ? (value as ConversationState).updatedAt
        : 0;
    entries.push({ key, updatedAt });
  }

  if (entries.length <= maxRecords) return [];

  entries.sort((a, b) => a.updatedAt - b.updatedAt);
  return entries.slice(0, entries.length - maxRecords).map((entry) => entry.key);
}

export async function loadConfig(
  storage: StorageAreaLike = getDefaultStorage(),
): Promise<ExtensionConfig> {
  const result = await storage.get(CONFIG_STORAGE_KEY);
  const raw = result[CONFIG_STORAGE_KEY];
  if (!raw) return createDefaultConfig();
  return normalizeConfig(raw);
}

export async function saveConfig(
  config: ExtensionConfig,
  storage: StorageAreaLike = getDefaultStorage(),
): Promise<ExtensionConfig> {
  const normalized = normalizeConfig(config);
  await storage.set({ [CONFIG_STORAGE_KEY]: normalized });
  return normalized;
}

export async function loadConversationState(
  conversationKey: string,
  storage: StorageAreaLike = getDefaultStorage(),
): Promise<ConversationState | null> {
  const key = convStorageKey(conversationKey);
  const result = await storage.get(key);
  const raw = result[key];
  if (!raw || typeof raw !== 'object') return null;

  const candidate = raw as Record<string, unknown>;
  const toggles: Record<string, boolean> = {};
  if (candidate.toggles && typeof candidate.toggles === 'object') {
    for (const [itemId, val] of Object.entries(
      candidate.toggles as Record<string, unknown>,
    )) {
      if (typeof val === 'boolean') {
        toggles[itemId] = val;
      }
    }
  }

  return {
    groupId: typeof candidate.groupId === 'string' ? candidate.groupId : undefined,
    toggles: Object.keys(toggles).length > 0 ? toggles : undefined,
    updatedAt:
      typeof candidate.updatedAt === 'number' ? candidate.updatedAt : Date.now(),
  };
}

export async function saveConversationState(
  conversationKey: string,
  state: Omit<ConversationState, 'updatedAt'>,
  storage: StorageAreaLike = getDefaultStorage(),
  maxRecords: number = MAX_CONVERSATION_RECORDS,
): Promise<ConversationState> {
  const record: ConversationState = {
    ...(state.groupId ? { groupId: state.groupId } : {}),
    ...(state.toggles && Object.keys(state.toggles).length > 0
      ? { toggles: state.toggles }
      : {}),
    updatedAt: Date.now(),
  };

  await storage.set({ [convStorageKey(conversationKey)]: record });

  const all = await storage.get(null);
  const expiredKeys = selectExpiredConversationKeys(all, maxRecords);
  if (expiredKeys.length > 0) {
    await storage.remove(expiredKeys);
  }

  return record;
}

export function subscribeConfigChanges(
  onChange: (config: ExtensionConfig) => void,
): () => void {
  const storageEvents = getExtensionApi()?.storage?.onChanged;
  if (!storageEvents) return () => {};

  const listener = (
    changes: Record<string, { oldValue?: unknown; newValue?: unknown }>,
    areaName: string,
  ) => {
    if (areaName !== 'local') return;
    const change = changes[CONFIG_STORAGE_KEY];
    if (!change) return;
    onChange(normalizeConfig(change.newValue));
  };

  storageEvents.addListener(listener);
  return () => {
    storageEvents.removeListener(listener);
  };
}

export const OVERLAY_ENABLED_STORAGE_KEY = 'ui:overlayEnabled';

export async function loadOverlayEnabled(
  storage: StorageAreaLike = getDefaultStorage(),
): Promise<boolean> {
  const result = await storage.get(OVERLAY_ENABLED_STORAGE_KEY);
  return result[OVERLAY_ENABLED_STORAGE_KEY] === true;
}

export async function saveOverlayEnabled(
  enabled: boolean,
  storage: StorageAreaLike = getDefaultStorage(),
): Promise<void> {
  await storage.set({ [OVERLAY_ENABLED_STORAGE_KEY]: Boolean(enabled) });
}

export function subscribeOverlayEnabledChanges(
  onChange: (enabled: boolean) => void,
): () => void {
  const storageEvents = getExtensionApi()?.storage?.onChanged;
  if (!storageEvents) return () => {};

  const listener = (
    changes: Record<string, { oldValue?: unknown; newValue?: unknown }>,
    areaName: string,
  ) => {
    if (areaName !== 'local') return;
    const change = changes[OVERLAY_ENABLED_STORAGE_KEY];
    if (!change) return;
    onChange(change.newValue === true);
  };

  storageEvents.addListener(listener);
  return () => {
    storageEvents.removeListener(listener);
  };
}