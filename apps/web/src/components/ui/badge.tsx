import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '../../lib/utils';

const badgeVariants = cva(
  'inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs font-normal leading-4 whitespace-nowrap transition-colors',
  {
    variants: {
      variant: {
        default: 'bg-secondary text-text-secondary border border-border',
        accent: 'bg-accent text-accent-foreground border border-primary/20',
        outline: 'bg-transparent text-muted-foreground border border-border-strong',
        positive: 'bg-[var(--kb-pos-soft)] text-positive',
        warning: 'bg-[var(--kb-warn-soft)] text-warning',
        destructive: 'bg-[var(--kb-neg-soft)] text-destructive',
      },
    },
    defaultVariants: {
      variant: 'default',
    },
  }
);

export interface BadgeProps
  extends React.HTMLAttributes<HTMLSpanElement>,
    VariantProps<typeof badgeVariants> {}

export function Badge({ className, variant, ...props }: BadgeProps) {
  return <span className={cn(badgeVariants({ variant }), className)} {...props} />;
}
