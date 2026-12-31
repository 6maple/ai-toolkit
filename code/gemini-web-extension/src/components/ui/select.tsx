import { Select as SelectPrimitive } from '@base-ui/react/select';
import { Check, ChevronDown } from 'lucide-react';
import type * as React from 'react';
import { cn } from '@/lib/utils';

export const Select = SelectPrimitive.Root;

export function SelectTrigger({
  className,
  children,
  ...props
}: SelectPrimitive.Trigger.Props) {
  return (
    <SelectPrimitive.Trigger
      data-slot="select-trigger"
      className={cn(
        'inline-flex h-6 shrink-0 cursor-pointer items-center justify-between gap-1 rounded-full border border-[var(--gpb-border,var(--border))] bg-[var(--gpb-surface,var(--card))] px-2 text-[11px] font-medium text-[var(--gpb-text,var(--foreground))] outline-none transition-colors hover:border-[var(--gpb-border-strong,var(--ring))] hover:bg-[var(--gpb-surface-hover,var(--muted))] focus-visible:ring-2 focus-visible:ring-[var(--gpb-accent,var(--ring))]/40 disabled:pointer-events-none disabled:opacity-50',
        className,
      )}
      {...props}
    >
      <span className="max-w-20 truncate">{children}</span>
      <SelectPrimitive.Icon className="flex shrink-0 items-center opacity-70">
        <ChevronDown className="size-3" />
      </SelectPrimitive.Icon>
    </SelectPrimitive.Trigger>
  );
}

export function SelectContent({
  className,
  children,
  container,
  positionMethod = 'fixed',
  side = 'top',
  sideOffset = 6,
  align = 'start',
  ...props
}: SelectPrimitive.Popup.Props & {
  container?: SelectPrimitive.Portal.Props['container'];
  positionMethod?: SelectPrimitive.Positioner.Props['positionMethod'];
  side?: SelectPrimitive.Positioner.Props['side'];
  sideOffset?: number;
  align?: SelectPrimitive.Positioner.Props['align'];
}) {
  return (
    <SelectPrimitive.Portal container={container}>
      <SelectPrimitive.Positioner
        positionMethod={positionMethod}
        side={side}
        sideOffset={sideOffset}
        align={align}
        alignItemWithTrigger={false}
        className="z-[2147483647] outline-none"
      >
        <SelectPrimitive.Popup
          data-slot="select-content"
          className={cn(
            'min-w-36 max-w-60 overflow-hidden rounded-xl border border-[var(--gpb-border-strong,var(--border))] bg-[var(--gpb-popover-bg,var(--card))] p-1 text-[var(--gpb-text,var(--foreground))] shadow-lg outline-none origin-[var(--transform-origin)] transition-[transform,opacity] duration-120 data-[starting-style]:scale-95 data-[starting-style]:opacity-0 data-[ending-style]:scale-95 data-[ending-style]:opacity-0',
            className,
          )}
          {...props}
        >
          <SelectPrimitive.List className="max-h-60 overflow-y-auto outline-none">
            {children}
          </SelectPrimitive.List>
        </SelectPrimitive.Popup>
      </SelectPrimitive.Positioner>
    </SelectPrimitive.Portal>
  );
}

export function SelectItem({
  className,
  children,
  ...props
}: SelectPrimitive.Item.Props) {
  return (
    <SelectPrimitive.Item
      data-slot="select-item"
      className={cn(
        'relative flex w-full cursor-pointer select-none items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-xs text-[var(--gpb-text,var(--foreground))] outline-none transition-colors data-[highlighted]:bg-[var(--gpb-surface-hover,var(--muted))] data-[selected]:font-medium data-[selected]:text-[var(--gpb-accent,var(--primary))]',
        className,
      )}
      {...props}
    >
      <SelectPrimitive.ItemText className="truncate">
        {children}
      </SelectPrimitive.ItemText>
      <SelectPrimitive.ItemIndicator className="flex shrink-0 items-center">
        <Check className="size-3.5" />
      </SelectPrimitive.ItemIndicator>
    </SelectPrimitive.Item>
  );
}

export const SelectValue = SelectPrimitive.Value;
