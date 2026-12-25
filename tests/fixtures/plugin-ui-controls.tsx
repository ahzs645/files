import type { ComponentProps, ReactNode } from 'react';

// The host supplies @zoer/plugin-ui at load time. Tests use this stand-in, so host-ui takes its fallbacks for anything newer.
export function Btn({ children, ...props }: { children?: ReactNode; [key: string]: unknown }) {
  return <button type={props.type === 'submit' ? 'submit' : 'button'} aria-label={props['aria-label'] as string | undefined} disabled={props.disabled as boolean | undefined} onClick={props.onClick as (() => void) | undefined}>{children}</button>;
}
/** The host's Select backs its dropdown with a real select, so this is one. */
export function Select({ presentation: _presentation, searchable: _searchable, ...props }: ComponentProps<'select'> & { presentation?: string; searchable?: boolean }) { return <select {...props} />; }
