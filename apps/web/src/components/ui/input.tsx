import * as React from 'react';
import { cn } from '../../lib/utils';

export const Input = React.forwardRef<
  HTMLInputElement,
  React.InputHTMLAttributes<HTMLInputElement>
>(({ className, type, ...props }, ref) => (
  <input
    ref={ref}
    type={type}
    className={cn(
      'flex h-9 w-full rounded-lg border border-input bg-card px-3 py-1 text-[13px] text-foreground shadow-surface placeholder:text-muted-foreground transition-[border-color,box-shadow,background-color] duration-150 hover:border-foreground/25 focus-visible:outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/18 disabled:cursor-not-allowed disabled:opacity-50',
      className
    )}
    {...props}
  />
));
Input.displayName = 'Input';
