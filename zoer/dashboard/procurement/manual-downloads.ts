import { host } from '../bridge';
import { paged } from './status-data';
import { publisherLink, type PublisherLink } from './publisher-links';
import { PUBLISHER_RECEIPT_PREFIX, publisherSignInOrigin, type PublisherReceipt } from './publisher-receipts';
import { documentFileKey } from './document-identity';
import { parseDeadline } from './deadline';

/** Why a BC Bid file is not saved (Zoer's `MissingFileReason`). */
export type ManualReason = 'neverTried' | 'retryDue' | 'retryScheduled' | 'waitingForBrowser' | 'skipped' | 'manual' | 'tooLarge' | 'unavailable' | 'exhausted';
export interface ManualFile { recordId: string; title: string; url: string; name: string; size: number | null; reason: ManualReason; documentId: string | null; error: string | null; closingAt: number | null; open: boolean; noticeUrl?: string | null; closing?: string | null }
export interface ManualFilePage { total: number; counts: Record<ManualReason, number>; files: ManualFile[] }

export const FAILURE_OPTIONS = [
  { reason: 'retryDue', label: 'Ready to retry' },
  { reason: 'waitingForBrowser', label: 'Waiting for browser' },
  { reason: 'retryScheduled', label: 'Retry scheduled' },
  { reason: 'exhausted', label: 'Retry limit reached' },
  { reason: 'unavailable', label: 'Unavailable' },
  { reason: 'skipped', label: 'Skipped by a person' },
] as const satisfies readonly { reason: ManualReason; label: string }[];

/** The filter chips, in the order a person works through them. Each maps to the host's reasons. */
export const REASON_FILTERS: { id: string; label: string; hint: string; reasons: ManualReason[] }[] = [
  { id: 'mine', label: 'Taken over by you', hint: 'You are getting these; Zoer leaves them alone', reasons: ['manual'] },
  { id: 'large', label: 'Too large for Zoer', hint: 'Over your download limit in Settings, or over 150 MiB: add them yourself (up to 1 GiB)', reasons: ['tooLarge'] },
  { id: 'failed', label: 'Failed', hint: 'Zoer tried and could not save them', reasons: FAILURE_OPTIONS.map(item => item.reason) },
  { id: 'never', label: 'Not tried yet', hint: 'Still in the automatic queue', reasons: ['neverTried'] },
];
export const REASON_TEXT: Record<ManualReason, string> = {
  manual: 'Taken over by you', tooLarge: 'Too large to download automatically', exhausted: 'Failed 6 times; Zoer stopped trying', unavailable: 'Zoer cannot download it',
  retryDue: 'Failed; Zoer retries it next run', retryScheduled: 'Failed; Zoer retries it later', waitingForBrowser: 'Waiting for BC Bid’s browser check', skipped: 'Skipped by a person', neverTried: 'Not tried yet',
};

export const isFailureFilter = (filter: string) => filter === 'failed' || FAILURE_OPTIONS.some(item => item.reason === filter);
function reasonsForFilter(filter: string): ManualReason[] {
  const option = FAILURE_OPTIONS.find(item => item.reason === filter);
  return option ? [option.reason] : REASON_FILTERS.find(item => item.id === filter)?.reasons ?? [];
}
export const readManualFiles = (input: { scope: 'open' | 'all'; filter: string; search: string; offset: number; limit: number }): Promise<ManualFilePage> =>
  host('catalog.documentQueueFiles', { scope: input.scope, reason: reasonsForFilter(input.filter).join(','), search: input.search, offset: input.offset, limit: input.limit });

// A literal inside a chat request must not grant additional @references through a title, search or URL.
const chatLiteral = (value: string) => JSON.stringify(value).replaceAll('@', '\\u0040');
export function downloadQueueTask({ scope, filter, search }: { scope: 'open' | 'all'; filter: string; search: string }) {
  const reason = filter === 'failed' ? 'failed' : reasonsForFilter(filter)[0];
  return `@plugin:bc-bid-monitor Check Manual downloads using zoer_read_plugin_catalog with operation downloadFiles, scope ${scope}${reason ? `, reason ${reason}` : ''}${search ? `, search ${chatLiteral(search)}` : ''}. Page through the matches. Group them by reason, identify which files are due for retry, and tell me which ones need my help. Only inspect the queue.`;
}

export function downloadFileTask(file: ManualFile, intent: 'inspect' | 'recover' = 'recover') {
  const target = `recordId ${chatLiteral(file.recordId)}, ${file.documentId ? `documentId ${chatLiteral(file.documentId)}` : `attachment URL ${chatLiteral(file.url)}`}`;
  const check = `@plugin:bc-bid-monitor Check this attachment in my Procurement catalog (${target}). Read the record and its current downloadFiles entry. If it is already saved, review its extracted text with documentText and summarize it.`;
  if (intent === 'inspect') return `${check} Report its current status, the last error or extraction warning, and the next available step. Use read-only tools throughout.`;
  return `${check} If a retry is due for this exact documentId, preview documents.download for this one file using the configured download browser. For a never-tried file without a documentId, preview a download by recordIds only if the record lists this as its sole attachment. If the preview shows a provider error on the selected browser, report its last failure and the other configured browser choices. Otherwise, if eligible, run documents.download with that plan. Read the run receipt and the saved document row before reporting success. If it is waiting, manually held, over the size limit, or a retry would include other files, explain the next step. Leave those files alone.`;
}

/** Takes a file over (the automatic queue leaves it alone) or hands it back; returns the file row to complete. */
export const setManualFile = (recordId: string, url: string, manual: boolean): Promise<{ documentId: string | null; manual: boolean }> =>
  host('catalog.manualDownload', { recordId, url, manual });

/** One publisher page (bids&tenders or Bonfire) a BC Bid notice points to, with the files it lists when Zoer read it. */
export interface PublisherPage {
  url: string; label: PublisherLink['label']; kind: PublisherLink['kind']; state: string; message?: string;
  /** The saved bids&tenders notice (its files are listed there, each behind the supplier sign-in). */
  recordId?: string; buyerNumber?: string; files: { url: string; name: string; saved: boolean; documentId?: string }[];
}
export interface PublisherNotice { id: string; title: string; number: string; closing: string | null; open: boolean; pages: PublisherPage[] }

const DAY = 86_400_000;
const isOpen = (closing: string | null, status: unknown, now: number) => {
  if (typeof status === 'string' && /closed|awarded|cancel/i.test(status)) return false;
  const deadline = parseDeadline(closing);
  return !deadline || (deadline.precision === 'instant' ? deadline.time : Date.parse(`${deadline.date}T23:59:59-08:00`)) >= now - DAY / 24;
};

interface DirectPublisherRow { id: string; title: string; url: string; number: string; closing: string | null; status: string }

/** Publisher notices from BC Bid and the buyer catalog, open ones soonest closing first. */
export function publisherNotices(receipts: any[], linked: Map<string, { url: string; name: string }[]>, saved: Map<string, { url: string; id: string; status: string }[]>, now = Date.now(), direct: DirectPublisherRow[] = []): PublisherNotice[] {
  const notices: PublisherNotice[] = [];
  const filesFor = (recordId?: string) => recordId ? (linked.get(recordId) ?? []).map(file => {
    const row = (saved.get(recordId) ?? []).find(doc => documentFileKey(doc.url) === documentFileKey(file.url));
    return { url: file.url, name: file.name, saved: row?.status === 'downloaded', ...(row ? { documentId: row.id } : {}) };
  }) : [];
  const represented = new Set<string>();
  const buyerNumbers = new Map(direct.map(row => [row.id, row.number]));
  for (const row of receipts) {
    let receipt: PublisherReceipt;
    try { receipt = JSON.parse(row.data); } catch { continue; }
    const pages: PublisherPage[] = [];
    for (const outcome of receipt.outcomes ?? []) {
      const link = publisherLink(outcome.url);
      if (!link) continue;
      // A portal link Zoer matched to a saved bids&tenders notice opens that notice, not the portal's home page.
      const matched = /^opportunity:bidsandtenders:([a-z0-9-]+?)(\.net)?:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/.exec(outcome.recordId ?? '');
      const notice = link.kind === 'portal' && link.label === 'bids&tenders' && matched
        ? { url: `https://${matched[1]}.bidsandtenders.${matched[2] ? 'net' : 'ca'}/Module/Tenders/en/Tender/Detail/${matched[3]}`, kind: 'notice' as const } : { url: link.url, kind: link.kind };
      represented.add(notice.url);
      const recordId = outcome.recordId ?? (link.recordId && linked.has(link.recordId) ? link.recordId : undefined);
      const files = filesFor(recordId);
      const buyerNumber = recordId && buyerNumbers.get(recordId);
      pages.push({ url: notice.url, label: link.label, kind: notice.kind, state: outcome.state, ...(outcome.message ? { message: outcome.message } : {}), ...(recordId ? { recordId } : {}), ...(buyerNumber ? { buyerNumber } : {}), files });
    }
    if (!pages.length) continue;
    const closing = (row.closingAt || row.closingDate || null) as string | null;
    notices.push({ id: row.id, title: row.title, number: String(row.number ?? ''), closing, open: isOpen(closing, row.status, now), pages });
  }
  for (const row of direct) {
    const link = publisherLink(row.url);
    if (link?.kind !== 'notice' || link.recordId !== row.id || represented.has(link.url)) continue;
    const files = filesFor(row.id);
    if (!files.length) continue;
    notices.push({ id: row.id, title: row.title, number: row.number, closing: row.closing, open: isOpen(row.closing, row.status, now),
      pages: [{ ...link, buyerNumber: row.number, state: 'refreshed', files }] });
  }
  const at = (notice: PublisherNotice) => { const deadline = parseDeadline(notice.closing); return deadline ? deadline.precision === 'instant' ? deadline.time : Date.parse(deadline.date) : Number.POSITIVE_INFINITY; };
  return notices.sort((a, b) => Number(b.open) - Number(a.open) || (a.open ? at(a) - at(b) : at(b) - at(a)) || a.id.localeCompare(b.id));
}

const chunks = <T,>(items: T[], size: number) => Array.from({ length: Math.ceil(items.length / size) }, (_, index) => items.slice(index * size, index * size + size));

/** Reads every publisher check with the BC Bid notice it belongs to, the bids&tenders files it found and which are saved. */
export async function readPublisherNotices(now = Date.now()) {
  const receipts = await paged(`SELECT s.key, r.id, r.title, json_extract(r.data,'$.closingAt') AS closingAt, json_extract(r.data,'$.closingDate') AS closingDate,
    json_extract(r.data,'$.status') AS status, json_extract(r.data,'$.opportunityId') AS number, s.data FROM workspace_state s
    JOIN records r ON r.id=json_extract(s.data,'$.recordId') WHERE s.key LIKE ? ORDER BY s.key`, [`${PUBLISHER_RECEIPT_PREFIX}%`]);
  const direct = await paged(`SELECT id, title, json_extract(data,'$.detailUrl') AS url, json_extract(data,'$.externalId') AS number,
    json_extract(data,'$.closingAt') AS closingAt, json_extract(data,'$.closingDate') AS closingDate, json_extract(data,'$.status') AS status
    FROM records WHERE id LIKE 'opportunity:bidsandtenders:%' AND json_extract(data,'$.attachments[0].url') IS NOT NULL ORDER BY id`, []);
  const ids = new Set<string>(direct.map(row => row.id));
  for (const row of receipts) {
    let receipt: PublisherReceipt;
    try { receipt = JSON.parse(row.data); } catch { continue; }
    for (const outcome of receipt.outcomes ?? []) if (outcome.recordId) ids.add(outcome.recordId);
  }
  const linked = new Map<string, { url: string; name: string }[]>(), saved = new Map<string, { url: string; id: string; status: string }[]>();
  for (const part of chunks([...ids], 190)) {
    const marks = part.map(() => '?').join(',');
    const { rows } = await host('catalog.query', { statement: `SELECT id, json_extract(data,'$.attachments') AS attachments FROM records WHERE id IN (${marks})`, parameters: part });
    for (const row of rows) {
      let list: any[] = [];
      try { list = JSON.parse(row.attachments ?? '[]'); } catch { /* none */ }
      linked.set(row.id, list.filter(item => typeof item?.url === 'string').map(item => ({ url: item.url, name: String(item.name || item.url) })));
    }
    const docs = await paged(`SELECT id, record_id AS recordId, url, status FROM documents WHERE record_id IN (${marks})`, part);
    for (const doc of docs) saved.set(doc.recordId, [...(saved.get(doc.recordId) ?? []), doc]);
  }
  return publisherNotices(receipts, linked, saved, now, direct.map(row => ({
    id: row.id, title: row.title, number: row.number, url: row.url, status: row.status, closing: row.closingAt || row.closingDate || null,
  })));
}

/**
 * The chat draft that asks the AI to get one publisher page's files with the saved account: which account tools to
 * use, where each file goes, and to stop and say what the account needs when the site asks for more setup.
 */
export function publisherTask(notice: Pick<PublisherNotice, 'id' | 'title' | 'number'>, page: PublisherPage) {
  const origin = signInOrigin(page);
  const signIn = page.label === 'Bonfire' ? ` with targetUrl ${new URL(page.url).origin}/login` : ' using the account’s saved login URL';
  const target = page.recordId ?? notice.id;
  const files = page.files.filter(file => !file.saved);
  const listed = files.slice(0, 25).map(file => `- ${file.name.slice(0, 120)} → attachmentUrl ${file.url}`).join('\n');
  const text = `@plugin:bc-bid-monitor Use my saved ${page.label} supplier account to download the bid documents for “${notice.title.slice(0, 160)}”${notice.number ? ` (${notice.number})` : ''} and save them to Zoer.

1. Find the account with zoer_search_accounts (origin ${origin}), then zoer_open_account_browser${signIn}. Submit the sign-in and check it worked.
2. Open ${page.url}
3. If the site asks for registration, plan-taker status, acceptance of terms, payment, a bid commitment, or additional verification, stop and tell me exactly what the site asks for.
4. Download each bid document, then zoer_list_account_downloads. If it reports accessIssue, stop and tell me what the account needs.
5. Save each file with zoer_save_account_download (pluginId bc-bid-monitor, recordId ${target}${files.length ? ', attachmentUrl from the list below' : ''}).
6. Read that record with zoer_read_plugin_catalog to verify the saved document IDs and report any missing files.
${files.length ? `\nFiles listed on the publisher page:\n${listed}${files.length > 25 ? `\n- …and ${files.length - 25} more on the page` : ''}\n` : ''}
At the end, tell me which files were saved and anything the account still needs.`;
  return text.replace(/(\s)@/g, '$1\\u0040').slice(0, 4000);
}

export const signInOrigin = (page: Pick<PublisherPage, 'url' | 'label'>) => publisherSignInOrigin(page);
