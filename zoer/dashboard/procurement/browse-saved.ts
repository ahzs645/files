import { SAVED_STATUS_SCOPES, type ProcurementFilters, type SavedStatusScope } from './state-contract';
import { METADATA_FILTER_KEYS } from './metadata-filter';
import { parseExcludeTerms } from './exclude';
import { SOURCES } from './catalog';

const sourceName = (id: string) => SOURCES.find(source => source.id === id)?.label ?? id;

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
 * What the Saved searches sheet says about the current filters, specific to the ones in use: the status scope and AI
 * tag are saved and used by alerts too (Zoer's alert query reads both since 2026-12-10), review filters are not saved.
 */
export function savedFilterNotes({ statusScope, aiLabel, review, hidden }: { statusScope?: SavedStatusScope; aiLabel?: string; review: string[]; hidden: boolean }): string[] {
  const notes: string[] = [];
  const kept = [statusScope && `status “${SCOPE_TEXT[statusScope]}”`, aiLabel && `AI tag “${aiLabel}”`].filter(Boolean) as string[];
  if (kept.length) notes.push(`Saving keeps the ${kept.join(' and the ')}; opening the search and its alerts apply ${kept.length === 1 ? 'it' : 'them'}.`);
  if (review.length) notes.push(`Not saved: ${review.join('; ')}. Review filters stay on this page only.`);
  if (hidden) notes.push('Saved searches and alerts always leave out hidden notices.');
  return notes;
}

const STATUS_PILL: Record<SavedStatusScope, string> = { open: 'Open', closed: 'Closed (incl. deadline passed)', awarded: 'Awarded', cancelled: 'Cancelled', unknown: 'Status or closing date unknown' };
const METADATA_TEXT: Record<string, string> = { currentType: 'Notice type', industryCategory: 'Industry', officialRegion: 'Official region', opportunityType: 'Opportunity type', historicalType: 'Historical type', gsin: 'GSIN', issueFrom: 'Issued from', issueTo: 'Issued to', closingFrom: 'Closing from', closingTo: 'Closing to' };

/**
 * The filters a saved search holds, one short phrase each ("Open", "Search: roof", "Excluding 3 words"), for the
 * pills above Save and the line under each saved search. Empty when the search would match every saved notice.
 */
export function savedFilterPills(f: Partial<ProcurementFilters>): string[] {
  const out: string[] = [];
  if (f.source && f.source !== 'all') out.push(sourceName(f.source));
  if (f.kind === 'opportunity') out.push('Opportunities'); else if (f.kind === 'award') out.push('Awards');
  if (f.statusScope) out.push(STATUS_PILL[f.statusScope]); else if (f.status) out.push(`Source says “${f.status}”`);
  if (f.deadline === 'week') out.push('Closing in 7 days');
  if (f.shortlist) out.push('Shortlisted');
  const text: [string, unknown][] = [['Search', f.search], ['Region', f.region], ['Place', f.place?.replace(/^(m|rd):/, '')], ['Buyer', f.buyer], ['Supplier', f.supplier], ['Category', f.category], ['AI tag', f.aiLabel],
    ...METADATA_FILTER_KEYS.filter(key => key !== 'status').map(key => [METADATA_TEXT[key] ?? key, f[key]] as [string, unknown])];
  for (const [label, value] of text) if (typeof value === 'string' && value.trim()) out.push(`${label}: ${value.trim()}`);
  if (f.classification) out.push('Classification');
  const words = parseExcludeTerms(f.exclude);
  if (words.length) out.push(`Excluding ${words.length} word${words.length === 1 ? '' : 's'}`);
  return out;
}
