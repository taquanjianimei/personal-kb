import React, { useState } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import { Input } from './ui/input';
import { Popover, PopoverAnchor, PopoverContent } from './ui/popover';

interface ModelComboboxProps {
  value: string;
  onChange: (value: string) => void;
  models: string[];
  placeholder?: string;
  disabled?: boolean;
  className?: string;
  inputClassName?: string;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}

export const ModelCombobox: React.FC<ModelComboboxProps> = ({
  value,
  onChange,
  models,
  placeholder,
  disabled = false,
  className = '',
  inputClassName = '',
  open: controlledOpen,
  onOpenChange: controlledOnOpenChange,
}) => {
  const [internalOpen, setInternalOpen] = useState(false);
  const [search, setSearch] = useState('');

  const isControlled = controlledOpen !== undefined;
  const open = !disabled && models.length > 0 && (isControlled ? controlledOpen : internalOpen);

  const setOpen = (next: boolean) => {
    if (!next) setSearch('');
    if (isControlled) {
      controlledOnOpenChange?.(next);
    } else {
      setInternalOpen(next);
    }
  };

  const kw = search.trim().toLowerCase();
  const filtered = kw ? models.filter((m) => m.toLowerCase().includes(kw)) : models;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverAnchor asChild>
        <div className={`relative min-w-0 ${className}`}>
          <Input
            disabled={disabled}
            value={value}
            onChange={(e) => onChange(e.target.value)}
            placeholder={placeholder}
            className={`kb-mono ${models.length > 0 && !disabled ? 'pr-9' : ''} ${inputClassName}`}
          />
          {models.length > 0 && !disabled && (
            <button
              type="button"
              aria-label="展开模型列表"
              onClick={() => setOpen(!open)}
              className="absolute right-1.5 top-1/2 -translate-y-1/2 inline-flex h-6 w-6 items-center justify-center rounded text-muted-foreground hover:bg-secondary hover:text-foreground transition-colors"
            >
              <ChevronDown className="h-3.5 w-3.5" strokeWidth={1.5} />
            </button>
          )}
        </div>
      </PopoverAnchor>
      <PopoverContent
        align="start"
        sideOffset={6}
        className="w-[var(--radix-popover-trigger-width)] p-1.5 space-y-1.5"
      >
        <Input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="搜索模型 ID..."
          className="h-8 text-xs kb-mono"
          autoFocus
        />
        <div className="max-h-56 overflow-y-auto space-y-0.5">
          {filtered.length === 0 ? (
            <div className="py-4 text-center text-xs text-muted-foreground">未匹配到模型</div>
          ) : (
            filtered.map((m) => {
              const selected = value === m;
              return (
                <button
                  key={m}
                  type="button"
                  onClick={() => {
                    onChange(m);
                    setOpen(false);
                  }}
                  className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-md text-left text-xs kb-mono transition-colors ${
                    selected
                      ? 'bg-accent text-accent-foreground font-medium'
                      : 'text-foreground hover:bg-secondary'
                  }`}
                >
                  <span className="truncate">{m}</span>
                  {selected && <Check className="h-3.5 w-3.5 shrink-0" strokeWidth={2} />}
                </button>
              );
            })
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
};
