import { createRoot, type Root } from 'react-dom/client';
import { applyAppend, applyTemplate, buildPreSendPlan } from '@/lib/actions';
import {
  parseGeminiLocation,
  shouldCommitPendingBind,
  type ParsedGeminiLocation,
  type PendingBindState,
} from '@/lib/conversation';
import {
  createDefaultConfig,
  getGroupItems,
  resolveActiveGroup,
  resolvePreSendEnabled,
} from '@/lib/defaults';
import {
  appendTextToEditor,
  applyTemplateToEditor,
  detectGeminiTheme,
  findBarMountAnchor,
  findPromptEditor,
  findSendButton,
  hasEditorAttachments,
  isAutocompleteMenuOpen,
  isSendButtonDisabled,
  isStopGeneratingButton,
  prependTextToEditor,
  readEditorText,
  replaceEditorText,
  syncHostWidthWithAnchor,
  waitForSendReadyAndClick,
  type GeminiTheme,
} from '@/lib/gemini-dom';
import {
  loadConfig,
  loadConversationState,
  saveConversationState,
  subscribeConfigChanges,
} from '@/lib/storage';
import type {
  ExtensionConfig,
  PreSendShortcutItem,
  RuntimeMessage,
  ShortcutItem,
} from '@/lib/types';
import '@/styles/content.css';
import { PromptBar } from './PromptBar';

export default defineContentScript({
  matches: ['https://gemini.google.com/*'],
  cssInjectionMode: 'ui',
  runAt: 'document_start',

  async main(ctx) {
    let config: ExtensionConfig = createDefaultConfig();
    let currentLocation: ParsedGeminiLocation = parseGeminiLocation(
      window.location.pathname,
    );
    let activeGroupId = config.defaultGroupId;
    let sparseToggles: Record<string, boolean> = {};
    let pendingBind: PendingBindState | null = null;
    let theme: GeminiTheme = 'light';

    // One-shot bypass flag to prevent re-entry loop when we re-trigger Send
    let bypassNextSend = false;
    let pendingPreSendInFlight = false;

    let reactRoot: Root | null = null;
    let mountedUi: Awaited<ReturnType<typeof createShadowRootUi>> | null = null;
    let mountedHost: HTMLElement | null = null;
    let isMounting = false;

    const persistCurrentConversation = async () => {
      if (currentLocation.kind !== 'conversation' || !currentLocation.key) return;
      await saveConversationState(currentLocation.key, {
        groupId: activeGroupId,
        toggles: sparseToggles,
      }).catch(() => {});
    };

    const loadStateForLocation = async (
      prevLoc: ParsedGeminiLocation,
      nextLoc: ParsedGeminiLocation,
    ) => {
      if (nextLoc.kind === 'conversation' && nextLoc.key) {
        const existing = await loadConversationState(nextLoc.key).catch(() => null);
        const commitPending = shouldCommitPendingBind({
          pendingBind,
          from: prevLoc,
          to: nextLoc,
          targetHasExistingRecord: existing !== null,
          now: Date.now(),
        });
        pendingBind = null;

        if (commitPending) {
          await saveConversationState(nextLoc.key, {
            groupId: activeGroupId,
            toggles: sparseToggles,
          }).catch(() => {});
        } else if (existing) {
          activeGroupId = resolveActiveGroup(config, existing.groupId).id;
          sparseToggles = existing.toggles ? { ...existing.toggles } : {};
        } else {
          activeGroupId = config.defaultGroupId;
          sparseToggles = {};
        }
      } else {
        // Navigated to a fresh /app or /gem/<gid> page
        pendingBind = null;
        activeGroupId = config.defaultGroupId;
        sparseToggles = {};
      }
      renderBar();
    };

    const getEnabledPreSendItems = (): PreSendShortcutItem[] => {
      const group = resolveActiveGroup(config, activeGroupId);
      const items = getGroupItems(config, group);
      return items.filter(
        (item): item is PreSendShortcutItem =>
          item.type === 'pre-send' && resolvePreSendEnabled(item, sparseToggles),
      );
    };

    const handleExecuteItem = async (item: ShortcutItem): Promise<boolean> => {
      if (item.type === 'copy') {
        try {
          await navigator.clipboard.writeText(item.content);
          return true;
        } catch {
          return false;
        }
      }

      const editor = findPromptEditor();
      if (!editor) return false;

      if (item.type === 'append') {
        const current = readEditorText(editor);
        const { textToAppend } = applyAppend(current, item.content);
        if (!textToAppend) return true;
        return appendTextToEditor(editor, textToAppend);
      }

      if (item.type === 'template') {
        const current = readEditorText(editor);
        const result = applyTemplate(current, item.content);
        return applyTemplateToEditor(editor, result);
      }

      return false;
    };

    const handleSelectGroup = (nextGroupId: string) => {
      activeGroupId = resolveActiveGroup(config, nextGroupId).id;
      void persistCurrentConversation();
      renderBar();
    };

    const handleTogglePreSend = (itemId: string, nextEnabled: boolean) => {
      sparseToggles = {
        ...sparseToggles,
        [itemId]: nextEnabled,
      };
      void persistCurrentConversation();
      renderBar();
    };

    const handleOpenSettings = () => {
      const msg: RuntimeMessage = { type: 'OPEN_OPTIONS' };
      void browser.runtime.sendMessage(msg).catch(() => {});
    };

    const renderBar = () => {
      if (!reactRoot) return;
      reactRoot.render(
        <PromptBar
          config={config}
          activeGroupId={activeGroupId}
          sparseToggles={sparseToggles}
          theme={theme}
          onSelectGroup={handleSelectGroup}
          onExecuteItem={handleExecuteItem}
          onTogglePreSend={handleTogglePreSend}
          onOpenSettings={handleOpenSettings}
        />,
      );
    };

    const ensureMounted = async () => {
      if (isMounting) return;

      const anchor = findBarMountAnchor();
      if (!anchor) return;

      if (mountedHost && document.contains(mountedHost)) {
        // Keep host width aligned if layout resized, and remove any stray duplicates
        syncHostWidthWithAnchor(mountedHost, anchor);
        for (const el of document.querySelectorAll('gemini-prompt-bar')) {
          if (el !== mountedHost) el.remove();
        }
        return;
      }

      isMounting = true;
      try {
        if (mountedUi) {
          mountedUi.remove();
          mountedUi = null;
          mountedHost = null;
          reactRoot = null;
        }
        for (const stale of document.querySelectorAll('gemini-prompt-bar')) {
          stale.remove();
        }

        const ui = await createShadowRootUi(ctx, {
          name: 'gemini-prompt-bar',
          position: 'inline',
          anchor: () => findBarMountAnchor() ?? anchor,
          append: 'after',
          mode: 'open',
          onMount(container, _shadow, shadowHost) {
            mountedHost = shadowHost;
            syncHostWidthWithAnchor(shadowHost, findBarMountAnchor() ?? anchor);
            const mountNode = document.createElement('div');
            container.append(mountNode);
            reactRoot = createRoot(mountNode);
            renderBar();
            return reactRoot;
          },
          onRemove(root) {
            root?.unmount();
            reactRoot = null;
            mountedHost = null;
          },
        });

        mountedUi = ui;
        ui.mount();
      } finally {
        isMounting = false;
      }
    };

    // Intercept Send click / Enter in capture phase ONLY when pre-send switches are active,
    // and also record `pendingBind` when sending from a fresh `/app` chat.
    const markPendingBindIfNewChat = () => {
      if (currentLocation.kind === 'new') {
        pendingBind = {
          timestamp: Date.now(),
          accountPrefix: currentLocation.accountPrefix,
        };
      }
    };

    const interceptPreSend = (event: Event): void => {
      if (bypassNextSend) {
        bypassNextSend = false;
        return;
      }
      if (pendingPreSendInFlight) {
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }

      const editor = findPromptEditor();
      if (!editor) return;

      const sendBtn = findSendButton();
      if (isStopGeneratingButton(sendBtn)) return;

      const currentText = readEditorText(editor);
      const isEmpty = currentText.trim().length === 0;
      const hasFiles = hasEditorAttachments();

      // Do not turn an empty editor press into a junk send
      if (isEmpty && !hasFiles) return;
      if (isSendButtonDisabled(sendBtn) && !hasFiles) return;

      markPendingBindIfNewChat();

      const enabledItems = getEnabledPreSendItems();
      if (enabledItems.length === 0) return;

      const plan = buildPreSendPlan(currentText, enabledItems);
      if (!plan.changed) return;

      event.preventDefault();
      event.stopImmediatePropagation();
      pendingPreSendInFlight = true;

      if (plan.requiresFullReplace) {
        replaceEditorText(editor, plan.nextText);
      } else {
        if (plan.prefixToInsert) {
          prependTextToEditor(editor, plan.prefixToInsert);
        }
        if (plan.suffixToInsert) {
          appendTextToEditor(editor, plan.suffixToInsert);
        }
      }

      waitForSendReadyAndClick(
        () => {
          bypassNextSend = true;
          pendingPreSendInFlight = false;
        },
        {
          minDelayMs: 0,
          timeoutMs: 350,
          onAbort: () => {
            pendingPreSendInFlight = false;
          },
        },
      );
    };

    const isEventOnSendButton = (
      event: Event,
      sendBtn: HTMLButtonElement,
    ): boolean => {
      if (typeof event.composedPath === 'function') {
        return event.composedPath().includes(sendBtn);
      }
      const target = event.target;
      return (
        target instanceof Element &&
        (target === sendBtn || sendBtn.contains(target))
      );
    };

    // Capture on window (not document) so we always run ahead of Gemini's
    // earlier-registered document-level event delegation.
    ctx.addEventListener(
      window,
      'click',
      (event) => {
        const sendBtn = findSendButton();
        if (!sendBtn) return;
        if (isEventOnSendButton(event, sendBtn)) {
          if (isStopGeneratingButton(sendBtn)) return;
          interceptPreSend(event);
        }
      },
      true,
    );

    ctx.addEventListener(
      window,
      'keydown',
      (event) => {
        if (!(event instanceof KeyboardEvent)) return;
        if (event.key !== 'Enter') return;
        if (event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return;
        if (event.isComposing || event.keyCode === 229) return;
        if (isAutocompleteMenuOpen()) return;

        const editor = findPromptEditor();
        if (!editor) return;
        const active = document.activeElement;
        if (!active || (active !== editor && !editor.contains(active))) return;

        interceptPreSend(event);
      },
      true,
    );

    const swallowEnterWhileInFlight = (event: Event) => {
      if (!pendingPreSendInFlight) return;
      if (!(event instanceof KeyboardEvent) || event.key !== 'Enter') return;
      event.preventDefault();
      event.stopImmediatePropagation();
    };

    ctx.addEventListener(window, 'keypress', swallowEnterWhileInFlight, true);
    ctx.addEventListener(window, 'keyup', swallowEnterWhileInFlight, true);

    // Sync config edits from Options page across all open Gemini tabs
    const unsubscribeConfig = subscribeConfigChanges((nextConfig) => {
      config = nextConfig;
      activeGroupId = resolveActiveGroup(config, activeGroupId).id;
      renderBar();
    });
    ctx.onInvalidated(unsubscribeConfig);

    // SPA route changes (handles /app -> /app/<id>, /u/<n>/app/<id>, /gem/<gid>/<id>)
    ctx.addEventListener(window, 'wxt:locationchange', () => {
      const nextLoc = parseGeminiLocation(window.location.pathname);
      if (
        nextLoc.kind === currentLocation.kind &&
        nextLoc.key === currentLocation.key &&
        nextLoc.accountPrefix === currentLocation.accountPrefix
      ) {
        return;
      }
      const prevLoc = currentLocation;
      currentLocation = nextLoc;
      void loadStateForLocation(prevLoc, nextLoc);
    });

    // Throttled DOM observer for anchor remounting & Gemini theme sync
    let rafScheduled = false;
    const observer = new MutationObserver(() => {
      if (rafScheduled) return;
      rafScheduled = true;
      window.requestAnimationFrame(() => {
        rafScheduled = false;
        const nextTheme = detectGeminiTheme();
        if (nextTheme !== theme) {
          theme = nextTheme;
          renderBar();
        }
        if (!mountedHost || !document.contains(mountedHost)) {
          void ensureMounted();
        }
      });
    });

    // Load persisted config & wait for DOM body AFTER window capture listeners
    // have been synchronously registered at document_start.
    config = await loadConfig().catch(() => createDefaultConfig());
    if (ctx.isInvalid) return;
    activeGroupId = resolveActiveGroup(config, activeGroupId).id;

    if (document.readyState === 'loading' || !document.body) {
      await new Promise<void>((resolve) => {
        ctx.addEventListener(document, 'DOMContentLoaded', () => resolve(), {
          once: true,
        });
      });
    }
    if (ctx.isInvalid || !document.body) return;

    theme = detectGeminiTheme();
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['class', 'data-theme'],
    });
    ctx.onInvalidated(() => observer.disconnect());

    // Initial state load & mount
    await loadStateForLocation(currentLocation, currentLocation);
    await ensureMounted();
  },
});
