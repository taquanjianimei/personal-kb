import * as React from 'react';
import { cn } from '../../lib/utils';

export const Textarea = React.forwardRef<
  HTMLTextAreaElement,
  React.TextareaHTMLAttributes<HTMLTextAreaElement>
>(({ className, ...props }, ref) => (
  <textarea
    ref={ref}
    className={cn(
      'flex w-full resize-none rounded-lg border border-input bg-card px-3.5 py-2.5 text-[14px] leading-[1.68] text-foreground shadow-surface placeholder:text-muted-foreground transition-[border-color,box-shadow,background-color] duration-150 hover:border-foreground/25 focus-visible:outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/18 disabled:cursor-not-allowed disabled:opacity-50',
      className
    )}
    {...props}
  />
));
Textarea.displayName = 'Textarea';
