import { attachmentInventory } from '../notice-attachments';

/**
 * Recovering one BC Bid posting a stopped or stale full collection missed, with the existing actions only:
 * a one-page targeted search (`scrape.targeted`) saves a posting that is not in the catalog yet, and "Capture current
 * detail page" (`detail.capture`) refreshes one that is (it refuses a page that matches no saved notice). Each result
 * is read back by the exact process number before it counts as recovered. Pure: the panel does the reads and runs.
 */

/** BC Bid's public detail address, the same pattern `scrape.details` validates (zoer/src/missing-details.ts). */
const DETAIL = /^https:\/\/bcbid\.gov\.bc\.ca\/page\.aspx\/en\/(?:rfp|bpm)\/process_manage_extranet\/(\d{1,10})\/?(?:[?#].*)?$/i;
export const detailUrl = (processId: string) => `https://bcbid.gov.bc.ca/page.aspx/en/bpm/process_manage_extranet/${processId}`;

export type PostingRef = { processId: string; recordId: string; url: string };
/** A BC Bid detail address or its process number (digits only); anything else says what to paste. */
export function parsePosting(text: string): PostingRef | { error: string } | null {
  const value = text.trim();
  if (!value) return null;
  const processId = /^\d{1,10}$/.test(value) ? value : DETAIL.exec(value)?.[1];
  if (!processId) return { error: 'Paste a BC Bid opportunity address (…/process_manage_extranet/<number>) or its process number.' };
  const id = String(Number(processId));
  return { processId: id, recordId: `opportunity:${id}`, url: detailUrl(id) };
}

export interface SavedPosting { saved: boolean; title: string | null; buyer: string | null; opportunityId: string | null; lastSeen: string | null; links: number; savedFiles: number }
/** What the catalog holds for the posting (`catalog.record` reply); `saved` false when no BC Bid record has that process number. */
export function savedPosting(reply: any, processId: string): SavedPosting {
  const record = reply?.record, data = record?.data ?? {};
  const saved = !!record && record.kind === 'opportunity' && String(data.processId ?? '') === processId && (!data.sourceId || data.sourceId === 'bc-bid');
  if (!saved) return { saved: false, title: null, buyer: null, opportunityId: null, lastSeen: null, links: 0, savedFiles: 0 };
  const inventory = attachmentInventory(Array.isArray(data.attachments) ? data.attachments : [], reply?.documents ?? []);
  const text = (value: unknown) => typeof value === 'string' && value.trim() ? value.trim() : null;
  return { saved, title: text(record.title) ?? text(data.title), buyer: text(data.issuedBy) ?? text(data.organization) ?? text(data.buyer), opportunityId: text(data.opportunityId),
    lastSeen: text(data.observedAt) ?? text(data.lastSeenAt) ?? text(data.updatedAt), links: inventory.length, savedFiles: inventory.filter(row => row.saved).length };
}

/** The one-page search for a posting not saved yet: the opportunity number or title words the person typed, details on. */
export const searchInput = (keyword: string) => ({ keyword: keyword.trim(), maxPages: 1, details: true });

/**
 * Whether a finished recovery run saved this posting. A page capture names the page it read (`sourceUrl`): another
 * page means the wrong notice was open. Either way the record is read back by its process number; a search that ran
 * but did not save it says so (BC Bid's keyword search is not checked against the results).
 */
export function recoveryResult(kind: 'search' | 'capture', processId: string, run: { status: string; error?: string | null; output?: any } | undefined, after: SavedPosting | undefined, before: SavedPosting | undefined): { ok: boolean; text: string } | null {
  if (!run || !['succeeded', 'failed', 'cancelled', 'outcome_unknown'].includes(run.status)) return null;
  if (run.status !== 'succeeded') return { ok: false, text: `The ${kind === 'search' ? 'search' : 'capture'} did not finish (${run.error || run.status}). Nothing is counted as recovered.` };
  const sourceUrl = typeof run.output?.sourceUrl === 'string' ? run.output.sourceUrl : null;
  if (kind === 'capture' && sourceUrl && DETAIL.exec(sourceUrl)?.[1] !== processId)
    return { ok: false, text: `The open page was not process ${processId} (${sourceUrl}). Open the address above in the collection browser and capture again.` };
  if (!after) return null;
  if (!after.saved) return { ok: false, text: kind === 'search'
    ? `The search finished but process ${processId} is still not saved. Try its exact title words as the keyword, or capture a BC Bid listing page that shows it.`
    : `Process ${processId} is still not saved.` };
  const changed = !before?.saved || before.lastSeen !== after.lastSeen || before.links !== after.links;
  return { ok: true, text: `Read back: process ${processId}${after.opportunityId ? ` (${after.opportunityId})` : ''} is saved with ${after.links} attachment link${after.links === 1 ? '' : 's'}${changed ? '' : '; nothing on the page had changed'}. Download its files from the notice.` };
}
