/** True when a key press belongs to a text field or another widget that reads letters. */
export const typingTarget = (target: unknown) => typeof HTMLElement !== 'undefined' && target instanceof HTMLElement
  && !!target.closest('input,textarea,select,[contenteditable]:not([contenteditable=false]),[role=combobox],[role=textbox],[role=listbox],[role=menu]');

/**
 * What a key press does to an open notice (pure apart from the target check): `j` next, `k` previous, Escape leaves the
 * expanded view. Ignored with modifiers, inside text fields, or when another handler already used the key.
 */
export function noticeKeyAction(event: Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'altKey' | 'defaultPrevented' | 'target'>, expanded: boolean): 'next' | 'previous' | 'collapse' | null {
  if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || typingTarget(event.target)) return null;
  if (event.key === 'Escape') return expanded ? 'collapse' : null;
  return event.key === 'j' ? 'next' : event.key === 'k' ? 'previous' : null;
}
