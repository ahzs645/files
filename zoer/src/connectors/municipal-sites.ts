import { SITE_PORTALS, type SitePortal } from '../../dashboard/procurement/site-portals';
import { attachmentsAccess, cleanAttachments, type AttachmentLink } from './attachments';
import { ConnectorError, httpFailure, rethrowRunLimits } from './errors';
import { decodeEntities, htmlToText } from './html';
import type { ConnectorPortal, NetFetch, NoticeContact, PortalResult, SourceConnector } from './types';

/**
 * BC local governments that list bids on their own websites (Drupal views, eSolutions, Surrey's tender search).
 * One portal = one buyer's listing page, read as server-rendered HTML with plain GETs (no session, no scripts).
 *
 * 1. GET the listing, following `rel="next"` pages up to MAX_PAGES.
 * 2. GET the notice page of each notice that is not already closed (up to MAX_DETAILS) for the description,
 *    contacts and document links. A notice page that cannot be read leaves that record with listing fields only.
 *
 * Times: `closingAt` is an instant only when the page states the zone, either machine-readably (`<time datetime>`
 * whose wall-clock time in the buyer's zone equals the time printed beside it) or in words ("local time", "PDT").
 * Otherwise it is the calendar date alone, which the dashboard judges by date and labels "time unverified".
 */
export const SOURCE_ID = 'municipal-sites';
const MAX_PAGES = 3;
/** Notice pages read per portal per run; the busiest of these sites listed 13 open notices on 2026-10-03. */
const MAX_DETAILS = 25;
const MAX_COMOX_MEDIA_PAGES = 25;

const oneLine = (html: string) => htmlToText(html).replace(/\s*\n\s*/g, ' ').trim();
const attr = (tag: string, name: string) => decodeEntities(new RegExp(`\\b${name}\\s*=\\s*"([^"]*)"`, 'i').exec(tag)?.[1] ?? '');
/** An https URL on the web, resolved against the page; anything else (mailto:, javascript:, credentials) is dropped. */
export function resolveUrl(href: string, base: string): string | undefined {
  try {
    const url = new URL(href.trim(), base);
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : undefined;
  } catch { return undefined; }
}

// ---------------------------------------------------------------------------------------------
// Dates and zones
// ---------------------------------------------------------------------------------------------

const MONTHS: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };
const pad = (n: number) => String(n).padStart(2, '0');
const validDay = (y: number, m: number, d: number) => {
  const date = new Date(Date.UTC(y, m - 1, d));
  return m >= 1 && m <= 12 && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
};

export interface WallClock { date: string; hour?: number; minute?: number }
/**
 * Date and optional time printed on these sites: `October 27, 2026 at 3:00 PM`, `Oct 1, 2026 | 12:00 pm`,
 * `OCtober 16th, 2026 - 3:00 p.m.`, `10/14/26 2:00 pm` (only with `slash: 'mdy'`), `Tue, 10/27/2026 - 15:00`.
 */
export function parseWallClock(text: string, slash?: 'mdy'): WallClock | undefined {
  const value = text.replace(/\s+/g, ' ');
  let y = 0, m = 0, d = 0;
  const named = /\b(jan|feb|mar|apr|may|jun|jul|aug|sept?|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s*(\d{4})\b/i.exec(value);
  const slashed = slash === 'mdy' ? /\b(\d{1,2})\/(\d{1,2})\/(\d{4}|\d{2})\b/.exec(value) : null;
  const iso = /\b(\d{4})-(\d{2})-(\d{2})\b/.exec(value);
  if (named) [y, m, d] = [Number(named[3]), MONTHS[named[1].toLowerCase()], Number(named[2])];
  else if (slashed) [y, m, d] = [Number(slashed[3].length === 2 ? `20${slashed[3]}` : slashed[3]), Number(slashed[1]), Number(slashed[2])];
  else if (iso) [y, m, d] = [Number(iso[1]), Number(iso[2]), Number(iso[3])];
  else return undefined;
  if (!validDay(y, m, d)) return undefined;
  return { date: `${y}-${pad(m)}-${pad(d)}`, ...timeOf(value) };
}
/** Clock time in `3:00 PM`, `2:00pm`, `3:00 p.m.` or 24-hour `15:00` form. */
export function timeOf(text: string): { hour: number; minute: number } | {} {
  const twelve = /\b(\d{1,2}):(\d{2})\s*([ap])\.?\s*m\b\.?/i.exec(text);
  if (twelve) {
    const h = Number(twelve[1]), min = Number(twelve[2]);
    return h < 1 || h > 12 || min > 59 ? {} : { hour: (h % 12) + (twelve[3].toLowerCase() === 'p' ? 12 : 0), minute: min };
  }
  const day = /\b([01]?\d|2[0-3]):([0-5]\d)\b/.exec(text.replace(/\b\d{1,2}\/\d{1,2}\/\d{2,4}\b/, ''));
  return day ? { hour: Number(day[1]), minute: Number(day[2]) } : {};
}

const formatters = new Map<string, Intl.DateTimeFormat>();
function partsIn(ms: number, zone: string) {
  let f = formatters.get(zone);
  if (!f) formatters.set(zone, f = new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }));
  const p = Object.fromEntries(f.formatToParts(ms).filter(x => x.type !== 'literal').map(x => [x.type, Number(x.value)]));
  return { y: p.year, m: p.month, d: p.day, h: p.hour, min: p.minute, s: p.second };
}
/** `ms` as ISO with the zone's offset at that instant, e.g. `2026-10-27T15:00:00-07:00`. */
export function zonedIso(ms: number, zone: string): string {
  const p = partsIn(ms, zone);
  const offset = Math.round((Date.UTC(p.y, p.m - 1, p.d, p.h, p.min, p.s) - Math.floor(ms / 1000) * 1000) / 60000);
  const sign = offset < 0 ? '-' : '+', abs = Math.abs(offset);
  return `${p.y}-${pad(p.m)}-${pad(p.d)}T${pad(p.h)}:${pad(p.min)}:${pad(p.s)}${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}
/** The instant of a wall-clock time in `zone` (offset from Intl, so daylight saving is handled); undefined in a DST gap. */
export function wallClockInstant(clock: WallClock, zone: string): string | undefined {
  if (clock.hour === undefined || clock.minute === undefined) return undefined;
  const [y, m, d] = clock.date.split('-').map(Number);
  const guess = Date.UTC(y, m - 1, d, clock.hour, clock.minute);
  let ms = guess;
  for (let i = 0; i < 2; i++) {
    const p = partsIn(ms, zone);
    ms = guess - (Date.UTC(p.y, p.m - 1, p.d, p.h, p.min) - ms);
  }
  const p = partsIn(ms, zone);
  return p.y === y && p.m === m && p.d === d && p.h === clock.hour && p.min === clock.minute ? zonedIso(ms, zone) : undefined;
}
/**
 * Printed zone labels: the region and the offset each one states. Buyers keep typing "PST" after BC moved to
 * UTC−07 all year (March 2026), so a label that disagrees with its region's offset on that date claims only the date.
 */
const ABBREVIATIONS: Record<string, [zone: string, offset: string]> = {
  PST: ['America/Vancouver', '-08:00'], PDT: ['America/Vancouver', '-07:00'], MST: ['America/Edmonton', '-07:00'], MDT: ['America/Edmonton', '-06:00'],
};

export interface Moment { text: string; at?: string; precision: 'instant' | 'date' | 'none' }
/**
 * A date cell or value as source text plus what can be claimed about it. `<time datetime>` counts only when its
 * instant, shown in the buyer's zone, has the same date and time as the page prints: then it is an instant.
 * `ownLabels` (a portal's `ownZoneLabels`): a printed label also counts when it states the offset of the buyer's own zone
 * at that time (RDCK's "MST" for BC's all-year UTC−07), not only its own region's offset.
 */
export function readMoment(html: string, zone: string, slash?: 'mdy', ownLabels = false): Moment {
  const text = oneLine(html);
  const clock = parseWallClock(text, slash);
  for (const [, tag, inner] of html.matchAll(/(<time\b[^>]*>)([\s\S]*?)<\/time>/gi)) {
    const datetime = attr(tag, 'datetime'), shownText = oneLine(inner);
    const shown = timeOf(shownText) as { hour?: number; minute?: number };
    // A time-only element (Penticton's `2:00pm`) is checked against the date printed elsewhere in the cell.
    const date = parseWallClock(shownText, slash)?.date ?? clock?.date;
    if (shown.hour === undefined || !date || !/(?:Z|[+-]\d{2}:\d{2})$/i.test(datetime)) continue;
    const ms = Date.parse(datetime);
    if (!Number.isFinite(ms)) continue;
    const p = partsIn(ms, zone);
    if (p.h === shown.hour && p.min === shown.minute && date === `${p.y}-${pad(p.m)}-${pad(p.d)}`) return { text, at: zonedIso(ms, zone), precision: 'instant' };
  }
  if (!clock) return { text, precision: 'none' };
  const abbreviation = /\b(PST|PDT|MST|MDT)\b/.exec(text)?.[1];
  if (abbreviation && clock.hour !== undefined) {
    const [region, offset] = ABBREVIATIONS[abbreviation];
    const at = [...(ownLabels ? [zone] : []), region].map(candidate => wallClockInstant(clock, candidate)).find(value => value?.endsWith(offset));
    return at ? { text, at, precision: 'instant' } : { text, at: clock.date, precision: 'date' };
  }
  const stated = /\blocal time\b|\bpacific(?: time)?\b|\bPT\b/i.test(text);
  const pacific = /\bpacific\b|\bPT\b/i.test(text) ? 'America/Vancouver' : zone;
  const at = stated ? wallClockInstant(clock, pacific) : undefined;
  return at ? { text, at, precision: 'instant' } : { text, at: clock.date, precision: 'date' };
}

// ---------------------------------------------------------------------------------------------
// Listings
// ---------------------------------------------------------------------------------------------

export interface SiteRow {
  title: string; href?: string; number?: string; type?: string; status?: string; awarded?: string; summary?: string;
  closing?: string; posted?: string; updated?: string;
  /** Header → cell text, as published. */
  cells: Record<string, string>;
  /** The notice as the listing itself shows it (RDCK cards, RDBN rows, TNRD posts): no notice page is read for these. */
  inline?: NoticePage;
  /** Addenda the listing names among its documents. */
  addenda?: number;
  /** The same notice on BC Bid, when the listing links it ("View on BC Bid"). */
  bcBid?: { processId: string; url: string };
}
type Role = 'title' | 'number' | 'posted' | 'updated' | 'closing' | 'status' | 'type' | 'awarded';
const ROLES: [Role, RegExp][] = [
  ['title', /title|bid opportunit|^opportunit/i], ['number', /number|reference|competition|file no/i],
  ['posted', /posted|^post\b|issue/i], ['updated', /updated|modified/i], ['closing', /closing|closes|closed/i],
  ['status', /status/i], ['type', /^type$/i], ['awarded', /award/i],
];
/** Pages that say so are an empty list; anything else without a listing is a layout change, never "no notices". */
const EMPTY = /There are no results|no (?:open|current) (?:bid|tender|opportunit)[a-z ]*(?:at this time|posted)|No (?:bids|tenders|opportunities) (?:are )?(?:currently )?(?:available|posted)/i;

const cellsOf = (row: string) => [...row.matchAll(/<(t[dh])\b[^>]*>([\s\S]*?)<\/\1>/gi)].map(m => m[2]);

/** The first table with a title and a closing column, rows keyed by header role. */
export function parseTable(html: string): { rows: Array<SiteRow & { html: Partial<Record<Role, string>> }>; empty: boolean } {
  for (const [table] of html.matchAll(/<table\b[\s\S]*?<\/table>/gi)) {
    const rows = [...table.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].map(m => m[1]);
    const headerIndex = rows.findIndex(row => /<th\b/i.test(row));
    if (headerIndex < 0) continue;
    const headerCells = [...rows[headerIndex].matchAll(/<(t[dh])\b([^>]*)>([\s\S]*?)<\/\1>/gi)];
    const headers = headerCells.map(m => oneLine(m[3]).replace(/:\s*$/, ''));
    const roles = new Map<number, Role>(), taken = new Set<Role>();
    headers.forEach((header, i) => {
      // The Up&Up Drupal template leaves the title header empty; its class still says what the column is.
      // Dawson Creek prints the closing time in its own column after the date.
      const role = (/closing time/i.test(header) && taken.has('closing') ? 'closing' : undefined)
        ?? ROLES.find(([name, test]) => !taken.has(name) && test.test(header))?.[0]
        ?? (!header && !taken.has('title') && /views-field-title\b/.test(headerCells[i][2]) ? 'title' : undefined);
      if (role) { roles.set(i, role); taken.add(role); }
    });
    if (!taken.has('title') || !taken.has('closing')) continue;
    const parsed = rows.slice(headerIndex + 1).map(row => cellsOf(row)).filter(cells => cells.length === headers.length).map(cells => {
      const byRole: Partial<Record<Role, string>> = {};
      cells.forEach((cell, i) => { const role = roles.get(i); if (role) byRole[role] = byRole[role] === undefined ? cell : `${byRole[role]} ${cell}`; });
      const titleHtml = byRole.title ?? '';
      const link = /<a\b([^>]*)>([\s\S]*?)<\/a>/i.exec(titleHtml);
      // SRD prints the issue date inside the title cell; Penticton prints the number after the link.
      const issue = /<div\b[^>]*>[\s\S]*?Issue Date[\s\S]*?<\/div>/i.exec(titleHtml)?.[0];
      const bare = issue ? titleHtml.replace(issue, '') : titleHtml;
      const title = link ? oneLine(link[2]) : oneLine(bare);
      const trailing = link ? oneLine(bare.replace(link[0], '')) : '';
      const value = (role: Role) => byRole[role] !== undefined ? oneLine(byRole[role]!) : undefined;
      const number = value('number') ?? (trailing || undefined);
      return {
        title, href: link ? attr(link[1], 'href') || undefined : undefined,
        number: number && number !== '--' ? number : undefined, type: value('type') || undefined,
        status: value('status') || undefined, awarded: value('awarded') && value('awarded') !== '--' ? value('awarded') : undefined,
        closing: value('closing'), posted: value('posted') ?? (issue ? oneLine(issue).replace(/^Issue Date:\s*/i, '') : undefined), updated: value('updated'),
        cells: Object.fromEntries(headers.map((header, i) => [header || `Column ${i + 1}`, oneLine(cells[i])])),
        html: { ...byRole, ...(issue && !byRole.posted ? { posted: issue } : {}) },
      };
    }).filter(row => row.title);
    return { rows: parsed, empty: parsed.length === 0 };
  }
  if (EMPTY.test(htmlToText(html))) return { rows: [], empty: true };
  throw new ConnectorError('source_layout', 'The bids page no longer has a table with title and closing columns. The site layout changed; saved records are kept.');
}

/** Surrey's tender search: one card per notice (number, title, summary, type/status/year tags, Details link). */
export function parseCards(html: string): { rows: Array<SiteRow & { html: Partial<Record<Role, string>> }>; empty: boolean } {
  const parts = html.split(/<div\b[^>]*class="listing-view__item-body"[^>]*>/i).slice(1);
  const rows = parts.map(part => {
    const body = part.split(/<div\b[^>]*listing-view__item-link/i)[0];
    const link = /<div\b[^>]*listing-view__item-link[^>]*>\s*<a\b([^>]*)>/i.exec(part);
    const heading = /<h4\b[^>]*>([\s\S]*?)<\/h4>/i.exec(body);
    const tags = [...body.matchAll(/<span\b[^>]*class="tag"[^>]*>([\s\S]*?)<\/span>/gi)].map(m => oneLine(m[1]));
    const number = heading ? oneLine(body.slice(0, heading.index)) : '';
    const summary = heading ? oneLine(body.slice(heading.index + heading[0].length).replace(/<div\b[^>]*class="tags"[\s\S]*$/i, '')) : '';
    return {
      title: heading ? oneLine(heading[1]) : '', href: link ? attr(link[1], 'href') || undefined : undefined,
      number: number || undefined, type: tags[0], status: tags[1], summary: summary || undefined,
      cells: { Number: number, Title: heading ? oneLine(heading[1]) : '', Tags: tags.join(' · ') }, html: {},
    };
  }).filter(row => row.title && row.href);
  if (rows.length) return { rows, empty: false };
  if (EMPTY.test(htmlToText(html)) || /class="view-empty"/i.test(html)) return { rows: [], empty: true };
  throw new ConnectorError('source_layout', 'The tender search no longer shows notice cards. The site layout changed; saved records are kept.');
}

/**
 * Drupal list views (Quesnel's Up&Up list, Comox's CiviKit, RDN's 2026 site): one `views-row` (RDN: `list-item`
 * component) per notice inside the bids view, a heading link as title and labelled fields (`field__label`/`field__item`,
 * or `<strong>Closing Date: </strong>`).
 */
export function parseList(html: string): { rows: Array<SiteRow & { html: Partial<Record<Role, string>> }>; empty: boolean } {
  const start = html.search(/class="[^"]*\bview-id-[a-z_]*bid[a-z_]*\b/i);
  if (start < 0) {
    if (EMPTY.test(htmlToText(html))) return { rows: [], empty: true };
    throw new ConnectorError('source_layout', 'The bids page no longer has its bid list. The site layout changed; saved records are kept.');
  }
  const view = html.slice(start).split(/<(?:footer|nav)\b|class="region region-breadcrumbs"/i)[0];
  const rowStart = /class="[^"]*\bviews-row\b/i.test(view) ? /<div\b[^>]*class="[^"]*\bviews-row\b[^"]*"[^>]*>/i : /<div\b[^>]*class="list-item"[^>]*>/i;
  const rows = view.split(rowStart).slice(1).map(part => {
    const heading = /<h[2-4]\b[^>]*>([\s\S]*?)<\/h[2-4]>/i.exec(part);
    const link = /<a\b([^>]*)>/i.exec(heading?.[1] ?? '') ?? /<a\b([^>]*class="[^"]*button[^"]*"[^>]*)>/i.exec(part);
    const href = (link && attr(link[1], 'href')) || attr(/<article\b[^>]*>/i.exec(part)?.[0] ?? '', 'about') || undefined;
    const fields: Partial<Record<Role, string>> = {}, cells: Record<string, string> = {};
    const labelled = [
      ...[...part.matchAll(/<div\b[^>]*class="field__label"[^>]*>([\s\S]*?)<\/div>\s*<div\b[^>]*class="field__items?"[^>]*>([\s\S]*?)<\/div>/gi)].map(m => [m[1], m[2]]),
      ...[...part.matchAll(/<strong\b[^>]*>([^<]{2,40}?):?\s*<\/strong>([\s\S]*?)<\/div>/gi)].map(m => [m[1], m[2]]),
    ];
    for (const [rawLabel, value] of labelled) {
      const label = oneLine(rawLabel).replace(/:\s*$/, ''), text = oneLine(value);
      if (!label || !text) continue;
      cells[label] ??= text;
      const role: Role | undefined = /closing|deadline/i.test(label) ? 'closing' : /status/i.test(label) ? 'status' : /^type$/i.test(label) ? 'type'
        : /number|reference/i.test(label) ? 'number' : /posted|^post\b|issue/i.test(label) ? 'posted' : undefined;
      // Quesnel repeats "Application deadline" for its open-until-filled switch; only a dated value is the deadline.
      if (role && fields[role] === undefined && (role !== 'closing' || /\d{4}/.test(text))) fields[role] = value;
    }
    const summary = /views-field-body[^>]*>\s*<div\b[^>]*>([\s\S]*?)<\/div>/i.exec(part)?.[1];
    const title = heading ? oneLine(heading[1]) : '';
    const value = (role: Role) => fields[role] !== undefined ? oneLine(fields[role]!) : undefined;
    return {
      title, href, number: value('number'), type: value('type'), status: value('status'), closing: value('closing'), posted: value('posted'),
      summary: summary ? oneLine(summary) || undefined : undefined, cells: { Title: title, ...cells }, html: fields,
    };
  }).filter(row => row.title);
  if (rows.length || EMPTY.test(htmlToText(view)) || /class="view-empty"/i.test(view) || !/views-row|class="list-item"/i.test(view)) return { rows, empty: rows.length === 0 };
  throw new ConnectorError('source_layout', 'The bid list no longer shows titled notices. The site layout changed; saved records are kept.');
}

// ---------------------------------------------------------------------------------------------
// Regional district layouts (checked 2026-11-28): RDCK cards, RDBN deadline tables, TNRD posts
// ---------------------------------------------------------------------------------------------

export type ListedRow = SiteRow & { html: Partial<Record<Role, string>>; awardedLines?: string[] };
type Listing = { rows: ListedRow[]; empty: boolean };

/** The element whose start tag begins at `start`, with nested elements of the same name counted; undefined if unclosed. */
export function elementAt(html: string, start: number): { outer: string; inner: string } | undefined {
  const open = /^<([a-z][a-z0-9]*)\b[^>]*>/i.exec(html.slice(start));
  if (!open) return undefined;
  const tags = new RegExp(`<(/?)${open[1]}\\b[^>]*>`, 'gi');
  tags.lastIndex = start + open[0].length;
  let depth = 1;
  for (let m = tags.exec(html); m; m = tags.exec(html)) {
    if (m[0].endsWith('/>')) continue;
    depth += m[1] ? -1 : 1;
    if (!depth) return { outer: html.slice(start, m.index + m[0].length), inner: html.slice(start + open[0].length, m.index) };
  }
  return undefined;
}

/** Notice types printed before a title ("Request for Quote:", "Negotiated Request for Proposals:", "Invitation to Tender:"). */
const TYPE_WORDS = String.raw`((?:negotiated\s+)?request\s+for\s+(?:proposals?|quotes?|quotations?|qualifications?|information|expressions?\s+of\s+interest|standing\s+offers?|pre-?qualifications?)|invitation\s+to\s+(?:tender|quote|bid)|expressions?\s+of\s+interest|notice\s+of\s+intent(?:\s+to\s+(?:directly\s+)?award)?)`;
const NOTICE_TYPE = new RegExp(`^${TYPE_WORDS}\\s*:\\s*`, 'i');
/** A line that is only a notice type, with or without its colon ("Request for Proposal"). */
const TYPE_LINE = new RegExp(`^${TYPE_WORDS}\\s*:?\\s*$`, 'i');
/** RDBN-style notice numbers in document names: `RDBN-ENV-26-07`, `NOI-RDBN-BVPOOL-25-01`, `RDBN-SALE-Admin-25-01`. */
const DASHED_NUMBER = /\b(?:[A-Z]{2,}-)+(?:[A-Za-z]+-)*\d{2}-\d{2}\b/;
const ANCHORS = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
const anchorsIn = (html: string, inDocuments: boolean) => [...html.matchAll(ANCHORS)].map(m => [m[1], m[2], inDocuments] as const);
/** BC Bid's public page of a process, as BC Bid records save it (`detailUrl`). */
export const bcBidUrl = (processId: string) => `https://bcbid.gov.bc.ca/page.aspx/en/bpm/process_manage_extranet/${processId}`;
const BC_BID_LINK = /^https:\/\/(?:www\.)?bcbid\.gov\.bc\.ca\/page\.aspx\/en\/(?:bpm|rfp)\/process_manage_extranet\/(\d{1,10})\/?$/i;

/** Document links among `anchors` (see `documentLink`), each URL once. */
function linkedDocuments(anchors: ReadonlyArray<readonly [tag: string, inner: string, inDocuments: boolean]>, pageUrl: string): NoticePage['documents'] {
  const seen = new Set<string>(), documents: NoticePage['documents'] = [];
  for (const [tag, inner, inDocuments] of anchors) {
    const url = resolveUrl(attr(tag, 'href'), pageUrl);
    if (!url || seen.has(url)) continue;
    const doc = documentLink(url, (oneLine(inner) || attr(tag, 'title') || decodeURIComponent(url.split('/').pop() ?? '')).slice(0, 300), pageUrl, inDocuments);
    if (!doc) continue;
    seen.add(url);
    documents.push(doc);
  }
  return documents;
}
const addendaIn = (documents: NoticePage['documents']) => documents.filter(doc => /\baddend/i.test(doc.name)).length;

/** RDCK's contact block: name, role, email link and phone, each in its own line. */
function cardContact(block: string): NoticeContact[] {
  const name = oneLine(/<p\b[^>]*class="[^"]*\bfont-semibold\b[^"]*"[^>]*>([\s\S]*?)<\/p>/i.exec(block)?.[1] ?? '');
  const lines = [...block.matchAll(/<p\b[^>]*class="[^"]*\btext-sm\b[^"]*"[^>]*>([\s\S]*?)<\/p>/gi)].map(m => oneLine(m[1])).filter(Boolean);
  const email = EMAIL.exec(htmlToText(block))?.[0]?.toLowerCase();
  const phone = lines.map(line => PHONE.exec(line)?.[0]).find(Boolean);
  const role = lines.find(line => !PHONE.test(line) && !EMAIL.test(line));
  return email || (phone && name) ? [{ ...(name ? { name } : {}), ...(email ? { email } : {}), ...(phone ? { phone } : {}), ...(role ? { role } : {}), source: 'listing' }] : [];
}

/**
 * RDCK's WordPress grid: one `info-card` per notice with a status badge (Open, Closed, Awarded), a heading
 * `Request for Quote: PRJ26027: Fire Hall Back-Up Generators – Closes 2:00 PM (MST), December 17, 2026`, a description,
 * document buttons and a contact block. There are no notice pages: everything is read from the card.
 */
export function parseInfoCards(html: string, pageUrl: string): Listing {
  const starts = [...html.matchAll(/<div\b[^>]*class="info-card\b[^"]*"[^>]*>/gi)].map(m => m.index!);
  const rows = starts.map(start => elementAt(html, start)?.inner ?? '').map((card): ListedRow => {
    const status = oneLine(/<span\b[^>]*class="[^"]*\brounded-full\b[^"]*"[^>]*>([\s\S]*?)<\/span>/i.exec(card)?.[1] ?? '') || undefined;
    const heading = oneLine(/<h4\b[^>]*>([\s\S]*?)<\/h4>/i.exec(card)?.[1] ?? '');
    const closes = /^([\s\S]*?)\s+[–—-]\s+Closes\s+([\s\S]+)$/i.exec(heading);
    let head = closes ? closes[1] : heading, type: string | undefined;
    const typed = NOTICE_TYPE.exec(head);
    if (typed) {
      type = typed[1].replace(/\s+/g, ' ');
      head = head.slice(typed[0].length);
      // Some headings repeat the type inside the title ("Request for Proposals: Request for Proposals: Slocan River …").
      const again = NOTICE_TYPE.exec(head);
      if (again && again[1].toLowerCase() === typed[1].toLowerCase()) head = head.slice(again[0].length);
    }
    const title = head.trim();
    const wysiwygAt = card.search(/<div\b[^>]*class="[^"]*\bwysiwyg\b[^"]*"/i);
    const body = wysiwygAt >= 0 ? elementAt(card, wysiwygAt)?.inner ?? '' : '';
    const description = htmlToText(body);
    const buttons = [...card.matchAll(/<a\b([^>]*class="[^"]*\bbutton\b[^"]*"[^>]*)>([\s\S]*?)<\/a>/gi)].map(m => [m[1], m[2], true] as const);
    const documents = linkedDocuments([...buttons, ...anchorsIn(body, false)], pageUrl);
    const blocks = [...card.matchAll(/<div\b[^>]*class="contact-info"[^>]*>/gi)].map(m => elementAt(card, m.index!)?.inner ?? '');
    const contacts = blocks.length ? blocks.flatMap(cardContact) : contactsFrom(description, 'description');
    return {
      title, number: /^(PRJ\d{3,})\s*:/i.exec(title)?.[1].toUpperCase(), type, status, closing: closes?.[2],
      cells: { Status: status ?? '', Heading: heading }, html: closes ? { closing: closes[2] } : {},
      inline: { ...(description ? { description: description.slice(0, 20_000) } : {}), contacts: contacts.slice(0, 5), documents, fields: [] },
      addenda: addendaIn(documents),
    };
  }).filter(row => row.title);
  if (rows.length || /class="bids-tenders-grid"/i.test(html) || EMPTY.test(htmlToText(html))) return { rows, empty: rows.length === 0 };
  throw new ConnectorError('source_layout', 'The bids page no longer shows its notice cards. The site layout changed; saved records are kept.');
}

/** Labelled lines of a cell (`Closing Date:` then the date and time on the next lines) by label; unlabelled lines under ''. */
function labelledLines(cellHtml: string): Record<string, string> {
  const segments: Record<string, string> = { '': '' };
  let label = '';
  for (const line of htmlToText(cellHtml).split('\n')) {
    const labelled = /^([A-Za-z][A-Za-z ]{2,40}?)\s*:\s*(.*)$/.exec(line);
    if (labelled && /date|deadline|closing|inquir/i.test(labelled[1])) { label = labelled[1].trim(); segments[label] = labelled[2].trim(); continue; }
    segments[label] = `${segments[label] ?? ''} ${line}`.trim();
  }
  return segments;
}

/**
 * One RDBN row: the opportunity (type line, title lines, then a list of document links whose first name is the notice
 * number), the deadlines cell (`Inquiries Date:` and `Closing Date:`/`Updated Closing Date:`, each followed by a date
 * and "4:00 pm (local time)"), and the outcome cell (awardee and amount, "Not Awarded", "Sold …" or "Not Applicable").
 */
function deadlineRow(opportunity: string, deadlines: string, awarded: string, pageUrl: string): Omit<ListedRow, 'cells'> | undefined {
  const listAt = opportunity.search(/<ul\b/i);
  const lead = htmlToText(listAt >= 0 ? opportunity.slice(0, listAt) : opportunity).split('\n').map(line => line.trim()).filter(Boolean);
  let type: string | undefined;
  // The first line is the type when it ends with a colon ("Request for Quotations:", "Notice of Intent:") or is a known type.
  const typeLine = /^(.{3,60}?)\s*:\s*$/.exec(lead[0] ?? '') ?? TYPE_LINE.exec(lead[0] ?? '');
  if (typeLine && lead.length > 1) { type = typeLine[1].replace(/\s+/g, ' '); lead.shift(); }
  const title = lead.join(' ').replace(/\s+/g, ' ').trim();
  if (!title) return undefined;
  const documents: NoticePage['documents'] = [];
  let href: string | undefined, number: string | undefined;
  for (const [tag, inner] of anchorsIn(opportunity, true)) {
    const url = resolveUrl(attr(tag, 'href'), pageUrl), name = oneLine(inner);
    if (!url) continue;
    number ??= DASHED_NUMBER.exec(name)?.[0];
    // `download_file/view/<id>` serves the file itself; any other page on the site is the notice's own page (a form).
    if (/\/download_file\//i.test(new URL(url).pathname) && new URL(url).host === new URL(pageUrl).host) { if (!documents.some(doc => doc.url === url)) documents.push({ name: name.slice(0, 300) || 'Document', url }); }
    else if (new URL(url).host === new URL(pageUrl).host) href ??= url;
    else { const doc = documentLink(url, name.slice(0, 300), pageUrl, false); if (doc) documents.push(doc); }
  }
  number ??= DASHED_NUMBER.exec(title)?.[0];
  const dates = labelledLines(deadlines);
  const closingLabel = Object.keys(dates).find(label => /closing/i.test(label));
  const closing = (closingLabel ? dates[closingLabel] : dates['']) || undefined;
  const inquiriesLabel = Object.keys(dates).find(label => /inquir/i.test(label));
  const outcome = htmlToText(awarded).split('\n').map(line => line.trim()).filter(Boolean);
  const first = outcome[0] ?? '';
  const status = !first ? undefined : /^not awarded\b|^no award/i.test(first) ? 'Not Awarded' : /^sold\b/i.test(first) ? 'Sold'
    : /^cancel/i.test(first) ? 'Cancelled' : /^not applicable$/i.test(first) ? undefined : 'Awarded';
  return {
    title, href, number, type, status, awarded: outcome.length ? outcome.join('; ') : undefined, closing,
    html: closing ? { closing } : {}, awardedLines: outcome,
    inline: { contacts: [], documents, fields: inquiriesLabel && dates[inquiriesLabel] ? [{ label: 'Inquiries deadline (source value)', value: dates[inquiriesLabel] }] : [] },
    addenda: addendaIn(documents),
  };
}

/** RDBN's tables with Opportunities and Deadlines columns (the current year, and earlier years in accordions). */
export function parseDeadlineTable(html: string, pageUrl: string): Listing {
  const rows: ListedRow[] = [];
  let tables = 0;
  for (const [table] of html.matchAll(/<table\b[\s\S]*?<\/table>/gi)) {
    const trs = [...table.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].map(m => m[1]);
    const headerAt = trs.findIndex(tr => /<th\b/i.test(tr));
    if (headerAt < 0) continue;
    const headers = cellsOf(trs[headerAt]).map(cell => oneLine(cell));
    const column = (test: RegExp) => headers.findIndex(header => test.test(header));
    const [opportunity, deadline, award] = [column(/opportunit/i), column(/deadline/i), column(/award/i)];
    if (opportunity < 0 || deadline < 0) continue;
    tables++;
    for (const tr of trs.slice(headerAt + 1)) {
      const cells = cellsOf(tr);
      if (cells.length !== headers.length) continue;
      const row = deadlineRow(cells[opportunity], cells[deadline], award >= 0 ? cells[award] : '', pageUrl);
      if (row) rows.push({ ...row, cells: Object.fromEntries(headers.map((header, i) => [header || `Column ${i + 1}`, oneLine(cells[i])])) });
    }
  }
  if (tables || EMPTY.test(htmlToText(html))) return { rows, empty: rows.length === 0 };
  throw new ConnectorError('source_layout', 'The bids page no longer has its Opportunities and Deadlines table. The site layout changed; saved records are kept.');
}

/**
 * TNRD's Elementor post list. Its Open section shows each post in full: `Closing Date and Time: December 11, 2026,
 * 4:00 pm` (no zone, so the date alone is claimed), the description, a "View on BC Bid" link (kept as `bcBid`), or a
 * notice of intent to award with its challenge deadline. The Closed section lists titles only and is not read.
 */
export function parsePosts(html: string, pageUrl: string): Listing {
  const openAt = html.search(/<h2\b[^>]*>\s*Open\s*<\/h2>/i), closedAt = html.search(/<h2\b[^>]*>\s*Closed\s*<\/h2>/i);
  const section = html.slice(Math.max(openAt, 0), closedAt > openAt ? closedAt : undefined);
  const starts = [...section.matchAll(/<article\b[^>]*class="[^"]*\belementor-post\b[^"]*"[^>]*>/gi)].map(m => m.index!);
  const rows = starts.map(start => {
    const article = elementAt(section, start), tag = /^<article\b[^>]*>/i.exec(section.slice(start))![0];
    const inner = article?.inner ?? '', classes = attr(tag, 'class').split(/\s+/);
    const titled = /<h[23]\b[^>]*class="[^"]*elementor-post__title[^"]*"[^>]*>\s*<a\b([^>]*)>([\s\S]*?)<\/a>/i.exec(inner);
    const title = titled ? oneLine(titled[2]) : '';
    const dateText = oneLine(/<span\b[^>]*class="elementor-post-date"[^>]*>([\s\S]*?)<\/span>/i.exec(inner)?.[1] ?? '');
    const metaAt = inner.search(/<div\b[^>]*class="elementor-post__meta-data"/i);
    const meta = metaAt >= 0 ? elementAt(inner, metaAt) : undefined;
    const body = meta ? inner.slice(metaAt + meta.outer.length) : titled ? inner.slice(titled.index + titled[0].length) : inner;
    const lines = htmlToText(body).split('\n').filter(line => !/^View on BC Bid$/i.test(line));
    const text = lines.join('\n');
    const labelled = lines.map(line => /^Closing Date(?:\s+and\s+Time)?\s*:\s*(.+)$/i.exec(line)?.[1]).find(Boolean);
    const intent = /^Notice of Intent\b/i.test(title);
    // A notice of intent states its challenge deadline in prose ("no later than 4:00 p.m. Pacific Time on October 30, 2026").
    const challenge = !labelled && intent ? /no later than\s+([^;\n]{5,100}?\b(?:19|20)\d{2})\b/i.exec(text.replace(/\n/g, ' '))?.[1] : undefined;
    const closing = labelled ?? challenge;
    const bcBid = anchorsIn(body, false).map(([anchor]) => BC_BID_LINK.exec(attr(anchor, 'href').trim())?.[1]).find(Boolean);
    const documents = linkedDocuments(anchorsIn(body, false), pageUrl);
    const status = classes.includes('tag-open') ? 'Open' : classes.includes('tag-closed') ? 'Closed' : undefined;
    const categories = classes.filter(name => name.startsWith('category-')).map(name => name.slice('category-'.length).replace(/-/g, ' '));
    const fields = [
      ...(categories.length ? [{ label: 'Site category', value: categories.join(', ') }] : []),
      ...(challenge ? [{ label: 'Challenge deadline (source value)', value: challenge }] : []),
    ];
    return {
      title, href: titled ? attr(titled[1], 'href') || undefined : undefined, type: intent ? 'Notice of Intent to Award' : undefined, status, closing,
      posted: dateText || undefined, cells: { Title: title, Posted: dateText, ...(labelled ? { 'Closing Date and Time': labelled } : {}) },
      html: { ...(closing ? { closing } : {}), ...(dateText ? { posted: dateText } : {}) },
      inline: { ...(text ? { description: text.slice(0, 20_000) } : {}), contacts: contactsFrom(text, 'description'), documents, fields },
      addenda: addendaIn(documents), ...(bcBid ? { bcBid: { processId: bcBid, url: bcBidUrl(bcBid) } } : {}),
    } satisfies ListedRow;
  }).filter(row => row.title);
  if (rows.length || openAt >= 0 || EMPTY.test(htmlToText(html))) return { rows, empty: rows.length === 0 };
  throw new ConnectorError('source_layout', 'The tenders page no longer has its Open list. The site layout changed; saved records are kept.');
}

/** The listing parser for the portal's layout. */
export const parseListing = (portal: SitePortal, html: string, pageUrl = portal.url): Listing =>
  portal.layout === 'cards' ? parseCards(html) : portal.layout === 'list' ? parseList(html)
    : portal.layout === 'info-cards' ? parseInfoCards(html, pageUrl) : portal.layout === 'deadline-table' ? parseDeadlineTable(html, pageUrl)
      : portal.layout === 'posts' ? parsePosts(html, pageUrl) : parseTable(html);

/** `rel="next"` page on the same host, if any. */
export function nextPage(html: string, current: string): string | undefined {
  const tag = /<a\b[^>]*\brel="next"[^>]*>/i.exec(html)?.[0];
  const url = tag && resolveUrl(attr(tag, 'href'), current);
  return url && new URL(url).host === new URL(current).host ? url : undefined;
}

// ---------------------------------------------------------------------------------------------
// Notice pages
// ---------------------------------------------------------------------------------------------

export interface NoticePage {
  description?: string; closing?: string; closingHtml?: string; number?: string; status?: string;
  /** The page's own posted/published date, as HTML (read with `readMoment`), when it prints one. */
  postedHtml?: string;
  contacts: NoticeContact[]; documents: Array<{ name: string; url: string; access?: 'login' }>; fields: Array<{ label: string; value: string }>;
}
const LABELS = [
  // eSolutions labels carry a class; plain bold text ending in a colon is part of a description.
  /<strong\b[^>]*class="[^"]*title[^"]*"[^>]*>\s*([^<]{2,60}?)\s*:\s*<\/strong>/gi,
  /<h4\b[^>]*>\s*([^<]{2,60}?)\s*<\/h4>/gi,
  /<div\b[^>]*class="field__label"[^>]*>\s*([^<]{2,60}?)\s*<\/div>/gi,
  /<span\b[^>]*class="views-label\b[^"]*"[^>]*>\s*([^<]{2,60}?)\s*<\/span>/gi,
  /<div\b[^>]*class="view-header"[^>]*>\s*([^<]{2,60}?)\s*<\/div>/gi,
];
const KEYS: Record<string, keyof NoticePage | 'skip' | 'posted'> = {
  description: 'description', contactinformation: 'contacts', contact: 'contacts', contacts: 'contacts', documents: 'documents', addendum: 'documents', addenda: 'documents',
  closingdate: 'closing', closingtime: 'closing', applicationdeadline: 'closing', status: 'status', pdf: 'documents', attachments: 'documents', competitionnumber: 'number',
  tendertitle: 'skip', tenderrfptitle: 'skip', posteddate: 'posted', postdate: 'posted', dateposted: 'posted', publisheddate: 'posted', share: 'skip',
};
const FILE_EXTENSION = /\.(pdf|docx?|xlsx?|zip|dwg|pptx?)(?:[?#]|$)/i;
const FILE_PATH = /\/filepro\/document|\/sites\/default\/files\/|\/assets\//i;
/**
 * Bid platforms whose documents need a supplier account (Bonfire, bids&tenders, MERX, Biddingo, Jaggaer, Ariba) or
 * Zoer's browser (BC Bid): a link there is saved as login-only and never downloaded with a plain request.
 */
const LOGIN_HOSTS = /(?:^|\.)(?:bonfirehub\.ca|bonfirehub\.com|bidsandtenders\.ca|merx\.com|biddingo\.com|sciquest\.com|ariba\.com|bcbid\.gov\.bc\.ca)$/i;
/**
 * A notice page link as an attachment. Outside a documents section only file-like links count (as before). In a
 * documents section any link on the site itself counts (Comox links `/media/<id>`), a link to a bid platform is a
 * login-only document (Penticton's Bonfire links), and other off-site pages (share buttons, auction listings) are not
 * documents.
 */
export function documentLink(url: string, name: string, pageUrl: string, inDocumentsSection: boolean): { name: string; url: string; access?: 'login' } | undefined {
  const { hostname: host, pathname } = new URL(url);
  if (/^\/cdn-cgi\/l\/email-protection\/?$/i.test(pathname)) return undefined;
  const file = FILE_EXTENSION.test(url) || FILE_PATH.test(url);
  if (!file && !inDocumentsSection) return undefined;
  if (LOGIN_HOSTS.test(host)) return { name, url, access: 'login' };
  return file || host === new URL(pageUrl).hostname ? { name, url } : undefined;
}

/**
 * Labelled sections of a notice page (eSolutions `<strong>Label:</strong>`, Drupal field and view labels, Surrey's
 * `<h4>`). Only the notice itself is read: menus, sidebars and everything after the content end are dropped.
 */
export function parseNoticePage(html: string, pageUrl: string): NoticePage | undefined {
  const start = html.search(/<h1\b/i);
  if (start < 0) return undefined;
  let region = html.slice(start);
  const end = region.search(/<!--\s*ZOOMSTOP\s*-->|<\/main>|<footer\b|id="share-links"/i);
  if (end > 0) region = region.slice(0, end);
  region = region.replace(/<(nav|aside|script|style|svg)\b[\s\S]*?<\/\1\s*>/gi, '')
    // Drupal body fields, Surrey's text block and GovStack text components (Dawson Creek) are the description even
    // without a label.
    .replace(/<(?:div|section)\b[^>]*class="[^"]*(?:field--name-body|section__content wysiwyg|usn_cmp_text)[^"]*"[^>]*>/gi, '\u0001Description\u0002$&');
  for (const pattern of LABELS) region = region.replace(pattern, (_, label: string) => `\u0001${decodeEntities(label)}\u0002`);
  const pieces = region.split(/\u0001([^\u0002]*)\u0002/);
  const page: NoticePage = { contacts: [], documents: [], fields: [] };
  const descriptions: string[] = [], links: string[] = [], docs: string[] = [];
  for (let i = 1; i < pieces.length; i += 2) {
    const label = pieces[i].trim().replace(/:\s*$/, ''), body = pieces[i + 1] ?? '', key = KEYS[label.toLowerCase().replace(/[^a-z]/g, '')];
    const text = htmlToText(body);
    if (key === 'description') { if (text) descriptions.push(text); links.push(body); }
    else if (key === 'contacts') { page.contacts.push(...contactsFrom(text, 'detail-field')); links.push(body); }
    else if (key === 'documents') docs.push(body);
    else if (key === 'closing' && !page.closing && /\d{4}/.test(text)) {
      // Only the first value: Surrey adds "Revised <date>" below the closing date.
      page.closingHtml = body.split(/<\/(?:div|p)\s*>|<br\s*\/?>/i).find(part => htmlToText(part)) ?? body;
      page.closing = text.split('\n')[0];
    }
    else if (key === 'status') page.status = text.split('\n')[0];
    else if (key === 'number') page.number = text.split('\n')[0] !== '--' ? text.split('\n')[0] : undefined;
    else if (key === 'posted') { if (!page.postedHtml && /\d{4}/.test(text)) page.postedHtml = body.split(/<\/(?:div|p)\s*>|<br\s*\/?>/i).find(part => htmlToText(part)) ?? body; }
    else if (key !== 'skip' && key !== 'closing' && text && text !== '--' && text.length <= 300 && page.fields.length < 10) page.fields.push({ label, value: text.split('\n')[0] });
  }
  // GovStack news posts (Dawson Creek) print the posting date in the meta line under the title.
  page.postedHtml ??= /<span\b[^>]*class="gs-news-details-date"[^>]*>([^<]{6,40})<\/span>/i.exec(region)?.[1];
  if (descriptions.length) page.description = descriptions.join('\n\n').slice(0, 20_000);
  if (!page.contacts.length && page.description) page.contacts.push(...contactsFrom(page.description, 'description'));
  // Any link in a documents section is a document (Comox links `/media/<id>`); elsewhere only file-like links count.
  page.documents.push(...linkedDocuments([...docs.flatMap(html => anchorsIn(html, true)), ...links.flatMap(html => anchorsIn(html, false))], pageUrl));
  return page.closing || page.description || page.status || page.documents.length || page.contacts.length || page.postedHtml ? page : undefined;
}

const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;
const PHONE = /(?:\+?1[\s.-]?)?\(?\b\d{3}\)?[\s.-]?\d{3}[\s.-]\d{4}\b/;
const NOT_A_NAME = /\b(city|district|regional|town|village|department|services?|manager|coordinator|officer|director|supervisor|technologist|engineer|purchasing|procurement|program|operations|finance|division|the|of|and|tel|email|phone|fax)\b/i;
const nameLike = (line: string) => /^[A-Z][A-Za-z'’.-]+(?:\s+[A-Z][A-Za-z'’.-]+){1,3}$/.test(line) && line.length <= 40 && !NOT_A_NAME.test(line);
/**
 * Contacts as published: each email (or, without one, a phone) with the person's name when a name-shaped line
 * (`Zack Randell, Engineering Technologist`) precedes it. Addresses hidden by a site's email protection are not decoded.
 */
export function contactsFrom(text: string, source: NoticeContact['source']): NoticeContact[] {
  const lines = text.split('\n').map(line => line.trim()).filter(Boolean);
  const contacts: NoticeContact[] = [];
  let block: string[] = [];
  const flush = () => {
    const email = block.map(line => EMAIL.exec(line)?.[0]).find(Boolean);
    const phone = block.map(line => PHONE.exec(line.replace(EMAIL, ''))?.[0]).find(Boolean);
    let name: string | undefined, role: string | undefined;
    for (let i = 0; i < block.length && !name; i++) {
      const [head, ...rest] = block[i].replace(/,\s*$/, '').split(/,\s*/);
      if (nameLike(head)) {
        name = head;
        const next = block[i + 1];
        const after = rest.join(', ');
        role = (after && !/\d|@/.test(after) ? after : undefined) || (next && !EMAIL.test(next) && !PHONE.test(next) && !/\d/.test(next) && /\b(manager|coordinator|officer|director|supervisor|technologist|engineer|analyst|specialist|buyer|clerk|lead|superintendent|planner|advisor)\b/i.test(next) ? next : undefined);
      }
    }
    if (email || (phone && name)) contacts.push({ ...(name ? { name } : {}), ...(email ? { email: email.toLowerCase() } : {}), ...(phone ? { phone } : {}), ...(role ? { role } : {}), source });
    block = [];
  };
  for (const line of lines) {
    block.push(line);
    if (EMAIL.test(line)) flush();
  }
  if (block.length && source === 'detail-field') flush();
  return contacts.slice(0, 5);
}

// ---------------------------------------------------------------------------------------------
// Records
// ---------------------------------------------------------------------------------------------

/** Notice number at the start of a title: `26-036 GNPCC …`, `RFP-08-26 Cortes …`, `RFQ 07-25 Supply …`, `ITT No. ENG 26-04 - …`. */
export function leadingNumber(title: string): string | undefined {
  return /^((?:[A-Z]{2,6}\.?[\s-]?)?(?:No\.?\s+|NO\.?\s+)?(?:[A-Z]{1,4}\s+)?\d[\dA-Z]*(?:-[\dA-Z]+)+)(?=\s|$)/.exec(title.trim())?.[1];
}
const slug = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 120);
/** The portal's own id for a notice: its page path (`node-28806`, `electric-utility-scada-digital-mimic`) or its number. */
export function noticeId(portal: SitePortal, row: SiteRow): string | undefined {
  if (portal.keyBy === 'link') {
    const url = row.href && resolveUrl(row.href, portal.url);
    if (!url) return undefined;
    const segments = new URL(url).pathname.replace(/\.html?$/i, '').split('/').filter(Boolean), last = segments.at(-1) ?? '';
    return slug(segments.at(-2) === 'node' ? `node-${last}` : last) || undefined;
  }
  // Rows without a number (SRD's asset disposals) fall back to their title, which they keep while listed.
  return slug(row.number ?? leadingNumber(row.title) ?? row.title) || undefined;
}
const CLOSED = /closed|award|cancel|evaluat|review|sold|no award|shortlist|challenge/i;

/**
 * One catalog record (CONNECTORS.md §3). `fetched` is the notice page when one was read; layouts that show the whole
 * notice on the listing (RDCK, RDBN, TNRD) carry it on the row as `inline` instead.
 */
export function siteRecord(row: SiteRow & { html: Partial<Record<Role, string>> }, portal: SitePortal, retrievedAt: string, fetched?: NoticePage) {
  const page = fetched ?? row.inline;
  const id = noticeId(portal, row)!, key = `${SOURCE_ID}:${portal.id}:${id}`;
  const detailUrl = (row.href && resolveUrl(row.href, portal.url)) || portal.url;
  const closingHtml = row.html.closing ?? (row.closing === undefined ? page?.closingHtml : undefined);
  const closing = closingHtml !== undefined ? readMoment(closingHtml, portal.timeZone, portal.slashDates, portal.ownZoneLabels) : undefined;
  const postedHtml = row.html.posted ?? page?.postedHtml;
  const posted = postedHtml !== undefined ? readMoment(postedHtml, portal.timeZone, portal.slashDates, portal.ownZoneLabels) : undefined;
  const number = row.number ?? page?.number ?? leadingNumber(row.title);
  const sourceStatus = row.status ?? portal.listStatus;
  // Without a published status, a verified closing instant is the only basis for open/closed.
  const derived = !sourceStatus && closing?.precision === 'instant' ? (Date.parse(closing.at!) < Date.parse(retrievedAt) ? 'Closed' : 'Open') : undefined;
  const status = sourceStatus ?? derived ?? 'Unknown';
  const descriptionText = page?.description ?? row.summary ?? '';
  const region = portal.place.municipality ?? portal.place.regionalDistrict ?? null;
  const attachments: AttachmentLink[] = cleanAttachments(page?.documents ?? []);
  const fields: [string, string | undefined][] = [
    ['Source', `${portal.label} website`], ['Notice number', number], ['Status', sourceStatus], ['Type', row.type],
    ['Closing date (source value)', closing?.text], ['Posted (source value)', posted?.text], ['Updated (source value)', row.updated && row.updated !== 'N/A' ? row.updated : undefined],
    ['Awarded', row.awarded], ['Also on BC Bid', row.bcBid?.url],
  ];
  const sourceFields = [
    ...fields.filter(([, value]) => value).map(([label, value]) => ({ label, value: value! })),
    ...(page?.fields ?? []),
    ...(page?.documents ?? []).map(doc => ({ label: `Document: ${doc.name}`, value: doc.url })),
  ];
  return {
    sourceId: SOURCE_ID, sourceKey: key, processId: key, opportunityId: key, portalId: portal.id,
    externalId: number ?? id, description: row.title, descriptionText, sourceDescriptionText: descriptionText,
    issuedBy: portal.label, status, ...(derived ? { statusDerivedFrom: 'closingAt' } : {}), type: row.type ?? '',
    closingDate: closing?.text ?? '', ...(closing?.at ? { closingAt: closing.at } : {}), ...(posted?.at ? { publishedAt: posted.at } : {}),
    detailUrl, sourceUrl: portal.url, region, place: { ...portal.place },
    ...(page?.contacts.length ? { contacts: page.contacts } : {}),
    sourceFields, ...(page ? { documentsCount: attachments.length } : {}), ...(fetched ? { noticePageRetrievedAt: retrievedAt } : {}),
    ...(row.addenda !== undefined ? { addendaCount: row.addenda } : {}),
    // The BC Bid copy of this notice, as the site links it: `catalog.normalize` marks this record `duplicateOf` it.
    ...(row.bcBid ? { bcBidProcessId: row.bcBid.processId, bcBidUrl: row.bcBid.url } : {}),
    sourceRetrievedAt: retrievedAt, rawSourceData: { cells: row.cells, href: row.href ?? null, ...(row.summary ? { summary: row.summary } : {}) },
    searchText: [number, row.title, descriptionText.slice(0, 4000), portal.label, status, row.type, region].filter(Boolean).join(' '),
    attachments, ...(attachments.length ? { attachmentsAccess: attachmentsAccess(attachments) } : {}),
    addenda: [], detailFields: [], commodities: [],
  };
}

/** Whether a listed notice is already over, judged from what the listing itself says. */
export function listedAsClosed(row: SiteRow & { html: Partial<Record<Role, string>> }, portal: SitePortal, now: string): boolean {
  if (row.status && CLOSED.test(row.status)) return true;
  if (row.html.closing === undefined) return false;
  const closing = readMoment(row.html.closing, portal.timeZone, portal.slashDates, portal.ownZoneLabels);
  if (closing.precision === 'instant') return Date.parse(closing.at!) < Date.parse(now);
  return closing.precision === 'date' && closing.at! < zonedIso(Date.parse(now), portal.timeZone).slice(0, 10);
}

/** Comox's Drupal media pages render a file link inside a file-media article. */
function comoxMediaFile(html: string, mediaUrl: URL): string | undefined {
  const files = new Set<string>();
  for (const [, tag, body] of html.matchAll(/<article\b([^>]*)>([\s\S]*?)<\/article>/gi)) {
    if (!attr(tag, 'class').split(/\s+/).includes('media--type-file')) continue;
    for (const [, anchor] of body.matchAll(/<a\b([^>]*)>/gi)) {
      const href = resolveUrl(attr(anchor, 'href'), mediaUrl.href);
      if (!href) continue;
      const target = new URL(href);
      if (target.origin === mediaUrl.origin && target.pathname.startsWith('/sites/default/files/') && FILE_EXTENSION.test(target.pathname)) files.add(href);
    }
  }
  return files.size === 1 ? [...files][0] : undefined;
}

async function resolveComoxDocuments(fetch: NetFetch, pages: Map<string, NoticePage>, portal: SitePortal, warnings: string[]) {
  const origin = new URL(portal.url).origin;
  const resolved = new Map<string, string | undefined>();
  const unresolved = new Set<string>();
  for (const page of pages.values()) {
    for (const doc of page.documents) {
      const mediaUrl = new URL(doc.url);
      if (doc.access === 'login' || mediaUrl.origin !== origin || !/^\/media\/\d+$/.test(mediaUrl.pathname)) continue;
      if (!resolved.has(mediaUrl.href) && resolved.size < MAX_COMOX_MEDIA_PAGES) {
        const response = await fetch({ url: mediaUrl.href, accept: 'text/html' }).catch(error => {
          rethrowRunLimits(error);
          return undefined;
        });
        if (response?.status === 429 || (response?.status === 503 && response.retryAfterMs !== undefined)) {
          throw httpFailure(`${portal.label} media page`, response.status, response.retryAfterMs);
        }
        resolved.set(mediaUrl.href, response?.status === 200 ? comoxMediaFile(response.text, mediaUrl) : undefined);
      }
      const direct = resolved.get(mediaUrl.href);
      if (direct) doc.url = direct;
      else unresolved.add(mediaUrl.href);
    }
  }
  if (unresolved.size) warnings.push(`Could not resolve ${unresolved.size} Comox media page link(s) to a unique file. The original page links are retained.`);
}

export async function collectSitePortal(fetch: NetFetch, base: ConnectorPortal, context: { now: () => string }): Promise<PortalResult> {
  const portal = SITE_PORTALS.find(candidate => candidate.id === base.id);
  if (!portal) throw new ConnectorError('source_config', `Unknown municipal site portal ${base.id}.`);
  const retrievedAt = context.now(), warnings: string[] = [];
  const rows = new Map<string, SiteRow & { html: Partial<Record<Role, string>> }>();
  let unkeyed = 0;
  for (const first of portal.listUrls) {
    let url: string | undefined = first;
    for (let n = 0; url && n < MAX_PAGES; n++) {
      const response = await fetch({ url, accept: 'text/html' });
      if (response.status !== 200) throw httpFailure(`${portal.label} bids page`, response.status, response.retryAfterMs);
      const parsed = parseListing(portal, response.text, url);
      for (const row of parsed.rows) {
        const id = noticeId(portal, row);
        if (id) rows.set(id, row); else unkeyed++;
      }
      const next = nextPage(response.text, url);
      if (next && n === MAX_PAGES - 1) warnings.push(`${portal.label} has more than ${MAX_PAGES} listing pages; later pages were not read.`);
      url = next;
    }
  }
  if (unkeyed) warnings.push(`${unkeyed} listed notice(s) had no link or notice number to identify them and were skipped.`);
  const pages = new Map<string, NoticePage>(), failures: string[] = [];
  if (portal.details) {
    const open = [...rows].filter(([, row]) => row.href && !listedAsClosed(row, portal, retrievedAt));
    for (const [id, row] of open.slice(0, MAX_DETAILS)) {
      const url = resolveUrl(row.href!, portal.url);
      if (!url || new URL(url).host !== portal.host) continue;
      try {
        const response = await fetch({ url, accept: 'text/html' });
        const page = response.status === 200 ? parseNoticePage(response.text, url) : undefined;
        if (page) pages.set(id, page); else failures.push(response.status === 200 ? 'unrecognized page' : `HTTP ${response.status}`);
      } catch (error) { rethrowRunLimits(error); failures.push((error as Error)?.message?.slice(0, 120) || 'request failed'); }
    }
    if (open.length > MAX_DETAILS) warnings.push(`Only the first ${MAX_DETAILS} of ${open.length} notice pages were read this run; the rest carry listing fields only.`);
  }
  if (failures.length) warnings.push(`Notice pages could not be read for ${failures.length} notice(s) (${[...new Set(failures)].slice(0, 3).join('; ')}); those records carry listing fields only.`);
  if (portal.id === 'comox') await resolveComoxDocuments(fetch, pages, portal, warnings);
  // These listings print no total; the count is unknown rather than the number of rows read.
  return { portalId: portal.id, records: [...rows].map(([id, row]) => siteRecord(row, portal, retrievedAt, pages.get(id))), warnings };
}

export const municipalSites: SourceConnector = {
  id: SOURCE_ID,
  label: 'BC local government websites',
  jurisdiction: 'British Columbia',
  coverage: `Bids listed on the own websites of ${SITE_PORTALS.length} BC local governments (${SITE_PORTALS.map(p => p.label).join(', ')}), with each open notice's page (description, contacts, document links saved with each notice; links to bid platforms such as Bonfire are marked as needing a sign-in); RDCK, RDBN and TNRD show the whole notice on their listing, so no notice page is read. Each site lists what it chooses: some show recently closed notices, some only open ones. Files are not downloaded by this connector. A notice missing from a later listing is kept; absence is not proof of closure.`,
  portals: SITE_PORTALS,
  requestsPerPortal: 2 * MAX_PAGES + MAX_DETAILS + MAX_COMOX_MEDIA_PAGES,
  needsSession: false,
  collectPortal: collectSitePortal,
};
