import { useEffect, useRef, type RefObject } from 'react';

const FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),summary,[tabindex]:not([tabindex="-1"])';
const lost = () => !document.activeElement || document.activeElement === document.body;

/**
 * For something that opens over or beside its list without being a dialog (a dialog does this itself): the keyboard goes
 * to `target` when it opens, and when it closes back to `find()` (the row it was showing, say) or to what opened it.
 * Focus that the reader has already moved somewhere else is left alone.
 */
export function useReturnFocus(target: RefObject<HTMLElement | null>, { enabled = true, find }: { enabled?: boolean; find?: () => HTMLElement | null } = {}) {
  const finder = useRef(find); finder.current = find;
  useEffect(() => {
    if (!enabled) return;
    const opener = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null, element = target.current;
    element?.focus({ preventScroll: true });
    return () => {
      const back = finder.current;
      requestAnimationFrame(() => { if (lost()) (back?.() ?? (opener?.isConnected ? opener : null))?.focus({ preventScroll: true }); });
    };
  }, [enabled]);
}

/** While `active`, Tab stays inside `root` and the rest of the page is out of reach, as in a dialog. */
export function useFocusTrap(root: RefObject<HTMLElement | null>, active: boolean) {
  useEffect(() => {
    if (!active) return;
    const keys = (event: globalThis.KeyboardEvent) => {
      const element = root.current;
      if (event.key !== 'Tab' || !element || event.defaultPrevented) return;
      // A dialog opened on top keeps its own focus.
      if (event.target instanceof Element && event.target.closest('dialog') && !element.contains(event.target)) return;
      const items = [...element.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(item => item.getClientRects().length > 0);
      if (!items.length) return;
      const first = items[0]!, last = items.at(-1)!, now = document.activeElement;
      if (!element.contains(now)) { event.preventDefault(); (event.shiftKey ? last : first).focus(); }
      else if (event.shiftKey && (now === first || !items.includes(now as HTMLElement))) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && now === last) { event.preventDefault(); first.focus(); }
    };
    document.addEventListener('keydown', keys, true);
    return () => document.removeEventListener('keydown', keys, true);
  }, [active]);
}
