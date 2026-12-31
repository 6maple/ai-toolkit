import { Checkbox as CheckboxPrimitive } from '@base-ui/react/checkbox';
import { Check } from 'lucide-react';
import { cn } from '@/lib/utils';

export function Checkbox({
  className,
  ...props
}: CheckboxPrimitive.Root.Props) {
  return (
    <CheckboxPrimitive.Root
      data-slot="checkbox"
      className={cn(
        'peer inline-flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-[4px] border border-[var(--gpb-border-strong,var(--input))] bg-[var(--gpb-surface,var(--card))] text-primary-foreground outline-none transition-colors focus-visible:ring-2 focus-visible:ring-[var(--gpb-accent,var(--ring))]/40 disabled:cursor-not-allowed disabled:opacity-50 data-[checked]:border-[var(--gpb-accent,var(--primary))] data-[checked]:bg-[var(--gpb-accent,var(--primary))]',
        className,
      )}
      {...props}
    >
      <CheckboxPrimitive.Indicator className="flex items-center justify-center text-current">
        <Check className="size-3 stroke-[2.5]" />
      </CheckboxPrimitive.Indicator>
    </CheckboxPrimitive.Root>
  );
}
