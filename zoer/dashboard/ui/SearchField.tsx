import { Search, X } from 'lucide-react';
import { useRef } from 'react';
import './ui.css';

/** The plugin's one search box: a visible focus ring, a clear button, and the same size everywhere. */
export function SearchField({ value, onChange, placeholder = 'Search…', label = placeholder }: { value: string; onChange(value: string): void; placeholder?: string; label?: string }) {
  const input = useRef<HTMLInputElement>(null);
  return <span className="ui-search">
    <Search aria-hidden="true" className="ui-search-icon" />
    <input ref={input} type="text" value={value} aria-label={label} placeholder={placeholder} onChange={event => onChange(event.target.value)} />
    {value && <button type="button" aria-label="Clear search" onClick={() => { onChange(''); input.current?.focus(); }}><X aria-hidden="true" /></button>}
  </span>;
}
