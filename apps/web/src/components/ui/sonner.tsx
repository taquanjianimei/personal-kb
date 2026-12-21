import { Toaster as Sonner } from 'sonner';

export function Toaster({ dark }: { dark: boolean }) {
  return (
    <Sonner
      theme={dark ? 'dark' : 'light'}
      position="bottom-right"
      toastOptions={{
        style: {
          background: 'var(--kb-popover)',
          color: 'var(--kb-text)',
          border: '1px solid var(--kb-border-strong)',
          boxShadow: 'var(--kb-shadow-float)',
          borderRadius: '10px',
          fontFamily: 'var(--kb-font-sans)',
          fontSize: '13px',
        },
      }}
    />
  );
}
