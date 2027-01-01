import { Check, Settings, SquarePen } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ACTION_META, ActionIcon } from '@/components/ActionIcon';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
} from '@/components/ui/select';
import { getGroupItems, resolveActiveGroup, resolvePreSendEnabled } from '@/lib/defaults';
import type { GeminiTheme } from '@/lib/gemini-dom';
import type { ExtensionConfig, ShortcutItem } from '@/lib/types';

interface TooltipState {
  item: ShortcutItem;
  left: number;
  top: number;
}

interface ScrollFadeState {
  left: boolean;
  right: boolean;
}

export interface PromptBarProps {
  config: ExtensionConfig;
  activeGroupId: string;
  sparseToggles: Record<string, boolean>;
  theme: GeminiTheme;
  overlayEnabled: boolean;
  onToggleOverlay: () => void;
  onSelectGroup: (groupId: string) => void;
  onExecuteItem: (item: ShortcutItem) => Promise<boolean> | boolean;
  onTogglePreSend: (itemId: string, nextEnabled: boolean) => void;
  onOpenSettings: () => void;
}

export function PromptBar({
  config,
  activeGroupId,
  sparseToggles,
  theme,
  overlayEnabled,
  onToggleOverlay,
  onSelectGroup,
  onExecuteItem,
  onTogglePreSend,
  onOpenSettings,
}: PromptBarProps) {
  const [flashId, setFlashId] = useState<string | null>(null);
  const [tooltip, setTooltip] = useState<TooltipState | null>(null);
  const [scrollFade, setScrollFade] = useState<ScrollFadeState>({
    left: false,
    right: false,
  });
  const rootRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const hoverTimerRef = useRef<number | null>(null);
  const flashTimerRef = useRef<number | null>(null);

  const activeGroup = resolveActiveGroup(config, activeGroupId);
  const items = getGroupItems(config, activeGroup);

  const updateScrollFade = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const nextLeft = el.scrollLeft > 2;
    const nextRight = el.scrollLeft + el.clientWidth < el.scrollWidth - 2;
    setScrollFade((prev) =>
      prev.left === nextLeft && prev.right === nextRight
        ? prev
        : { left: nextLeft, right: nextRight },
    );
  }, []);

  useEffect(() => {
    updateScrollFade();
    const el = scrollRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => updateScrollFade());
    ro.observe(el);
    return () => ro.disconnect();
  }, [items.length, activeGroup.id, updateScrollFade]);

  useEffect(() => {
    return () => {
      if (hoverTimerRef.current) window.clearTimeout(hoverTimerRef.current);
      if (flashTimerRef.current) window.clearTimeout(flashTimerRef.current);
    };
  }, []);

  const clearHover = () => {
    if (hoverTimerRef.current) {
      window.clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
    setTooltip(null);
  };

  const handleMouseEnter = (item: ShortcutItem, target: HTMLButtonElement) => {
    if (hoverTimerRef.current) window.clearTimeout(hoverTimerRef.current);
    hoverTimerRef.current = window.setTimeout(() => {
      const rootEl = rootRef.current;
      if (!rootEl) return;
      const rect = target.getBoundingClientRect();
      const rootRect = rootEl.getBoundingClientRect();
      const clampedViewportLeft = Math.min(
        Math.max(rect.left, 12),
        Math.max(12, window.innerWidth - 332),
      );
      setTooltip({
        item,
        left: clampedViewportLeft - rootRect.left,
        top: rect.top - rootRect.top - 8,
      });
    }, 360);
  };

  const triggerFlash = (id: string) => {
    setFlashId(id);
    if (flashTimerRef.current) window.clearTimeout(flashTimerRef.current);
    flashTimerRef.current = window.setTimeout(() => {
      setFlashId((prev) => (prev === id ? null : prev));
    }, 1000);
  };

  const handleChipClick = async (item: ShortcutItem) => {
    clearHover();
    if (item.type === 'pre-send') {
      const current = resolvePreSendEnabled(item, sparseToggles);
      onTogglePreSend(item.id, !current);
      return;
    }

    const ok = await onExecuteItem(item);
    if (ok) triggerFlash(item.id);
  };

  const handleStripScroll = () => {
    clearHover();
    updateScrollFade();
  };

  return (
    <div ref={rootRef} className="gpb-root" data-theme={theme}>
      <div className="flex w-full items-center gap-2">
        {/* Left: shadcn (Base UI) Select with portal mounted inside ShadowRoot */}
        <div className="flex shrink-0 items-center gap-2">
          <Select
            modal={false}
            value={activeGroup.id}
            onValueChange={(val) => {
              if (typeof val === 'string') onSelectGroup(val);
            }}
          >
            <SelectTrigger aria-label="选择快捷提示词分组">
              {activeGroup.name}
            </SelectTrigger>
            <SelectContent container={rootRef}>
              {config.groups.map((group) => (
                <SelectItem key={group.id} value={group.id}>
                  {group.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          <span
            className="h-3.5 w-px shrink-0"
            style={{ backgroundColor: 'var(--gpb-divider)' }}
          />
        </div>

        {/* Middle: single flat horizontal scrollable strip of shortcut chips */}
        <div
          ref={scrollRef}
          data-fade-left={scrollFade.left ? 'true' : 'false'}
          data-fade-right={scrollFade.right ? 'true' : 'false'}
          className="gpb-scroll-strip flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto whitespace-nowrap"
          onScroll={handleStripScroll}
        >
          {items.length === 0 ? (
            <span
              className="px-1 text-xs"
              style={{ color: 'var(--gpb-text-muted)' }}
            >
              该分组暂无快捷项，点击右侧齿轮添加
            </span>
          ) : (
            items.map((item) => {
              const isPreSend = item.type === 'pre-send';
              const isEnabled = isPreSend
                ? resolvePreSendEnabled(item, sparseToggles)
                : false;
              const isFlashing = flashId === item.id;

              return (
                <button
                  key={item.id}
                  type="button"
                  data-active={isEnabled ? 'true' : 'false'}
                  data-type={item.type}
                  onClick={() => void handleChipClick(item)}
                  onMouseEnter={(e) => handleMouseEnter(item, e.currentTarget)}
                  onMouseLeave={clearHover}
                  onFocus={clearHover}
                  className="gpb-chip inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-full px-2.5 text-xs font-medium outline-none"
                >
                  {isFlashing ? (
                    <Check
                      className="size-3.5 shrink-0"
                      style={{ color: 'var(--gpb-success)' }}
                    />
                  ) : (
                    <ActionIcon
                      type={item.type}
                      className="size-3.5 shrink-0 opacity-80"
                    />
                  )}
                  <span className="max-w-32 truncate">{item.label}</span>
                </button>
              );
            })
          )}
        </div>

        {/* Right: subtle ghost utility controls */}
        <div className="flex shrink-0 items-center gap-1">
          <span
            className="mr-1 h-3.5 w-px shrink-0"
            style={{ backgroundColor: 'var(--gpb-divider)' }}
          />
          <button
            type="button"
            data-active={overlayEnabled ? 'true' : 'false'}
            onClick={onToggleOverlay}
            title={overlayEnabled ? '关闭增强输入框 (Alt+K)' : '开启增强输入框 (Alt+K)'}
            aria-label={overlayEnabled ? '关闭增强输入框' : '开启增强输入框'}
            aria-pressed={overlayEnabled}
            className="gpb-icon-btn inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-full outline-none"
          >
            <SquarePen className="size-3.5" />
          </button>
          <button
            type="button"
            onClick={onOpenSettings}
            title="管理快捷项与分组"
            aria-label="管理快捷项与分组"
            className="gpb-icon-btn inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-full outline-none"
          >
            <Settings className="size-3.5" />
          </button>
        </div>
      </div>

      {/* Sibling layer outside overflow-x container, positioned relative to .gpb-root */}
      {tooltip && (
        <div
          role="tooltip"
          style={{
            position: 'absolute',
            left: `${tooltip.left}px`,
            top: `${tooltip.top}px`,
            transform: 'translateY(-100%)',
            zIndex: 2147483647,
          }}
          className="gpb-tooltip pointer-events-none rounded-xl px-3 py-2 text-xs"
        >
          <div className="mb-1 flex items-center gap-1.5 font-medium opacity-85">
            <ActionIcon type={tooltip.item.type} className="size-3.5 shrink-0" />
            <span>{ACTION_META[tooltip.item.type].label}</span>
            {tooltip.item.type === 'pre-send' && (
              <span className="opacity-75">
                ·{' '}
                {resolvePreSendEnabled(tooltip.item, sparseToggles)
                  ? '已开启'
                  : '已关闭'}
              </span>
            )}
          </div>
          <div className="max-h-40 overflow-hidden whitespace-pre-wrap break-words font-mono text-[11px] leading-snug opacity-95">
            {tooltip.item.content || '（空内容）'}
          </div>
        </div>
      )}
    </div>
  );
}
