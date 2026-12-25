import { useState } from 'react';
import { verdictTone } from '@bcbid/procurement-core';
import { label } from './queries';

/** Small pieces the Decision tab's panels share. */
export const Chip = ({ value, text }: { value: string; text?: string }) => <span className="rw-chip" data-tone={verdictTone(value) === 'needs_information' && value === 'unknown' ? 'neutral' : verdictTone(value)}><b>{text ?? label(value)}</b></span>;
export const focusSection = (id: string) => { const el = document.getElementById(id); el?.scrollIntoView({ block: 'start', behavior: 'smooth' }); (el?.querySelector('input,textarea,select,button') as HTMLElement | null)?.focus({ preventScroll: true }); };

/** First `max` items always shown; the rest sit behind a "Show all" toggle so nothing is dropped, only hidden. */
export function ExpandableList({ items, max = 3, label: labelFor }: { items: string[]; max?: number; label(n: number): string }) {
  const [open, setOpen] = useState(false);
  if (!items.length) return null;
  const shown = open || items.length <= max ? items : items.slice(0, max);
  return <>
    <ul className="rw-items">{shown.map((item, i) => <li key={i}>{item}</li>)}</ul>
    {items.length > max && <button type="button" className="pc-link-btn rw-nd-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Show fewer' : labelFor(items.length)}</button>}
  </>;
}
/** Old 4-tone verdict vocabulary (review.css) → the named palette used for accents outside chips. */
export const TONE_MAP: Record<string, string> = { supported: 'ok', needs_information: 'warn', blocker: 'bad', stale: 'violet', neutral: 'neutral' };
