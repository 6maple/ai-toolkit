import { Check, Settings, SquarePen } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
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
  const rootRef = useRef<HTMLDivElement>(null);
  const hoverTimerRef = useRef<number | null>(null);
  const flashTimerRef = useRef<number | null>(null);

  const activeGroup = resolveActiveGroup(config, activeGroupId);
  const items = getGroupItems(config, activeGroup);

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
    const rect = target.getBoundingClientRect();
    hoverTimerRef.current = window.setTimeout(() => {
      const clampedLeft = Math.min(
        Math.max(rect.left, 12),
        Math.max(12, window.innerWidth - 332),
      );
      setTooltip({
        item,
        left: clampedLeft,
        top: rect.top - 8,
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
          className="h-3 w-px shrink-0"
          style={{ backgroundColor: 'var(--gpb-border)' }}
        />
        </div>

        {/* Middle: single flat horizontal scrollable strip of shortcut chips */}
        <div
          className="gpb-scroll-strip flex min-w-0 flex-1 items-center gap-1 overflow-x-auto whitespace-nowrap"
          onScroll={clearHover}
        >
          {items.length === 0 ? (
            <span
              className="px-1 text-[11px]"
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
                  onClick={() => void handleChipClick(item)}
                  onMouseEnter={(e) => handleMouseEnter(item, e.currentTarget)}
                  onMouseLeave={clearHover}
                  onFocus={clearHover}
                  className="gpb-chip inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-full px-2 text-[11px] font-medium outline-none"
                >
                  {isFlashing ? (
                    <Check
                      className="size-3 shrink-0"
                      style={{ color: 'var(--gpb-success)' }}
                    />
                  ) : (
                    <ActionIcon
                      type={item.type}
                      className="size-3 shrink-0 opacity-85"
                    />
                  )}
                  <span className="max-w-24 truncate">{item.label}</span>
                </button>
              );
            })
          )}
        </div>

        {/* Right: overlay toggle + gear button to open full Options page */}
        <div className="flex shrink-0 items-center gap-1 pl-1">
          <button
            type="button"
            data-active={overlayEnabled ? 'true' : 'false'}
            onClick={onToggleOverlay}
            title={overlayEnabled ? '关闭增强输入框 (Alt+K)' : '开启增强输入框 (Alt+K)'}
            aria-label={overlayEnabled ? '关闭增强输入框' : '开启增强输入框'}
            aria-pressed={overlayEnabled}
            className="gpb-chip inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-full outline-none"
          >
            <SquarePen className="size-3 opacity-85" />
          </button>
          <button
            type="button"
            onClick={onOpenSettings}
            title="管理快捷项与分组"
            aria-label="管理快捷项与分组"
            className="gpb-chip inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-full outline-none"
          >
            <Settings className="size-3 opacity-80" />
          </button>
        </div>
      </div>

      {/* Sibling layer outside overflow-x container so tooltip is never clipped */}
      {tooltip && (
        <div
          role="tooltip"
          style={{
            position: 'fixed',
            left: `${tooltip.left}px`,
            top: `${tooltip.top}px`,
            transform: 'translateY(-100%)',
            zIndex: 2147483647,
            backgroundColor: 'var(--gpb-tooltip-bg)',
            color: 'var(--gpb-tooltip-text)',
            border: '1px solid var(--gpb-tooltip-border)',
            maxWidth: '320px',
            boxShadow: '0 6px 20px rgba(0, 0, 0, 0.28)',
          }}
          className="pointer-events-none rounded-lg px-2.5 py-2 text-xs"
        >
          <div className="mb-1 flex items-center gap-1.5 font-medium opacity-85">
            <ActionIcon type={tooltip.item.type} className="size-3 shrink-0" />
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
