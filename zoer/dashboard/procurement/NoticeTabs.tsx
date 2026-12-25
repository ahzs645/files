import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import type { NoticeTabId } from '../review-workspace/notice-queries';

/**
 * The notice's sections as tabs. When they don't fit (a 460px side panel holds about four), the strip scrolls
 * sideways: the clipped edge fades and a chevron scrolls it, and the selected tab is always scrolled into view.
 */
export function NoticeTabs({ id, tabs, tab, onTab }: { id: string; tabs: readonly (readonly [NoticeTabId, string])[]; tab: NoticeTabId; onTab(tab: NoticeTabId): void }) {
  const strip = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ start: false, end: false });
  const measure = () => {
    const el = strip.current;
    if (!el) return;
    const next = { start: el.scrollLeft > 2, end: el.scrollLeft + el.clientWidth < el.scrollWidth - 2 };
    setEdges(current => current.start === next.start && current.end === next.end ? current : next);
  };
  // Keep the selected tab inside the strip (with room for the chevrons), without scrolling the page itself.
  const reveal = () => {
    const el = strip.current, selected = el?.querySelector<HTMLElement>('[aria-selected=true]');
    if (!el || !selected) return;
    const pad = 32, left = selected.offsetLeft, right = left + selected.offsetWidth;
    if (left - pad < el.scrollLeft) el.scrollLeft = Math.max(0, left - pad);
    else if (right + pad > el.scrollLeft + el.clientWidth) el.scrollLeft = right + pad - el.clientWidth;
  };
  useEffect(() => {
    const el = strip.current;
    if (!el) return;
    measure();
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(() => { reveal(); measure(); }) : null;
    observer?.observe(el);
    return () => observer?.disconnect();
  }, [tabs.length]);
  useEffect(() => { reveal(); measure(); }, [tab, tabs.map(([, text]) => text).join('|')]);
  const scroll = (direction: 1 | -1) => strip.current?.scrollBy({ left: direction * Math.max(120, (strip.current.clientWidth ?? 0) * 0.6), behavior: 'smooth' });
  const keys = (event: KeyboardEvent<HTMLDivElement>) => {
    const index = tabs.findIndex(([value]) => value === tab), n = tabs.length;
    const next = event.key === 'ArrowRight' ? (index + 1) % n : event.key === 'ArrowLeft' ? (index - 1 + n) % n : event.key === 'Home' ? 0 : event.key === 'End' ? n - 1 : -1;
    if (next < 0) return;
    event.preventDefault(); onTab(tabs[next][0]);
    (event.currentTarget.querySelectorAll<HTMLElement>('[role=tab]')[next])?.focus();
  };
  return <div className="pc-notice-tabbar" data-clip-start={edges.start || undefined} data-clip-end={edges.end || undefined}>
    {edges.start && <button type="button" className="pc-tab-scroll" data-side="start" tabIndex={-1} aria-label="Show earlier tabs" onClick={() => scroll(-1)}><ChevronLeft aria-hidden="true" className="h-4 w-4" /></button>}
    <div ref={strip} className="pc-notice-tabs" role="tablist" aria-label="Notice sections" onKeyDown={keys} onScroll={measure}>
      {tabs.map(([value, text]) =>
        <button key={value} id={`notice-tab-${id}-${value}`} type="button" role="tab" aria-selected={tab === value} aria-controls={`notice-panel-${id}`} tabIndex={tab === value ? 0 : -1} onClick={() => onTab(value)}>{text}</button>)}
    </div>
    {edges.end && <button type="button" className="pc-tab-scroll" data-side="end" tabIndex={-1} aria-label={`Show more tabs: ${tabs.length} in all`} onClick={() => scroll(1)}><ChevronRight aria-hidden="true" className="h-4 w-4" /></button>}
  </div>;
}
