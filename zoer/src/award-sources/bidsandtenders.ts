import { addMonths } from '../../../packages/shared/src/contractAwardTerm';
import { bidsAndTendersInstant, detailUrl, noticeNumber, noticeStoreRows, parseNoticePage, searchUrl, splitZoned, type ListingRow, type NoticePage } from '../connectors/bidsandtenders';
import { decodeEntities } from '../connectors/html';
import type { ConnectorPortal } from '../connectors/types';

/**
 * bids&tenders award results for the BC portals (checked 2026-11-28 on nanaimo and metrovancouver, 8 requests):
 *
 * - The same session search as open notices answers `status=Awarded` (Nanaimo 439, Metro Vancouver 823 awarded
 *   notices). The listing rows have no awardee, value or award date.
 * - The public notice page (`Tender/Detail/<Id>`, allowed by the portals' robots.txt) adds `Bid Awarded Date`
 *   (a date and zone label, `Fri Nov 6, 2026 (YST)`), `Duration in months` and an `Awarded` Ext.NET store with
 *   `CompanyName`, `Address1`, `City`, `ProvinceState`, `PostalCode`, `Country`, `Value` and the vendor's
 *   `PrimaryContact` and `Email`. `Value` was blank on every notice checked; it is kept when a buyer fills it in.
 * - No contract start or end date is published; `Duration in months` + the award date gives an estimated end only.
 *
 * Saved: the awardee company and its business address, the value when published, the award date and duration.
 * Not saved: the vendor's contact person and email, and plan-taker lists.
 */
export const SOURCE_ID = 'bidsandtenders';
export const PAGE_SIZE = 100;
/** Search pages per portal pass (5,000 awarded notices; Metro Vancouver lists 823). */
export const MAX_PAGES = 50;

/** Awarded notices, most recent closing first, so a first pass saves recent awards before old ones. */
export const awardedSearchUrl = (portal: ConnectorPortal, nodeId: string, start: number) => searchUrl(portal, nodeId, start, 'Awarded', PAGE_SIZE, 'DESC');

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
/** `Fri Nov 6, 2026` (optionally with a time and a zone label) as `2026-11-06`; the weekday must match. */
export function bidsAndTendersDay(text: unknown): string | undefined {
  const m = /^(Sun|Mon|Tue|Wed|Thu|Fri|Sat) (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (\d{1,2}), (\d{4})\b/.exec(splitZoned(String(text ?? '')).display);
  if (!m) return undefined;
  const [year, month, day] = [Number(m[4]), MONTHS.indexOf(m[2]), Number(m[3])], date = new Date(Date.UTC(year, month, day));
  if (date.getUTCMonth() !== month || date.getUTCDate() !== day || DAYS[date.getUTCDay()] !== m[1]) return undefined;
  return date.toISOString().slice(0, 10);
}

export interface Awardee { company: string; address: string | null; value: string | null; raw: Record<string, unknown> }
export interface AwardedNotice { page: NoticePage; awardedOn?: string; awardedText?: string; durationMonths?: number; awardees: Awardee[]; awardedStore: boolean }

const text = (value: unknown) => typeof value === 'string' ? decodeEntities(value).replace(/\s+/g, ' ').trim() : '';
/** Vendor contact fields are dropped before anything is kept. */
const PERSONAL = new Set(['PrimaryContact', 'Email', 'Phone', 'Fax']);

/** The notice page of an awarded notice; undefined when it is not a notice page (error, login). */
export function parseAwardedNotice(html: string): AwardedNotice | undefined {
  const page = parseNoticePage(html);
  if (!page) return undefined;
  const field = (label: string) => page.fields.find(item => item.label === label)?.value;
  const awardedText = field('Bid Awarded Date'), duration = field('Duration in months');
  const months = duration && /^\d{1,4}$/.test(duration.trim()) ? Number(duration.trim()) : undefined;
  const rows = noticeStoreRows(html, 'Awarded');
  const awardees = (rows ?? []).flatMap(row => {
    const item = row as Record<string, unknown>, company = text(item?.CompanyName);
    if (!company) return [];
    const address = [item.Address1, item.City, item.ProvinceState, item.PostalCode, item.Country].map(text).filter(Boolean).join(', ') || null;
    const raw = Object.fromEntries(Object.entries(item).filter(([key, value]) => !PERSONAL.has(key) && value !== '' && value !== null));
    return [{ company, address, value: text(item.Value) || null, raw }];
  });
  return { page, awardedOn: bidsAndTendersDay(awardedText), awardedText, durationMonths: months, awardees, awardedStore: !!rows };
}

export const awardKey = (portal: ConnectorPortal, id: string, index = 0) => `${portal.id}:${id.toLowerCase()}:${index}`;

/**
 * Award records of one awarded notice: one per awardee, or one with no supplier when the page names none (the notice
 * was awarded; the portal does not say to whom). `opportunityId` is the notice's opportunity `sourceKey`, so a saved
 * notice and its award share it.
 */
export function awardRecords(row: ListingRow, portal: ConnectorPortal, notice: AwardedNotice) {
  const id = row.Id.toLowerCase(), title = row.Title.trim(), page = notice.page;
  const closingDisplay = text(row.DateClosingDisplay), zone = typeof row.TimeZoneLabel === 'string' ? row.TimeZoneLabel : '';
  const closingAt = bidsAndTendersInstant(closingDisplay, zone);
  const number = noticeNumber(title, page.bidNumber);
  const estimate = notice.awardedOn && notice.durationMonths !== undefined ? addMonths(notice.awardedOn, notice.durationMonths) : null;
  const listing = Object.fromEntries(Object.entries(row).filter(([key, value]) => key !== 'Description' && value !== null && value !== ''));
  const fields: Array<[string, string | number | undefined]> = [
    ['Source', `bids&tenders · ${portal.label}`], ['Notice number', number], ['Bid status', page.status ?? text(row.Status)],
    ['Bid type', page.type], ['Bid classification', page.classification], ['Bid awarded date (source value)', notice.awardedText],
    ['Duration in months', notice.durationMonths], ['Bid closing date (source value)', closingDisplay ? `${closingDisplay}${zone.replace(/\s+$/, '')}` : undefined],
    ['Awardees named', notice.awardees.length],
  ];
  const base = {
    sourceId: SOURCE_ID,
    opportunityId: `${SOURCE_ID}:${portal.id}:${id}`,
    opportunityDescription: title,
    opportunityType: page.type || null,
    issuingOrganization: portal.label,
    issuingLocation: portal.place.municipality ?? portal.place.regionalDistrict ?? null,
    contractNumber: null,
    contactEmail: null,
    awardDate: notice.awardedOn ?? null,
    justification: null,
    sourceUrl: detailUrl(portal, id),
    portalId: portal.id, noticeNumber: number ?? null,
    ...(closingAt ? { closingAt } : {}),
    durationMonths: notice.durationMonths ?? null,
    contractEndEstimate: estimate,
    sourceStatus: page.status ?? (text(row.Status) || null),
    awardeePublished: notice.awardees.length > 0,
    sourceFields: fields.filter(([, value]) => value !== undefined && value !== '').map(([label, value]) => ({ label, value: String(value) })),
  };
  const awardees: Array<Awardee | null> = notice.awardees.length ? notice.awardees : [null];
  return awardees.map((awardee, index) => ({
    ...base,
    sourceAwardId: awardKey(portal, id, index),
    successfulSupplier: awardee?.company ?? null,
    supplierAddress: awardee?.address ?? null,
    // The portals do not state a currency; the value is kept as published.
    contractValueText: awardee?.value ?? null,
    currency: null,
    rawSourceData: { listing, ...(awardee ? { awarded: awardee.raw } : {}) },
  }));
}
