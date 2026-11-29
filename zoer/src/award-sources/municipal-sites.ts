import { SITE_PORTALS, type SitePortal } from '../../dashboard/procurement/site-portals';
import { ConnectorError } from '../connectors/errors';
import { htmlToText } from '../connectors/html';
import {
  noticeId, parseDeadlineTable, parsePosts, parseWallClock, readMoment, resolveUrl, SOURCE_ID, type ListedRow,
} from '../connectors/municipal-sites';

/**
 * Award results that BC regional districts publish on their own bids page (checked 2026-11-28, one request per site):
 *
 * - **RDCK** (`lien-table`): a "Builders Lien Act Notifications" table of completed contracts: Project Name, Awarded to,
 *   Contract Amount (excl. GST), Board Resolution, Substantial Completion Date and a link to the notice, named by project
 *   number (`PRJ25005`). No award date is published. The substantial completion date is saved as `contractEnd`
 *   (`contractEndBasis: 'substantial-completion'`): the date the work was certified substantially complete.
 * - **RDBN** (`deadline-table`): the Awarded column of its yearly tables: the awardee on the first line and usually
 *   `$357,960 excluding tax` below it. "Not Awarded", "Sold …" (asset sales) and "Not Applicable" are not awards. A
 *   unit price (`$192.90/MT`) is kept as text, not as the contract value. No award date is published.
 * - **TNRD** (`intent-notices`): notices of intent to award in its Open list, the intended supplier named in the title
 *   ("Notice of Intent to Award Contract – Setetkwe Environmental Inc."). They are intentions open to challenge, saved
 *   with `awardIntent: true` and `sourceStatus: 'Notice of intent to award'`; the amounts are prose and are not parsed.
 *
 * Each award's `opportunityId` is the sourceKey `procurement.collect` gives the same notice (`municipal-sites:<site>:<id>`),
 * so a saved notice and its award are linked. Currencies are not stated; values are kept as published (`$`).
 */
export { SOURCE_ID };
export const AWARD_SITE_PORTALS: readonly SitePortal[] = SITE_PORTALS.filter(portal => portal.awards);

const slug = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 120);
const cellsOf = (row: string) => [...row.matchAll(/<(t[dh])\b[^>]*>([\s\S]*?)<\/\1>/gi)].map(m => m[2]);
const oneLine = (html: string) => htmlToText(html).replace(/\s*\n\s*/g, ' ').trim();
const fieldsOf = (pairs: Array<[string, string | null | undefined]>) => pairs.filter(([, value]) => value).map(([label, value]) => ({ label, value: String(value) }));

function base(portal: SitePortal) {
  return {
    sourceId: SOURCE_ID, issuingOrganization: portal.label, issuingLocation: portal.place.municipality ?? portal.place.regionalDistrict ?? null,
    contractNumber: null, contactEmail: null, currency: null, supplierAddress: null, awardDate: null, justification: null,
    // No retrieval time on the record: an award the next run reads unchanged is not rewritten (the unit state has it).
    sourceUrl: portal.url, portalId: portal.id,
  };
}

export interface SiteAwards { records: any[]; warnings: string[] }

// ---------------------------------------------------------------- RDCK: Builders Lien Act table

export function lienTableAwards(portal: SitePortal, html: string): SiteAwards {
  const records: any[] = [], warnings: string[] = [];
  let tables = 0;
  for (const [table] of html.matchAll(/<table\b[\s\S]*?<\/table>/gi)) {
    const trs = [...table.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].map(m => m[1]);
    const headerAt = trs.findIndex(tr => /<th\b/i.test(tr));
    if (headerAt < 0) continue;
    const headers = cellsOf(trs[headerAt]).map(oneLine);
    const column = (test: RegExp) => headers.findIndex(header => test.test(header));
    const at = { project: column(/project/i), awardee: column(/awarded to/i), amount: column(/amount|value/i), resolution: column(/resolution/i), completion: column(/completion/i), notice: column(/lien|notif/i) };
    if (at.project < 0 || at.awardee < 0) continue;
    tables++;
    for (const tr of trs.slice(headerAt + 1)) {
      const cells = cellsOf(tr);
      if (cells.length !== headers.length) continue;
      const text = (index: number) => index >= 0 ? oneLine(cells[index]) : '';
      const project = text(at.project), awardee = text(at.awardee);
      if (!project) continue;
      const link = at.notice >= 0 ? /<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i.exec(cells[at.notice]) : null;
      const noticeUrl = link ? resolveUrl(link[1], portal.url) : undefined, noticeName = link ? oneLine(link[2]) : text(at.notice);
      const number = /^PRJ\d{3,}$/i.test(noticeName) ? noticeName.toUpperCase() : undefined;
      const amount = text(at.amount), resolution = text(at.resolution), completionText = text(at.completion);
      const completion = parseWallClock(completionText)?.date ?? null;
      const id = slug(number ?? project);
      records.push({
        ...base(portal),
        sourceAwardId: `${portal.id}:${id}`,
        opportunityId: number ? `${SOURCE_ID}:${portal.id}:${slug(number)}` : null,
        opportunityDescription: project, opportunityType: null,
        successfulSupplier: awardee || null,
        contractValueText: /^\$?\s*[\d,]+(?:\.\d+)?$/.test(amount) ? amount : null,
        ...(/excl\.?\s*GST|excluding\s+GST/i.test(headers[at.amount] ?? '') ? { valueBasis: 'excluding GST' } : {}),
        contractEnd: completion, ...(completion ? { contractEndBasis: 'substantial-completion' } : {}),
        substantialCompletionDate: completion,
        boardResolution: resolution && !/^n\/?a$/i.test(resolution) ? resolution : null,
        noticeNumber: number ?? null, sourceStatus: 'Substantially complete', awardeePublished: !!awardee,
        sourceFields: fieldsOf([
          ['Source', `${portal.label} website · Builders Lien Act notifications`], ['Project', project], ['Awarded to', awardee],
          [`${headers[at.amount] || 'Contract amount'} (source value)`, amount], ['Board resolution', resolution],
          ['Substantial completion date (source value)', completionText], [`Builders Lien Act notice${noticeName ? ` ${noticeName}` : ''}`, noticeUrl],
        ]),
        rawSourceData: { cells: Object.fromEntries(headers.map((header, i) => [header || `Column ${i + 1}`, oneLine(cells[i])])), noticeUrl: noticeUrl ?? null },
      });
    }
  }
  if (!tables) throw new ConnectorError('source_layout', `${portal.label}: the Builders Lien Act table is no longer on the bids page. The site layout changed; saved awards are kept.`);
  return { records, warnings };
}

// ---------------------------------------------------------------- RDBN: Awarded column

const VALUE_LINE = /^(\$\s?[\d,]+(?:\.\d{1,2})?)\s*(\(?\s*excluding\s+tax(?:es)?\s*\)?)?$/i;

export function deadlineTableAwards(portal: SitePortal, html: string): SiteAwards {
  const { rows } = parseDeadlineTable(html, portal.url);
  const records = new Map<string, any>();
  for (const row of rows) {
    if (row.status !== 'Awarded' || !row.awardedLines?.length) continue;
    const id = noticeId(portal, row);
    if (!id) continue;
    const [awardee, ...rest] = row.awardedLines;
    const valueLine = rest.map(line => VALUE_LINE.exec(line)).find(Boolean);
    const other = rest.filter(line => !VALUE_LINE.test(line));
    const closing = row.html.closing !== undefined ? readMoment(row.html.closing, portal.timeZone) : undefined;
    records.set(id, {
      ...base(portal),
      sourceAwardId: `${portal.id}:${id}`, opportunityId: `${SOURCE_ID}:${portal.id}:${id}`,
      opportunityDescription: row.title, opportunityType: row.type ?? null,
      successfulSupplier: awardee,
      contractValueText: valueLine ? valueLine[1].replace(/\s+/g, '') : null,
      ...(valueLine?.[2] ? { valueBasis: 'excluding tax' } : {}),
      noticeNumber: row.number ?? null, ...(closing?.at ? { closingAt: closing.at } : {}),
      sourceStatus: 'Awarded', awardeePublished: true,
      sourceFields: fieldsOf([
        ['Source', `${portal.label} website`], ['Notice number', row.number], ['Type', row.type], ['Awarded (source value)', row.awardedLines.join('; ')],
        ['Price (source value)', other.length ? other.join('; ') : undefined], ['Closing date (source value)', closing?.text],
      ]),
      rawSourceData: { cells: row.cells },
    });
  }
  return { records: [...records.values()], warnings: [] };
}

// ---------------------------------------------------------------- TNRD: notices of intent to award

const INTENT_TITLE = /^Notice of Intent to (?:Directly\s+)?Award(?:\s+(?:a\s+)?Contract)?\s*[–—:-]\s*(.+)$/i;
/** The paragraph after a "Rationale for Direct Award:" heading, up to the next heading. */
function rationale(text: string): string | null {
  const lines = text.split('\n');
  const at = lines.findIndex(line => /^Rationale\b[^:]{0,60}:\s*$/i.test(line));
  if (at < 0) return null;
  const body: string[] = [];
  for (const line of lines.slice(at + 1)) { if (/:\s*$/.test(line) && line.length <= 80) break; body.push(line); }
  return body.join('\n').trim().slice(0, 4000) || null;
}

export function intentNoticeAwards(portal: SitePortal, html: string): SiteAwards {
  const { rows } = parsePosts(html, portal.url);
  const records: any[] = [], warnings: string[] = [];
  for (const row of rows as ListedRow[]) {
    if (row.type !== 'Notice of Intent to Award') continue;
    const text = row.inline?.description ?? '';
    const supplier = INTENT_TITLE.exec(row.title)?.[1]?.trim()
      ?? /intends to (?:directly )?award\s+(.{2,120}?)\s+\(the [“"]Supplier[”"]\)/i.exec(text.replace(/\n/g, ' '))?.[1]?.trim();
    if (!supplier) { warnings.push(`A notice of intent does not name its supplier in a form this collector reads ("${row.title.slice(0, 80)}"); it was not saved as an award.`); continue; }
    const id = noticeId(portal, row);
    if (!id) continue;
    const closing = row.html.closing !== undefined ? readMoment(row.html.closing, portal.timeZone) : undefined;
    const posted = row.html.posted !== undefined ? readMoment(row.html.posted, portal.timeZone) : undefined;
    records.push({
      ...base(portal),
      sourceAwardId: `${portal.id}:${id}`, opportunityId: `${SOURCE_ID}:${portal.id}:${id}`,
      opportunityDescription: row.title, opportunityType: 'Notice of Intent to Award',
      successfulSupplier: supplier, contractValueText: null,
      justification: rationale(text),
      sourceUrl: (row.href && resolveUrl(row.href, portal.url)) || portal.url,
      awardIntent: true, sourceStatus: 'Notice of intent to award', awardeePublished: true,
      ...(posted?.at ? { publishedAt: posted.at } : {}), ...(closing?.at ? { challengeDeadlineAt: closing.at } : {}),
      ...(row.bcBid ? { bcBidProcessId: row.bcBid.processId, bcBidUrl: row.bcBid.url } : {}),
      sourceFields: fieldsOf([
        ['Source', `${portal.label} website · notice of intent to award`], ['Posted (source value)', posted?.text],
        ['Challenge deadline (source value)', closing?.text], ['Also on BC Bid', row.bcBid?.url],
      ]),
      rawSourceData: { cells: row.cells, href: row.href ?? null, notice: text.slice(0, 20_000) },
    });
  }
  return { records, warnings };
}

/** The awards a site's bids page publishes (one page, already fetched). */
export function siteAwards(portal: SitePortal, html: string): SiteAwards {
  if (portal.awards === 'lien-table') return lienTableAwards(portal, html);
  if (portal.awards === 'deadline-table') return deadlineTableAwards(portal, html);
  if (portal.awards === 'intent-notices') return intentNoticeAwards(portal, html);
  throw new ConnectorError('source_config', `${portal.label} publishes no awards this collector reads.`);
}
