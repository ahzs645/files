import { SAVED_STATUS_SCOPES, type SavedStatusScope } from './state-contract';

/** Source statuses the Status menu leaves out: "Open" is its own choice, and these name a lifecycle choice it offers. */
const OPEN_WORDS = ['open', 'active'];
const LIFECYCLE_WORDS = ['closed', 'awarded', 'cancelled', 'canceled'];

/**
 * The toolbar's "Source says …" choices: one per status whatever its case (the status filter ignores case), without
 * the ones that would repeat a named choice ("Source says “Closed”" next to "Closed (incl. deadline passed)": the
 * lifecycle choice already holds every notice the source calls closed). The exact source text stays under
 * More filters › Source status. A status from the link is always offered, in the link's spelling.
 */
export function statusMenuOptions(values: string[], current: string): string[] {
  const seen = new Set<string>(), out: string[] = [];
  for (const value of values) {
    const key = value.trim().toLowerCase();
    if (!key || seen.has(key) || OPEN_WORDS.includes(key) || LIFECYCLE_WORDS.includes(key)) continue;
    seen.add(key); out.push(value);
  }
  if (current && !out.includes(current)) {
    const match = out.findIndex(value => value.toLowerCase() === current.toLowerCase());
    if (match >= 0) out[match] = current; else out.unshift(current);
  }
  return out;
}

/** "Closed" and "CLOSED" are one source status (the status filter ignores case); the first spelling stands for all. */
export function uniqueStatuses(values: [string, string][]): [string, string][] {
  const seen = new Set<string>();
  return values.filter(([value]) => { const key = value.trim().toLowerCase(); if (seen.has(key)) return false; seen.add(key); return true; });
}

/** The Status menu's Open or lifecycle choice as a saved search stores it. */
export function savedStatusScope(open: boolean, lifecycle: string | undefined): SavedStatusScope | undefined {
  if (open) return 'open';
  return SAVED_STATUS_SCOPES.includes(lifecycle as SavedStatusScope) ? lifecycle as SavedStatusScope : undefined;
}

const SCOPE_TEXT: Record<SavedStatusScope, string> = { open: 'Open', closed: 'Closed', awarded: 'Awarded', cancelled: 'Cancelled', unknown: 'Status unknown' };

/**
 * What the Saved searches sheet says about the current filters, specific to the ones in use: which are saved but not
 * yet used by alerts (Zoer's alert query reads neither the status scope nor the AI tag), and which are not saved.
 */
export function savedFilterNotes({ statusScope, aiLabel, review, hidden }: { statusScope?: SavedStatusScope; aiLabel?: string; review: string[]; hidden: boolean }): string[] {
  const notes: string[] = [];
  const kept = [statusScope && `status “${SCOPE_TEXT[statusScope]}”`, aiLabel && `AI tag “${aiLabel}”`].filter(Boolean) as string[];
  if (kept.length) {
    const also = [statusScope && 'in other statuses', aiLabel && 'without that tag'].filter(Boolean).join(' or ');
    notes.push(`Saving keeps the ${kept.join(' and the ')}, and opening the search applies ${kept.length === 1 ? 'it' : 'them'}. Alerts don’t use ${kept.length === 1 ? 'it' : 'them'} yet, so an alert for this search can also list notices ${also}.`);
  }
  if (review.length) notes.push(`Not saved: ${review.join('; ')}. Review filters stay on this page only.`);
  if (hidden) notes.push('Saved searches and alerts always leave out hidden notices.');
  return notes;
}
