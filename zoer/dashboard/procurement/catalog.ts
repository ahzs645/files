import { metadataPredicates, type MetadataFilters } from './metadata-filter';
import { currentCategoryRecordIds } from './category-review-query';
import { CLOSING_TODAY_TEXT, NO_FIXED_DATE_FROM, NO_FIXED_DATE_TEXT, addDays, deadlineState, parseDeadline, zoneDate } from './deadline';
import { acceptingSql, closingValueSql, effectiveStatusSql, type EffectiveStatus } from './lifecycle';

/** Effective states the Status filter offers besides Open (lifecycle.ts). */
export const LIFECYCLE_FILTERS: readonly Exclude<EffectiveStatus, 'open'>[] = ['closed', 'awarded', 'cancelled', 'unknown'];
import { CANONICAL_MARKER, canonicalNoticeSql } from './canonical';
import { excludeSql } from './exclude';
import { HIDDEN_IDS_SQL } from './state-contract';
import { cleanRegionText } from './region';
import { parseTaxonomyFilter, taxonomyPredicate } from './taxonomy-contract';

export type ProcurementSource = {
  id: string;
  label: string;
  jurisdiction: string;
  description: string;
  mode: 'scraper' | 'csv-import' | 'planned';
  url: string;
};

export const SOURCES: readonly ProcurementSource[] = [
  { id: 'bc-bid', label: 'BC Bid', jurisdiction: 'British Columbia', description: 'Saved BC Bid opportunities and contract awards.', mode: 'scraper', url: 'https://bcbid.gov.bc.ca' },
  { id: 'canadabuys', label: 'CanadaBuys', jurisdiction: 'Canada', description: 'Federal notices collected from the official dataset or imported from CSV files.', mode: 'csv-import', url: 'https://canadabuys.canada.ca/en/tender-opportunities' },
  { id: 'bidsandtenders', label: 'bids&tenders (BC)', jurisdiction: 'British Columbia', description: 'Open opportunities from BC municipalities, regional districts and other public buyers on bids&tenders.', mode: 'scraper', url: 'https://bidsandtenders.com' },
  { id: 'municipal-sites', label: 'BC local government websites', jurisdiction: 'British Columbia', description: 'Bids listed on the own websites of BC municipalities and regional districts that publish them outside BC Bid and bids&tenders.', mode: 'scraper', url: 'https://rdn.bc.ca/current-bid-opportunities' },
  { id: 'browser-sites', label: 'BC sites (your browser)', jurisdiction: 'British Columbia', description: 'Bids pages of BC sites that block automated requests (CivicInfo BC, Kelowna, YVR, BC Ferries and others), loaded in your Zoer browser.', mode: 'scraper', url: 'https://www.civicinfo.bc.ca/bids' },
];

export function sourceId(data: { sourceId?: unknown } | null | undefined): string {
  return typeof data?.sourceId === 'string' && data.sourceId !== '' ? data.sourceId : 'bc-bid';
}

export function safeSourceUrl(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    const url = new URL(raw);
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}

/** Preserve source date/time text and add the shared open/closed judgement (see deadline.ts). */
export function deadlineLabel(raw: unknown, now: number | Date = Date.now()): string {
  if (typeof raw !== 'string' || !raw.trim()) return 'Not provided';
  const value = raw.trim(), parsed = parseDeadline(value), state = deadlineState(value, now);
  if (parsed && parsed.date >= NO_FIXED_DATE_FROM) return `${value} · ${NO_FIXED_DATE_TEXT} (placeholder date)`;
  const judgement = state === 'closed' ? ' · Deadline passed' : state === 'closing_today_time_unverified' ? ` · ${CLOSING_TODAY_TEXT}` : '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return parsed ? `${value} (date only)${judgement}` : `${value} (invalid date)`;
  if (!parsed) return `${value} (unrecognized date)`;
  return parsed.precision === 'date' ? `${value} (timezone not specified)${judgement}` : `${value}${judgement}`;
}

/**
 * Which records the Opportunities list holds: opportunities, unless the link names a type. A supplier filter also keeps
 * awards, because only awards have suppliers. 'all' stays reachable through the Notice type filter.
 */
export const listKind = (kind: string | null, supplier: string, closingSoon: boolean) => closingSoon ? 'opportunity' : kind ?? (supplier ? 'all' : 'opportunity');

export type ProcurementQueryOptions = MetadataFilters & {
  source?: string;
  kind?: 'all' | 'opportunity' | 'award';
  search?: string;
  region?: string; category?: string; buyer?: string; supplier?: string; classification?: string;
  /** BC place (places.ts): `m:<municipality>` or `rd:<regional district>`. */
  place?: string;
  /**
   * An AI label from a successful categorizing review (not an on-demand evidence run). Spellings that differ only in
   * case, spaces or hyphens match too ("Closing date passed", "closing-date-passed"); see aiLabelPattern.
   */
  aiLabel?: string;
  starred?: boolean;
  deadline?: 'all' | 'week';
  /** Exclude words (exclude.ts); comma/line separated. */
  exclude?: string;
  /**
   * Notices hidden as "not relevant" (`procurement:hidden:*` workspace keys). Omitted = no hidden handling (other
   * callers keep their rows); the Opportunities list passes `exclude` by default. Adds a `hidden` column.
   */
  hidden?: 'exclude' | 'include' | 'only';
  /** Frozen "now" for deadline filters and ordering; defaults to the current time. */
  asOf?: number;
  /** `include` lists every saved row, duplicates and merged CanadaBuys amendments too (default: one row per notice). */
  duplicates?: 'include';
  /** Opportunities in one effective lifecycle state (lifecycle.ts); `open` lists use the review scope's `open=1`. */
  lifecycle?: Exclude<EffectiveStatus, 'open'>;
  after?: string;
  limit?: number;
  /**
   * `id` pages by cursor (`after`); other sorts page by `offset`. `date-asc` is "Closing soonest" (openFirstOrder, the
   * same order as the table): upcoming deadlines soonest first, then unknown ones, then passed ones newest first.
   */
  sort?: 'id' | 'date-desc' | 'date-asc' | 'updated';
  offset?: number;
  /** Extra parameterized WHERE fragment (review-workspace filters) over unaliased `records`. */
  where?: { sql: string; parameters: (string | number)[] };
  /** Custom parameterized ORDER BY (pages by offset like the dated sorts); overrides `sort`'s order. */
  order?: { sql: string; parameters: (string | number)[] };
};

const field = (key: string) => `json_extract(data,'$.${key}')`;
// CASE keeps compatibility with the host's deliberately small SQL function list.
const source = `coalesce(CASE WHEN ${field('sourceId')}='' THEN NULL ELSE ${field('sourceId')} END, 'bc-bid')`;
const title = `coalesce(${field('description')}, ${field('opportunityDescription')}, ${field('title')}, '')`;
const buyer = `coalesce(${field('issuedBy')}, ${field('issuingOrganization')}, '')`;
/** SQL test for a value with an explicit UTC offset (an instant). */
export const zonedSql = (value: string) => `${value} GLOB '????-??-??[Tt ]??:??*[Zz]' OR ${value} GLOB '????-??-??[Tt ]??:??*[+-]??:??'`;
/** A notice's deadline value (lifecycle.ts `closingValue`): `closingAt`, else `closingNormalized.value`, else the source's `closingDate` text. */
export const closingSql = closingValueSql();
/**
 * A row's date for lists and ordering: the notice's closing value, its placeholder's raw text (collectors store
 * `closingDate: null` + `closingDateRaw` for "no fixed date"), else an award's date (awards have no closing fields).
 */
const deadline = `coalesce(${field('closingAt')},${field('closingDate')},${field('closingDateRaw')},${field('awardDate')})`;
/**
 * SQL approximation of `deadlineSortTime` as a julian day: offset values are instants; date-only and timezone-less values
 * count to the end of their calendar day in Vancouver (start of day + 32 h: exact in PST, an hour lenient in PDT). Blank,
 * free-text and non-ISO values are NULL (unknown), including bare numbers SQLite would read as julian days.
 */
export const deadlineTimeSql = (value: string) => `CASE WHEN ${value} NOT GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]*' THEN NULL WHEN ${zonedSql(value)} THEN julianday(${value}) ELSE julianday(${value}, 'start of day', '+32 hours') END`;
/**
 * "Closing soonest" for every list and table: over a projected `deadlineTime` alias (deadlineTimeSql), upcoming
 * deadlines ascending, then unknown ones, then closed ones newest-closed first. A date-only deadline counts to the end
 * of its day, so it follows that day's timed deadlines and precedes the next day's: sources interleave by day instead
 * of all date-only values sorting ahead of (or behind) every timestamp. `now` is a julian-day SQL expression.
 */
export const openFirstOrder = (now = "julianday('now')") => `CASE WHEN deadlineTime IS NULL THEN 1 WHEN deadlineTime < ${now} THEN 2 ELSE 0 END, CASE WHEN deadlineTime >= ${now} THEN deadlineTime ELSE -deadlineTime END`;
export const OPEN_FIRST_ORDER = openFirstOrder();

/**
 * The same AI tag written several ways ("Closing date passed", "closing date passed", "closing-date-passed") is one
 * tag: lower case, with every run of spaces, hyphens and underscores read as one space.
 */
export const labelKey = (label: string) => label.trim().toLowerCase().replace(/[\s_-]+/g, ' ');
/**
 * GLOB pattern over a review's JSON `labels` text matching every spelling of one tag (labelKey): each letter as a
 * `[xX]` class, and each run of spaces, hyphens and underscores as one `[- _]`. GLOB has no escape character, so its
 * own wildcards become one-character classes; quotes and backslashes keep their JSON escapes.
 */
export function aiLabelPattern(label: string): string {
  const char = (c: string) => { const lower = c.toLowerCase(), upper = c.toUpperCase(); return lower !== upper && lower.length === 1 && upper.length === 1 ? `[${lower}${upper}]` : '*?['.includes(c) ? `[${c}]` : c; };
  const words = label.trim().split(/[\s_-]+/).filter(Boolean).map(word => [...JSON.stringify(word).slice(1, -1)].map(char).join(''));
  return `*"${words.join('[- _]')}"*`;
}

/** The host bridge rejects longer statements with a generic message; say what to change instead. */
export const STATEMENT_LIMIT = 10_000;
export function checkStatementSize(...statements: string[]) {
  if (statements.some(statement => statement.length > STATEMENT_LIMIT)) throw Error('Too many filters for one query. Remove some exclude words or other filters and try again.');
}

/** Read-only, bounded catalog query. Counts retain filters but ignore the cursor. */
export function buildProcurementQuery(options: ProcurementQueryOptions = {}) {
  const filters = ["kind IN ('opportunity', 'award')"];
  const countParameters: (string | number)[] = [];
  // One row per notice (duplicates.ts): CanadaBuys amendments show their current version, merged rows and repeated
  // awards are not listed; a local copy of a BC Bid notice is listed only within its own source.
  // A review scope (`where`) built on openSql already holds these predicates; they are not repeated (statement limit).
  if (options.duplicates !== 'include' && !options.where?.sql.includes(CANONICAL_MARKER)) filters.push(canonicalNoticeSql('', { crossSource: options.source && options.source !== 'all' ? 'include' : 'exclude', source: options.source }));
  if (options.kind && options.kind !== 'all') {
    filters.push('kind=?'); countParameters.push(options.kind);
  }
  if (options.source && options.source !== 'all') {
    filters.push(`${source}=?`); countParameters.push(options.source);
  }
  if (options.region !== undefined && options.region !== '') {
    // A region saved from bulleted CanadaBuys text (`*British Columbia`) also matches the cleaned value records now hold.
    const region = `coalesce(${field('region')},${field('issuingLocation')},'')`, cleaned = cleanRegionText(options.region);
    if (cleaned && cleaned !== options.region) { filters.push(`${region} IN (?,?)`); countParameters.push(options.region, cleaned); }
    else { filters.push(`${region}=?`); countParameters.push(options.region); }
  }
  for (const [key,expression] of [['buyer',buyer],['supplier',`coalesce(${field('successfulSupplier')},'')`],['classification', `coalesce(CASE WHEN ${field('classificationCodes')}='' OR ${field('classificationCodes')}='[]' THEN NULL ELSE ${field('classificationCodes')} END, CASE WHEN ${field('commodities')}='' OR ${field('commodities')}='[]' THEN NULL ELSE ${field('commodities')} END, ${field('sourceCategory')},${field('category')},'')`]] as const) { if (options[key] !== undefined && options[key] !== '') {
    if (key === 'classification' && parseTaxonomyFilter(options[key])) { const query = taxonomyPredicate(options[key]!); filters.push(query.sql); countParameters.push(...query.parameters); }
    else { filters.push(`${expression}=?`);countParameters.push(options[key]!); }
  } }
  const metadata = metadataPredicates(options); if (metadata.sql !== '1=1') { filters.push(metadata.sql); countParameters.push(...metadata.parameters); }
  const place = options.place?.match(/^(m|rd):(.+)$/);
  if (place) { filters.push(`${field(place[1] === 'm' ? 'place.municipality' : 'place.regionalDistrict')}=?`); countParameters.push(place[2]); }
  if (options.starred) filters.push(`${field('starred')}=1`);
  if (options.aiLabel?.trim()) {
    // The host does not allow json_each. Keep existing JSON-text membership, but
    // select the current categorization first (alternate JSON escape spellings still differ).
    filters.push(`id IN (${currentCategoryRecordIds("json_extract(c.result,'$.labels') GLOB ?")})`);
    countParameters.push(aiLabelPattern(options.aiLabel));
  }
  if (options.search?.trim()) {
    const searchable = [title, buyer, field('externalId'), field('opportunityId'), field('sourceKey'), field('importKey'), field('successfulSupplier'), field('status'), field('region')];
    filters.push(`CASE WHEN ${searchable.map(expression => `coalesce(${expression}, '') LIKE ? ESCAPE '\\'`).join(' OR ')} THEN 1 ELSE 0 END=1`);
    const literal = `%${options.search.trim().replace(/[\\%_]/g, '\\$&')}%`;
    countParameters.push(...searchable.map(() => literal));
  }
  const excluded = excludeSql(options.exclude);
  if (excluded) { filters.push(excluded.sql); countParameters.push(...excluded.parameters); }
  if (options.hidden === 'exclude') filters.push(`id NOT IN (${HIDDEN_IDS_SQL})`);
  else if (options.hidden === 'only') filters.push(`id IN (${HIDDEN_IDS_SQL})`);
  const asOf = options.asOf ?? Date.now(), asOfIso = new Date(asOf).toISOString(), today = zoneDate(asOf);
  if (options.deadline === 'week') {
    // Source-open (lifecycle.ts); the window below already excludes passed, placeholder and unknown closing dates.
    const closing = closingSql;
    filters.push(`kind='opportunity' AND ${acceptingSql()}`);
    // SQL approximation of deadlineState (deadline.ts): values with an explicit offset compare as instants
    // (SQLite would read offset-less input as UTC). Date-only and timezone-less values compare by calendar
    // date against today in America/Vancouver, so a same-day date-only notice stays listed (time unverified).
    filters.push(`CASE WHEN ${zonedSql(closing)} THEN CASE WHEN julianday(${closing})>=julianday(?) AND julianday(${closing})<=julianday(?)+7 THEN 1 ELSE 0 END WHEN ${closing} GLOB '????-??-??*' THEN CASE WHEN ${closing}>=? AND ${closing}<? THEN 1 ELSE 0 END ELSE 0 END=1`);
    countParameters.push(asOfIso, asOfIso, today, addDays(today, 8));
  }
  if (options.lifecycle && LIFECYCLE_FILTERS.includes(options.lifecycle)) {
    const status = effectiveStatusSql(asOf);
    filters.push(`kind='opportunity' AND ${status.sql}=?`); countParameters.push(...status.parameters, options.lifecycle);
  }
  if (options.where?.sql && options.where.sql !== '1=1') { filters.push(options.where.sql); countParameters.push(...options.where.parameters); }
  const where = filters.join(' AND ');
  const parameters = [...countParameters];
  const dated = options.sort === 'date-desc' || options.sort === 'date-asc' || options.sort === 'updated' || !!options.order;
  const cursor = options.after && !dated ? ' AND id>?' : '';
  if (cursor) parameters.push(options.after!);
  if (options.order) parameters.push(...options.order.parameters);
  else if (options.sort === 'date-asc') parameters.push(asOfIso, asOfIso);
  const limit = Number.isFinite(options.limit) ? Math.max(1, Math.min(50, Math.floor(options.limit!))) : 25;
  parameters.push(limit);
  const offset = dated && Number.isFinite(options.offset) ? Math.max(0, Math.min(100_000, Math.floor(options.offset!))) : 0;
  if (dated) parameters.push(offset);
  const order = options.order ? options.order.sql : options.sort === 'updated' ? 'updated_at DESC, id'
    : options.sort === 'date-asc' ? `${openFirstOrder('julianday(?)')}, title, id`
    : dated ? `CASE WHEN coalesce(${deadline}, '')='' THEN 1 ELSE 0 END, coalesce(${deadline}, '') DESC, id` : 'id';
  const projection = [
    'id', 'kind', `${title} AS title`, `${source} AS sourceId`,
    ...['sourceKey', 'importKey', 'externalId', 'opportunityId'].map(key => `${field(key)} AS ${key}`),
    `${buyer} AS buyer`, `${deadline} AS deadline`, `${field('starred')} AS starred`,
    `coalesce(${field('detailUrl')}, ${field('sourceUrl')}) AS sourceUrl`,
    `${field('status')} AS status`, `coalesce(${field('type')}, ${field('opportunityType')}) AS type`,
    `coalesce(${field('region')}, ${field('issuingLocation')}) AS region`,
    `${field('importedAt')} AS importedAt`, `${field('sourceFileName')} AS sourceFileName`,
    'updated_at AS catalogUpdatedAt',
    // Closing soonest orders by the table's own key (the closing value only, so awards and placeholders are unknown).
    ...(options.sort === 'date-asc' && !options.order ? [`${deadlineTimeSql(closingSql)} AS deadlineTime`] : []),
    ...(options.hidden ? [options.hidden === 'exclude' ? '0 AS hidden' : options.hidden === 'only' ? '1 AS hidden' : `CASE WHEN id IN (${HIDDEN_IDS_SQL}) THEN 1 ELSE 0 END AS hidden`] : []),
  ];
  return {
    statement: `SELECT ${projection.join(', ')} FROM records WHERE ${where}${cursor} ORDER BY ${order} LIMIT ?${dated ? ' OFFSET ?' : ''}`,
    parameters,
    countStatement: `SELECT count(*) AS total FROM records WHERE ${where}`,
    countParameters,
    /** The WHERE clause alone (over unaliased `records`), for snapshots and matrix counts; parameters = countParameters. */
    where,
  };
}
