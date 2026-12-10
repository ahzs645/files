import { addDays, parseDeadline, shortDate } from './deadline';
import { agree, findPlaces } from './places';

/**
 * Possible duplicate notices: the same opportunity posted on two portals, or reposted under a new number.
 * Ported from rfp-fullstack-project pipelines/deduplicator.py: an exact key first (normalised title + buyer + closing
 * day), then a weighted score — title 0.4, buyer 0.3, closing date 0.2, URL 0.1 — shown at 0.85 or more. Buyer names
 * are compared once legal forms ("Inc", "Ltd"), "City of"-style prefixes, punctuation and accents are gone
 * (LeadScout company-identity.ts). Two different municipalities with the same short name (City and District of
 * North Vancouver) never count as the same buyer. The same title words from the same buyer are always shown, whatever
 * the closing dates (a repost, a second phase or a parallel posting): the label names the other notice's closing day.
 * The same notice link counts in full only when the titles share at least SAME_LINK_TITLE of their words: portals such
 * as CanadaBuys give many notices one generic page link, and that link says nothing about which notice it is.
 * Nothing is merged; people decide.
 */
export const DUPLICATE_THRESHOLD = 0.85;
export const WEIGHTS = { title: 0.4, buyer: 0.3, date: 0.2, url: 0.1 } as const;
/** Candidates read per notice; the host returns at most 200 rows. */
export const CANDIDATE_LIMIT = 200;
/** Title-word similarity a shared link needs before it proves two rows are one notice. */
export const SAME_LINK_TITLE = 0.5;

export interface NoticeSummary { id: string; title: string; buyer: string; deadline: string | null; url: string | null; sourceId: string; externalId?: string | null; status?: string | null; /** Set on an earlier version folded into another record (canonical.ts). */ mergedInto?: string | null }
export interface DuplicateScore { score: number; exact: boolean; title: number; buyer: number; dayGap: number | null; sameUrl: boolean; reasons: string[]; /** Same title words and buyer, closing dates apart or unknown: shown at the threshold. */ sameTitleBuyer?: boolean }

const accents = (text: string) => text.normalize('NFD').replace(/[̀-ͯ]/g, '');
const LEGAL = /(?<![\p{L}\p{N}])(?:inc|incorporated|ltd|limited|llc|llp|corp|corporation|co|company|plc|ulc)(?![\p{L}\p{N}])\.?/giu;
const MUNICIPAL_PREFIX = /^(?:the\s+)?(?:corporation\s+of\s+the\s+)?(?:city|town|village|township|district(?:\s+municipality)?|(?:resort|regional|island|mountain\s+resort)\s+municipality|municipality)\s+of\s+(?:the\s+)?/;
const MUNICIPAL_SUFFIX = /,\s*(?:the\s+)?(?:corporation\s+of\s+the\s+)?(?:city|town|village|township|district)\s+of$/;

/** Buyer in one comparable spelling: "The Corporation of the City of Nanaimo" and "Nanaimo, City of" → "nanaimo". */
export function normalizeBuyer(name: unknown): string {
  if (typeof name !== 'string') return '';
  let text = accents(name).toLowerCase().replace(/[’']/g, '').replace(/\s*\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim();
  text = text.replace(MUNICIPAL_SUFFIX, '').replace(MUNICIPAL_PREFIX, '');
  return text.replace(LEGAL, ' ').replace(/&/g, ' and ').replace(/[^\p{L}\p{N}]+/gu, ' ').replace(/\s+/g, ' ').trim();
}

// Notice-type words and filler say nothing about which job it is.
const TITLE_NOISE = new Set(['a', 'an', 'and', 'the', 'of', 'for', 'to', 'in', 'on', 'at', 'by', 'with', 'or', 'rfp', 'rfq', 'rfi', 'rft', 'itt', 'itq', 'rfsq', 'rfeoi', 'eoi', 'nrfp', 'request', 'requests', 'proposal', 'proposals', 'quotation', 'quotations', 'quote', 'quotes', 'tender', 'tenders', 'invitation', 'bid', 'bids', 'notice', 'repost', 'reposted', 're', 'reissue', 'reissued', 'amended', 'amendment', 'no', 'number']);
/**
 * Title words: accents and punctuation off, notice-type words dropped, plural "s" trimmed. Reference numbers
 * ("RFP 2026-14", "25.144", "#10234") are dropped too: each portal numbers its copy differently. Short numbers stay
 * ("Phase 2" is not "Phase 3").
 */
export function titleTokens(title: unknown): string[] {
  if (typeof title !== 'string') return [];
  return accents(title).toLowerCase().replace(/[’']/g, '').replace(/\d+(?:[-./]\d+)+/g, ' ').split(/[^\p{L}\p{N}]+/u)
    .filter(word => word && !TITLE_NOISE.has(word) && (word.match(/\d/g)?.length ?? 0) < 3).map(word => word.length > 4 && word.endsWith('s') && !word.endsWith('ss') ? word.slice(0, -1) : word);
}
/** Dice coefficient over word multisets: 1 for the same words in any order. */
export function tokenSimilarity(a: readonly string[], b: readonly string[]): number {
  if (!a.length || !b.length) return 0;
  const counts = new Map<string, number>();
  for (const word of a) counts.set(word, (counts.get(word) ?? 0) + 1);
  let shared = 0;
  for (const word of b) { const n = counts.get(word) ?? 0; if (n) { shared++; counts.set(word, n - 1); } }
  return (2 * shared) / (a.length + b.length);
}

/** Calendar day of a closing value (YYYY-MM-DD), from ISO text or the source's own date text. */
export function closingDay(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  const iso = value.trim().match(/^(\d{4}-\d{2}-\d{2})/);
  if (iso) return iso[1];
  const parsed = parseDeadline(value.trim());
  return parsed ? parsed.date : null;
}
const dayNumber = (day: string) => Date.parse(`${day}T00:00:00Z`) / 86_400_000;

const canonicalUrl = (url: string | null | undefined) => {
  if (!url) return '';
  try { const parsed = new URL(url); return `${parsed.host.toLowerCase().replace(/^www\./, '')}${parsed.pathname.replace(/\/+$/, '')}${parsed.search}`; } catch { return ''; }
};

/** Buyer similarity: same normalised name (unless they are different municipalities), else word overlap. */
function buyerSimilarity(a: string, b: string): number {
  const na = normalizeBuyer(a), nb = normalizeBuyer(b);
  if (!na || !nb) return 0;
  if (na === nb) {
    const pa = agree(findPlaces(a)), pb = agree(findPlaces(b));
    return pa?.municipality && pb?.municipality && pa.municipality !== pb.municipality ? 0 : 1;
  }
  return tokenSimilarity(na.split(' '), nb.split(' '));
}

export function scoreDuplicate(a: NoticeSummary, b: NoticeSummary): DuplicateScore {
  const title = tokenSimilarity(titleTokens(a.title), titleTokens(b.title)), buyer = buyerSimilarity(a.buyer, b.buyer);
  const da = closingDay(a.deadline), db = closingDay(b.deadline), dayGap = da && db ? Math.abs(dayNumber(da) - dayNumber(db)) : null;
  // A date without a time zone can be a day off the same deadline (UTC versus Pacific), so one day apart counts
  // in full unless both sides are exact instants; further apart is a different deadline.
  const instants = parseDeadline(a.deadline)?.precision === 'instant' && parseDeadline(b.deadline)?.precision === 'instant';
  const date = dayGap === 0 || (dayGap === 1 && !instants) ? 1 : dayGap === 1 ? 0.5 : 0;
  const ua = canonicalUrl(a.url), sharedLink = !!ua && ua === canonicalUrl(b.url), sameUrl = sharedLink && title >= SAME_LINK_TITLE;
  const exact = title === 1 && buyer === 1 && dayGap === 0;
  const weighted = exact || sameUrl ? 1 : WEIGHTS.title * title + WEIGHTS.buyer * buyer + WEIGHTS.date * date;
  const sameTitleBuyer = title === 1 && buyer === 1 && weighted < DUPLICATE_THRESHOLD, score = sameTitleBuyer ? DUPLICATE_THRESHOLD : weighted;
  const pct = (value: number) => `${Math.round(value * 100)}%`, day = (value: string) => shortDate(value, 0, false).text;
  const reasons = sameTitleBuyer ? ['same title and buyer', db ? `closes ${day(db)}${da ? ` (this notice ${day(da)})` : ''}` : 'closing date not comparable'] : [
    ...(sameUrl ? ['same notice link'] : sharedLink ? ['shared portal link'] : []),
    buyer === 1 ? 'same buyer' : buyer >= 0.5 ? `buyer ${pct(buyer)} similar` : 'different buyer',
    title === 1 ? (a.title.trim().toLowerCase() === b.title.trim().toLowerCase() ? 'same title' : 'same title words') : `title ${pct(title)} similar`,
    dayGap === null ? 'closing date not comparable' : dayGap === 0 ? 'same closing day' : dayGap === 1 ? (instants ? 'closing dates 1 day apart' : 'closing within a day (a date has no time zone)') : `closing dates ${dayGap} days apart`,
  ];
  return { score: Math.round(score * 1000) / 1000, exact, title, buyer, dayGap, sameUrl, reasons, ...(sameTitleBuyer ? { sameTitleBuyer } : {}) };
}

/** "Same buyer, title 92% similar, same closing day". */
export const explainDuplicate = (score: DuplicateScore) => score.reasons.join(', ').replace(/^./, c => c.toUpperCase());

const field = (key: string) => `json_extract(data,'$.${key}')`;
const TITLE = `coalesce(${field('description')},${field('title')},title,'')`;
const BUYER = `coalesce(${field('issuedBy')},'')`;
const DEADLINE = `coalesce(${field('closingAt')},${field('closingDate')},'')`;
const SOURCE = `coalesce(CASE WHEN ${field('sourceId')}='' THEN NULL ELSE ${field('sourceId')} END,'bc-bid')`;
const PROJECTION = `id, ${TITLE} AS title, ${BUYER} AS buyer, ${DEADLINE} AS deadline, coalesce(${field('detailUrl')},${field('sourceUrl')}) AS url, ${SOURCE} AS sourceId, ${field('externalId')} AS externalId, ${field('status')} AS status, ${field('mergedInto')} AS mergedInto`;
/** The longest distinctive word of a buyer name, for a bounded LIKE (SQL here has no normalising functions). */
export function buyerKeyword(name: string): string | null {
  const words = normalizeBuyer(name).split(' ').filter(word => word.length >= 4 && !['ministry', 'department', 'services', 'service', 'government', 'british', 'columbia', 'canada', 'regional', 'district', 'school', 'authority', 'society'].includes(word));
  return words.sort((a, b) => b.length - a.length)[0] ?? null;
}
const likeLiteral = (text: string) => text.replace(/[\\%_]/g, '\\$&');

/**
 * One bounded read of candidate opportunities for `notice`: same title (case-insensitive), closing within a day,
 * or a buyer sharing its most distinctive word. Title and date matches sort first, so the 200-row cap drops the
 * weakest candidates. Host rules: one SELECT, whitelisted functions, no keyword directly before "(".
 */
export function duplicateCandidatesQuery(notice: NoticeSummary) {
  const day = closingDay(notice.deadline), keyword = buyerKeyword(notice.buyer);
  const tests: string[] = [`lower(${TITLE})=?`], parameters: (string | number)[] = [notice.title.toLowerCase()];
  if (day) for (const d of [addDays(day, -1), day, addDays(day, 1)]) { tests.push(`${DEADLINE} LIKE ?`); parameters.push(`${d}%`); }
  const rank = `CASE WHEN ${tests.join(' OR ')} THEN 0 ELSE 1 END`, rankParameters = [...parameters];
  if (keyword) { tests.push(`lower(${BUYER}) LIKE ? ESCAPE '\\'`); parameters.push(`%${likeLiteral(keyword)}%`); }
  return {
    statement: `SELECT ${PROJECTION} FROM records WHERE kind='opportunity' AND id<>? AND CASE WHEN ${tests.join(' OR ')} THEN 1 ELSE 0 END=1 ORDER BY ${rank}, id LIMIT ${CANDIDATE_LIMIT}`,
    parameters: [notice.id, ...parameters, ...rankParameters],
  };
}

/** Rows read for the notice itself, in the same shape as candidates. */
export const noticeSummaryQuery = (id: string) => ({ statement: `SELECT ${PROJECTION} FROM records WHERE id=?`, parameters: [id] });

export interface DuplicateMatch { notice: NoticeSummary; score: DuplicateScore }
/**
 * Candidates scoring at or above the threshold, best first. Rows folded into another record (an earlier BC Bid version,
 * an older CanadaBuys amendment) are not separate notices: they are never duplicates of the notice they belong to.
 */
export function findDuplicates(notice: NoticeSummary, candidates: readonly NoticeSummary[], threshold = DUPLICATE_THRESHOLD): DuplicateMatch[] {
  return candidates.filter(candidate => candidate.id !== notice.id && !candidate.mergedInto && candidate.id !== notice.mergedInto)
    .map(candidate => ({ notice: candidate, score: scoreDuplicate(notice, candidate) }))
    .filter(match => match.score.score >= threshold)
    .sort((a, b) => b.score.score - a.score.score || a.notice.id.localeCompare(b.notice.id));
}

/**
 * List-row indicator for one result page (≤ 25 rows) in one query: other opportunities with exactly the same title
 * (case-insensitive). Fuzzy-title duplicates are only found when a notice is opened; scanning the closing-date and
 * buyer candidates of 25 rows at once would exceed the host's 200-row read on a typical catalog.
 */
export function pageDuplicatesQuery(rows: readonly NoticeSummary[]) {
  const titles = [...new Set(rows.map(row => row.title.toLowerCase()).filter(Boolean))].slice(0, 25);
  if (!titles.length) return null;
  return { statement: `SELECT ${PROJECTION} FROM records WHERE kind='opportunity' AND lower(${TITLE}) IN (${titles.map(() => '?').join(',')}) ORDER BY id LIMIT ${CANDIDATE_LIMIT}`, parameters: titles };
}
/** Earlier BC Bid processes folded into `notice` (bcBidVersionGroups), newest first, from the candidate read. */
export const earlierVersions = (notice: NoticeSummary, candidates: readonly NoticeSummary[]) =>
  candidates.filter(candidate => candidate.mergedInto === notice.id && candidate.sourceId === 'bc-bid').sort((a, b) => b.id.localeCompare(a.id, undefined, { numeric: true }));
export function pageDuplicates(rows: readonly NoticeSummary[], candidates: readonly NoticeSummary[]): Map<string, DuplicateMatch[]> {
  const byTitle = new Map<string, NoticeSummary[]>();
  for (const candidate of candidates) { const key = candidate.title.toLowerCase(); byTitle.set(key, [...(byTitle.get(key) ?? []), candidate]); }
  const result = new Map<string, DuplicateMatch[]>();
  for (const row of rows) { const matches = findDuplicates(row, byTitle.get(row.title.toLowerCase()) ?? []); if (matches.length) result.set(row.id, matches); }
  return result;
}

// Canonical notices (one row per notice in lists, counts and totals) live in canonical.ts, re-exported here.
export * from './canonical';

/**
 * BC Bid notice versions. When a buyer amends a notice, BC Bid publishes it under a new process id (the record id) and
 * keeps its Opportunity ID and original issue date; the earlier process stays saved as "Open" until it closes. Rows
 * are one notice when they agree on all of:
 * - Opportunity ID (`opportunityId`). Alone it is not enough: some are buyer reference numbers ("2015-02",
 *   "RFP 62-2026") that other buyers and later years reuse;
 * - buyer (`normalizeBuyer`);
 * - issue day (`issueDate`): a repost under the same number is a new notice with a new issue date;
 * - title words at least BC_BID_VERSION_TITLE similar to the newest version's (an amendment may retitle slightly;
 *   two projects under one reference number do not match).
 * The newest version (highest process id) is the canonical record; `catalog.normalize` marks the others `mergedInto`.
 */
export const BC_BID_VERSION_TITLE = 0.8;
export interface VersionRow { id: string; data: { sourceId?: unknown; processId?: unknown; opportunityId?: unknown; issuedBy?: unknown; issueDate?: unknown; description?: unknown; title?: unknown; mergedInto?: unknown; mergeReason?: unknown } }
const processNumber = (row: VersionRow) => { const value = String(row.data.processId ?? row.id.replace(/^opportunity:/, '')); return /^\d+$/.test(value) ? Number(value) : -1; };
export function bcBidVersionGroups(rows: readonly VersionRow[], ownReason: string): { canonical: string; superseded: string[] }[] {
  const groups = new Map<string, VersionRow[]>();
  for (const row of rows) {
    const d = row.data;
    if (d.sourceId && d.sourceId !== 'bc-bid') continue;
    // A row someone else folded (another rule, a person) is left as it is.
    if (d.mergedInto && d.mergeReason !== ownReason) continue;
    const opportunity = typeof d.opportunityId === 'string' ? d.opportunityId.trim().toLowerCase() : '', buyer = normalizeBuyer(d.issuedBy);
    const issued = typeof d.issueDate === 'string' ? closingDay(d.issueDate) : null;
    if (!opportunity || !buyer || !issued || processNumber(row) < 0) continue;
    const key = [opportunity, buyer, issued].join('\u0001');
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  const result: { canonical: string; superseded: string[] }[] = [];
  for (const members of groups.values()) {
    if (members.length < 2) continue;
    const [newest, ...older] = [...members].sort((a, b) => processNumber(b) - processNumber(a) || (a.id < b.id ? 1 : -1));
    const words = titleTokens(newest.data.description ?? newest.data.title);
    const superseded = older.filter(row => tokenSimilarity(words, titleTokens(row.data.description ?? row.data.title)) >= BC_BID_VERSION_TITLE).map(row => row.id).sort();
    if (superseded.length) result.push({ canonical: newest.id, superseded });
  }
  return result.sort((a, b) => a.canonical < b.canonical ? -1 : 1);
}

/** Sources whose notices may repeat a BC Bid notice (local-government sites, bids&tenders, browser-loaded sites). */
export const CROSS_SOURCE_COPIES = ['municipal-sites', 'browser-sites', 'bidsandtenders'] as const;
/**
 * The BC Bid notice a local copy repeats, for `catalog.normalize`: the best candidate scoring at the threshold whose
 * closing day is within a day (same notice, not a repost or a later phase: `sameTitleBuyer`-only matches are left for
 * people to judge), or the same notice link.
 */
export function crossSourceMatch(notice: NoticeSummary, bcBid: readonly NoticeSummary[]): DuplicateMatch | null {
  const matches = findDuplicates(notice, bcBid).filter(match => match.score.sameUrl || (!match.score.sameTitleBuyer && match.score.dayGap !== null && match.score.dayGap <= 1));
  return matches[0] ?? null;
}
/** BC Bid notices indexed by closing day, so each copy is scored against the ±1-day candidates only. */
export function indexByClosingDay(notices: readonly NoticeSummary[]): (notice: NoticeSummary) => NoticeSummary[] {
  const byDay = new Map<string, NoticeSummary[]>();
  for (const notice of notices) { const day = closingDay(notice.deadline); if (day) byDay.set(day, [...(byDay.get(day) ?? []), notice]); }
  return notice => { const day = closingDay(notice.deadline); return day ? [addDays(day, -1), day, addDays(day, 1)].flatMap(d => byDay.get(d) ?? []) : []; };
}
