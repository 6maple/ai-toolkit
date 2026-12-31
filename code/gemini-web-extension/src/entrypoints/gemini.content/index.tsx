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
  findPromptEditorRaw,
  findRichTextareaHost,
  findSendButton,
  forwardFilesToGemini,
  hasEditorAttachments,
  isAutocompleteMenuOpen,
  isSendButtonDisabled,
  isStopGeneratingButton,
  prependTextToEditor,
  readEditorText,
  replaceEditorText,
  setRichTextareaHidden,
  syncHostWidthWithAnchor,
  waitForSendReadyAndClick,
  type GeminiTheme,
} from '@/lib/gemini-dom';
import {
  loadConfig,
  loadConversationState,
  loadOverlayEnabled,
  saveConversationState,
  saveOverlayEnabled,
  subscribeConfigChanges,
  subscribeOverlayEnabledChanges,
} from '@/lib/storage';
import type {
  ExtensionConfig,
  LocalSkill,
  LocalSkillsResponse,
  PreSendShortcutItem,
  RuntimeMessage,
  ShortcutItem,
} from '@/lib/types';
import '@/styles/content.css';
import { OverlayComposer } from './OverlayComposer';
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

    let bypassNextSend = false;
    let pendingPreSendInFlight = false;

    let reactRoot: Root | null = null;
    let mountedUi: Awaited<ReturnType<typeof createShadowRootUi>> | null = null;
    let mountedHost: HTMLElement | null = null;
    let isMounting = false;

    let overlayEnabled = false;
    let overlayText = '';
    let overlayCaretHint: number | null = null;
    let overlayFocusSeq = 0;
    let overlaySending = false;
    let overlayHasAttachments = false;
    let lastSentText = '';
    const sessionDrafts = new Map<string, string>();
    let localSkills: LocalSkill[] = [];
    let localSkillsError: string | null = null;
    let lastSkillsFetchAt = 0;
    let skillsFetchInFlight = false;

    let overlayReactRoot: Root | null = null;
    let overlayMountedUi: Awaited<ReturnType<typeof createShadowRootUi>> | null = null;
    let overlayMountedHost: HTMLElement | null = null;
    let overlayHiddenRichTextarea: HTMLElement | null = null;
    let isOverlayMounting = false;

    const getDraftKey = (loc: ParsedGeminiLocation): string =>
      `${loc.accountPrefix}:${loc.kind}:${loc.key ?? 'new'}`;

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
      if (overlayEnabled) {
        sessionDrafts.set(getDraftKey(prevLoc), overlayText);
        overlayText = sessionDrafts.get(getDraftKey(nextLoc)) ?? '';
        overlayCaretHint = overlayText.length;
      }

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
        pendingBind = null;
        activeGroupId = config.defaultGroupId;
        sparseToggles = {};
      }
      renderBar();
      renderOverlay();
    };

    const getEnabledPreSendItems = (): PreSendShortcutItem[] => {
      const group = resolveActiveGroup(config, activeGroupId);
      const items = getGroupItems(config, group);
      return items.filter(
        (item): item is PreSendShortcutItem =>
          item.type === 'pre-send' && resolvePreSendEnabled(item, sparseToggles),
      );
    };

    const handleOverlayChange = (nextValue: string) => {
      overlayText = nextValue;
      overlayCaretHint = null;
      sessionDrafts.set(getDraftKey(currentLocation), nextValue);
      renderOverlay();
    };

    const handleOverlaySubmit = () => {
      if (overlaySending) return;
      const sendBtn = findSendButton();
      if (isStopGeneratingButton(sendBtn)) return;

      const editor = findPromptEditorRaw();
      if (!editor) return;

      const hasFiles = hasEditorAttachments();
      if (overlayText.trim().length === 0 && !hasFiles) return;

      markPendingBindIfNewChat();

      const enabledItems = getEnabledPreSendItems();
      const plan =
        enabledItems.length > 0
          ? buildPreSendPlan(overlayText, enabledItems)
          : null;
      const finalText = plan?.changed ? plan.nextText : overlayText;

      overlaySending = true;
      pendingPreSendInFlight = true;
      renderOverlay();

      if (finalText.length > 0) {
        replaceEditorText(editor, finalText);
      }

      const submittedRaw = overlayText;
      waitForSendReadyAndClick(
        () => {
          bypassNextSend = true;
          pendingPreSendInFlight = false;
          overlaySending = false;
          if (submittedRaw.trim().length > 0) {
            lastSentText = submittedRaw;
          }
          overlayText = '';
          sessionDrafts.delete(getDraftKey(currentLocation));
          overlayCaretHint = 0;
          overlayFocusSeq += 1;
          renderOverlay();
        },
        {
          minDelayMs: 0,
          timeoutMs: 450,
          onAbort: () => {
            pendingPreSendInFlight = false;
            overlaySending = false;
            renderOverlay();
          },
        },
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

      if (overlayEnabled && overlayReactRoot) {
        if (item.type === 'append') {
          const { textToAppend } = applyAppend(overlayText, item.content);
          if (!textToAppend) return true;
          overlayText = `${overlayText}${textToAppend}`;
          overlayCaretHint = overlayText.length;
          overlayFocusSeq += 1;
          sessionDrafts.set(getDraftKey(currentLocation), overlayText);
          renderOverlay();
          return true;
        }

        if (item.type === 'template') {
          const result = applyTemplate(overlayText, item.content);
          overlayText = result.nextText;
          overlayCaretHint = overlayText.length;
          overlayFocusSeq += 1;
          sessionDrafts.set(getDraftKey(currentLocation), overlayText);
          renderOverlay();
          return true;
        }

        return false;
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
      renderOverlay();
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
      if (ctx.isInvalid) return;
      const msg: RuntimeMessage = { type: 'OPEN_OPTIONS' };
      try {
        void browser.runtime.sendMessage(msg).catch(() => {});
      } catch {
        // Ignore invalidated extension context
      }
    };

    const renderBar = () => {
      if (!reactRoot) return;
      reactRoot.render(
        <PromptBar
          config={config}
          activeGroupId={activeGroupId}
          sparseToggles={sparseToggles}
          theme={theme}
          overlayEnabled={overlayEnabled}
          onToggleOverlay={() => void setOverlayMode(!overlayEnabled, true)}
          onSelectGroup={handleSelectGroup}
          onExecuteItem={handleExecuteItem}
          onTogglePreSend={handleTogglePreSend}
          onOpenSettings={handleOpenSettings}
        />,
      );
    };

    const refreshLocalSkills = async (force: boolean = false) => {
      if (ctx.isInvalid || skillsFetchInFlight) return;
      const now = Date.now();
      if (!force && now - lastSkillsFetchAt < 1500 && localSkills.length > 0) {
        return;
      }
      skillsFetchInFlight = true;
      try {
        const msg: RuntimeMessage = { type: 'FETCH_LOCAL_SKILLS' };
        const res = (await browser.runtime.sendMessage(msg)) as
          | LocalSkillsResponse
          | undefined;
        if (ctx.isInvalid) return;
        lastSkillsFetchAt = Date.now();
        if (res && res.ok) {
          localSkills = res.skills;
          localSkillsError = null;
        } else {
          localSkillsError = res?.error ?? 'Unavailable';
        }
        renderOverlay();
      } catch (err) {
        if (!ctx.isInvalid) {
          localSkillsError = err instanceof Error ? err.message : 'Unavailable';
          renderOverlay();
        }
      } finally {
        skillsFetchInFlight = false;
      }
    };
    const renderOverlay = () => {
      if (!overlayReactRoot) return;
      overlayReactRoot.render(
        <OverlayComposer
          theme={theme}
          localSkills={localSkills}
          localSkillsError={localSkillsError}
          skillLoadTemplate={config.skillLoadTemplate}
          value={overlayText}
          caretHint={overlayCaretHint}
          focusSeq={overlayFocusSeq}
          lastSentText={lastSentText}
          isSending={overlaySending}
          hasAttachments={overlayHasAttachments}
          onChange={handleOverlayChange}
          onSubmit={handleOverlaySubmit}
          onForwardFiles={(files) => forwardFilesToGemini(files)}
          onRefreshSkills={() => void refreshLocalSkills(false)}
        />,
      );
    };

    const unmountOverlay = (syncBackToNative: boolean) => {
      if (overlayMountedUi) {
        overlayMountedUi.remove();
        overlayMountedUi = null;
        overlayMountedHost = null;
        overlayReactRoot = null;
      }
      for (const stale of document.querySelectorAll('gemini-overlay-composer')) {
        stale.remove();
      }
      if (overlayHiddenRichTextarea) {
        setRichTextareaHidden(overlayHiddenRichTextarea, false);
        overlayHiddenRichTextarea = null;
      }
      if (syncBackToNative) {
        const editor = findPromptEditorRaw();
        if (editor) {
          if (overlayText.length > 0) {
            replaceEditorText(editor, overlayText);
          } else {
            editor.focus();
          }
        }
      }
    };

    const ensureOverlayMounted = async (seedFromNative: boolean) => {
      if (ctx.isInvalid || !overlayEnabled || isOverlayMounting) return;

      const richHost = findRichTextareaHost();
      if (!richHost) return;

      if (
        overlayMountedHost &&
        document.contains(overlayMountedHost) &&
        overlayMountedHost.parentElement === richHost.parentElement
      ) {
        if (overlayHiddenRichTextarea && overlayHiddenRichTextarea !== richHost) {
          setRichTextareaHidden(overlayHiddenRichTextarea, false);
        }
        setRichTextareaHidden(richHost, true);
        overlayHiddenRichTextarea = richHost;
        for (const el of document.querySelectorAll('gemini-overlay-composer')) {
          if (el !== overlayMountedHost) el.remove();
        }
        return;
      }

      isOverlayMounting = true;
      try {
        unmountOverlay(false);

        if (seedFromNative) {
          const nativeEditor = findPromptEditorRaw();
          const nativeText = nativeEditor ? readEditorText(nativeEditor) : '';
          if (nativeText.length > 0) {
            overlayText = nativeText;
            sessionDrafts.set(getDraftKey(currentLocation), nativeText);
          }
        }

        overlayHasAttachments = hasEditorAttachments();
        setRichTextareaHidden(richHost, true);
        overlayHiddenRichTextarea = richHost;

        const ui = await createShadowRootUi(ctx, {
          name: 'gemini-overlay-composer',
          position: 'inline',
          anchor: () => findRichTextareaHost() ?? richHost,
          append: 'after',
          mode: 'open',
          onMount(container, _shadow, shadowHost) {
            overlayMountedHost = shadowHost;
            const mountNode = document.createElement('div');
            container.append(mountNode);
            overlayReactRoot = createRoot(mountNode);
            overlayCaretHint = overlayText.length;
            overlayFocusSeq += 1;
            renderOverlay();
            void refreshLocalSkills(true);
            return overlayReactRoot;
          },
          onRemove(root) {
            root?.unmount();
            overlayReactRoot = null;
            overlayMountedHost = null;
          },
        });

        if (ctx.isInvalid) return;
        overlayMountedUi = ui;
        ui.mount();
        const latestRichHost = findRichTextareaHost();
        if (latestRichHost && latestRichHost !== overlayHiddenRichTextarea) {
          if (overlayHiddenRichTextarea) {
            setRichTextareaHidden(overlayHiddenRichTextarea, false);
          }
          setRichTextareaHidden(latestRichHost, true);
          overlayHiddenRichTextarea = latestRichHost;
        }
      } catch {
        if (!ctx.isInvalid) throw new Error('Failed to mount overlay composer');
      } finally {
        isOverlayMounting = false;
      }
    };

    const setOverlayMode = async (nextEnabled: boolean, persist: boolean) => {
      if (ctx.isInvalid || nextEnabled === overlayEnabled) return;
      overlayEnabled = nextEnabled;
      renderBar();
      if (persist) {
        void saveOverlayEnabled(nextEnabled).catch(() => {});
      }
      if (nextEnabled) {
        await ensureOverlayMounted(true);
      } else {
        unmountOverlay(true);
      }
    };

    const ensureMounted = async () => {
      if (ctx.isInvalid || isMounting) return;

      const anchor = findBarMountAnchor();
      if (!anchor) return;

      if (mountedHost && document.contains(mountedHost)) {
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

        if (ctx.isInvalid) return;
        mountedUi = ui;
        ui.mount();
      } catch {
        if (!ctx.isInvalid) throw new Error('Failed to mount prompt bar');
      } finally {
        isMounting = false;
      }
    };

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

    ctx.addEventListener(
      window,
      'click',
      (event) => {
        const sendBtn = findSendButton();
        if (!sendBtn) return;
        if (isEventOnSendButton(event, sendBtn)) {
          if (isStopGeneratingButton(sendBtn)) return;
          if (overlayEnabled && !bypassNextSend) {
            event.preventDefault();
            event.stopImmediatePropagation();
            handleOverlaySubmit();
            return;
          }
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

        if (
          event.altKey &&
          !event.ctrlKey &&
          !event.metaKey &&
          !event.shiftKey &&
          event.key.toLowerCase() === 'k'
        ) {
          event.preventDefault();
          event.stopImmediatePropagation();
          void setOverlayMode(!overlayEnabled, true);
          return;
        }

        if (overlayEnabled) return;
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

    const unsubscribeConfig = subscribeConfigChanges((nextConfig) => {
      config = nextConfig;
      activeGroupId = resolveActiveGroup(config, activeGroupId).id;
      renderBar();
      renderOverlay();
    });
    ctx.onInvalidated(unsubscribeConfig);

    const unsubscribeOverlay = subscribeOverlayEnabledChanges((nextEnabled) => {
      void setOverlayMode(nextEnabled, false);
    });
    ctx.onInvalidated(unsubscribeOverlay);
    ctx.onInvalidated(() => unmountOverlay(false));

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

    let rafScheduled = false;
    const observer = new MutationObserver(() => {
      if (ctx.isInvalid) {
        observer.disconnect();
        return;
      }
      if (rafScheduled) return;
      rafScheduled = true;
      window.requestAnimationFrame(() => {
        rafScheduled = false;
        if (ctx.isInvalid) return;
        const nextTheme = detectGeminiTheme();
        if (nextTheme !== theme) {
          theme = nextTheme;
          renderBar();
          renderOverlay();
        }
        if (overlayEnabled) {
          const nextAttach = hasEditorAttachments();
          if (nextAttach !== overlayHasAttachments) {
            overlayHasAttachments = nextAttach;
            renderOverlay();
          }
          const currentRichHost = findRichTextareaHost();
          if (
            !overlayMountedHost ||
            !document.contains(overlayMountedHost) ||
            (currentRichHost && currentRichHost !== overlayHiddenRichTextarea)
          ) {
            void ensureOverlayMounted(false);
          } else if (
            currentRichHost &&
            currentRichHost.dataset.gpbOverlayHidden !== 'true'
          ) {
            setRichTextareaHidden(currentRichHost, true);
          }
        }
        if (!mountedHost || !document.contains(mountedHost)) {
          void ensureMounted();
        }
      });
    });

    [config, overlayEnabled] = await Promise.all([
      loadConfig().catch(() => createDefaultConfig()),
      loadOverlayEnabled().catch(() => false),
    ]);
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

    await loadStateForLocation(currentLocation, currentLocation);
    await ensureMounted();
    if (overlayEnabled) {
      await ensureOverlayMounted(true);
    }
  },
});