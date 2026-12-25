import { useEffect, useRef } from 'react';

/** The row to return to: the notice that was open, or, when it has left the list (hidden, say), the one after it. */
export function returnRow(closed: string, before: readonly string[], now: readonly string[]): string | null {
  if (now.includes(closed)) return closed;
  const at = before.indexOf(closed), present = new Set(now);
  if (at < 0) return null;
  return before.slice(at + 1).find(id => present.has(id)) ?? before.slice(0, at).reverse().find(id => present.has(id)) ?? null;
}

/**
 * On phones a notice replaces its list, so the list starts again at the top when it returns. However the notice was
 * closed (its own Back, the browser's, a swipe), bring back its row and put the keyboard on it.
 */
export function useListPlace(noticeId: string, ids: readonly string[], replacesList: boolean) {
  const last = useRef<{ id: string; ids: readonly string[] } | null>(null), current = useRef(ids);
  current.current = ids;
  if (noticeId && replacesList) last.current = { id: noticeId, ids: ids.includes(noticeId) || !last.current ? ids : last.current.ids };
  useEffect(() => {
    const place = last.current;
    if (noticeId || !place) return;
    last.current = null;
    let frame = 0, tries = 0;
    const find = () => {
      const id = returnRow(place.id, place.ids, current.current), row = id ? document.querySelector<HTMLElement>(`[data-row-id="${CSS.escape(id)}"]`) : null;
      // The rows may need a moment to come back; give up after about a second rather than move the page later.
      if (!row) { if (tries++ < 60) frame = requestAnimationFrame(find); return; }
      row.scrollIntoView({ block: 'center' });
      if (!document.activeElement || document.activeElement === document.body) row.querySelector<HTMLElement>('.pc-row-title')?.focus({ preventScroll: true });
    };
    frame = requestAnimationFrame(find);
    return () => cancelAnimationFrame(frame);
  }, [noticeId]);
}
