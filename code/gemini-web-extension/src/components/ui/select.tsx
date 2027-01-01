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
        'group gpb-trigger inline-flex h-7 shrink-0 cursor-pointer items-center justify-between gap-1.5 rounded-full border border-[var(--gpb-trigger-border,var(--border))] bg-[var(--gpb-trigger-bg,var(--card))] px-2.5 text-xs font-medium text-[var(--gpb-text,var(--foreground))] outline-none transition-[background-color,border-color,color] duration-150 hover:border-[var(--gpb-border-strong,var(--ring))] hover:bg-[var(--gpb-trigger-bg-hover,var(--muted))] focus-visible:ring-2 focus-visible:ring-[var(--gpb-accent,var(--ring))]/40 disabled:pointer-events-none disabled:opacity-50',
        className,
      )}
      {...props}
    >
      <span className="max-w-28 truncate">{children}</span>
      <SelectPrimitive.Icon className="flex shrink-0 items-center opacity-70 transition-transform duration-150 group-data-[popup-open]:rotate-180">
        <ChevronDown className="size-3.5" />
      </SelectPrimitive.Icon>
    </SelectPrimitive.Trigger>
  );
}

export function SelectContent({
  className,
  children,
  container,
  positionMethod = 'absolute',
  side = 'bottom',
  sideOffset = 6,
  align = 'start',
  collisionPadding = 8,
  ...props
}: SelectPrimitive.Popup.Props & {
  container?: SelectPrimitive.Portal.Props['container'];
  positionMethod?: SelectPrimitive.Positioner.Props['positionMethod'];
  side?: SelectPrimitive.Positioner.Props['side'];
  sideOffset?: number;
  align?: SelectPrimitive.Positioner.Props['align'];
  collisionPadding?: SelectPrimitive.Positioner.Props['collisionPadding'];
}) {
  return (
    <SelectPrimitive.Portal container={container}>
      <SelectPrimitive.Positioner
        positionMethod={positionMethod}
        side={side}
        sideOffset={sideOffset}
        align={align}
        collisionPadding={collisionPadding}
        alignItemWithTrigger={false}
        className="z-[2147483647] outline-none"
      >
        <SelectPrimitive.Popup
          data-slot="select-content"
          className={cn(
            'gpb-popover min-w-40 max-w-64 overflow-hidden rounded-xl border border-[var(--gpb-popover-border,var(--border))] bg-[var(--gpb-popover-bg,var(--card))] p-1 text-[var(--gpb-text,var(--foreground))] shadow-lg outline-none origin-[var(--transform-origin)] transition-[transform,opacity] duration-150 data-[starting-style]:scale-95 data-[starting-style]:opacity-0 data-[ending-style]:scale-95 data-[ending-style]:opacity-0',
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
        'relative flex w-full cursor-pointer select-none items-center justify-between gap-2.5 rounded-lg px-2.5 py-1.5 text-xs text-[var(--gpb-text,var(--foreground))] outline-none transition-colors data-[highlighted]:bg-[var(--gpb-popover-hover,var(--muted))] data-[selected]:bg-[var(--gpb-accent-bg-soft,transparent)] data-[selected]:font-medium data-[selected]:text-[var(--gpb-accent,var(--primary))]',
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
