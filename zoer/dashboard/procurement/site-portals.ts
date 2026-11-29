import type { ConnectorPortal } from '../../src/connectors/types';
import { regionalDistrictName } from './place-data';

/**
 * BC buyers whose own website lists their bids as server-rendered HTML (connector `municipal-sites`).
 * Each was checked on 2026-10-03 (RDCK, RDBN and TNRD on 2026-11-28): the listing answered 200 without a challenge and
 * robots.txt allows the path. Ids are part of saved sourceKeys: add portals, never rename them.
 */
export interface SitePortal extends ConnectorPortal {
  /**
   * `table`: one HTML table with a header row (Drupal views, eSolutions, GovStack). `list`: Drupal list-view rows. `cards`:
   * Surrey's tender search cards. `info-cards`: RDCK's WordPress card grid (status badge, "Type: Title – Closes <time>,
   * <date>" heading, documents and contacts on the card). `deadline-table`: RDBN's hand-edited Opportunities / Deadlines /
   * Awarded tables (labelled dates in one cell). `posts`: TNRD's Elementor post list (full posts in its Open section).
   */
  layout: 'table' | 'list' | 'cards' | 'info-cards' | 'deadline-table' | 'posts';
  /** Listing pages fetched in order; each follows `rel="next"` up to the connector's page limit. */
  listUrls: string[];
  /** The buyer's IANA zone, used to check `<time datetime>` values against the time the page shows and for "local time". */
  timeZone: string;
  /** Status every listed row has because the list itself is filtered (e.g. an "open bids" page). */
  listStatus?: string;
  /** `link`: the notice page path is the stable id. `number`: the notice number in the title (rows carry no link). */
  keyBy: 'link' | 'number';
  /** `09/23/26` style dates are month/day/year on this site (checked against a day above 12 or a machine-readable date). */
  slashDates?: 'mdy';
  /** Read each not-yet-closed notice page for description, contacts and documents (and, for cards, the closing date). */
  details: boolean;
  /**
   * A printed zone label (`MST`, `PDT`) also counts when it states the offset of the buyer's own zone on that date. RDCK
   * prints "(MST)" for BC's all-year UTC−07 time; Alberta's MST region moved to UTC−06 in November 2026, so checking the
   * label against Alberta alone would wrongly reject it.
   */
  ownZoneLabels?: boolean;
  /**
   * Where the listing page publishes award results that `awards.collect` (source `municipal-sites`) saves as awards:
   * `lien-table` RDCK's Builders Lien Act table (awardee, amount, substantial completion), `deadline-table` RDBN's Awarded
   * column (awardee and amount), `intent-notices` TNRD's notices of intent to award (awardee named in the notice).
   */
  awards?: 'lien-table' | 'deadline-table' | 'intent-notices';
}

const PACIFIC = 'America/Vancouver';
const place = (municipality: string | null, regionalDistrict: string | null) => ({ municipality, regionalDistrict: regionalDistrict && regionalDistrictName(regionalDistrict), method: 'portal' as const });

export const SITE_PORTALS: readonly SitePortal[] = [
  // RDN moved to www.rdn.ca (rdn.bc.ca answers 301 since 2026-10-04; Zoer's fetch follows no redirects). The new
  // Drupal site lists notices as `list-item` rows with Status, Post Date and Closing Time; paths are now
  // `/government/current-bid-opportunities/<number-title>` (the old `node-<n>` ids are not on the new site).
  { id: 'rdn', label: 'Regional District of Nanaimo', host: 'www.rdn.ca', url: 'https://www.rdn.ca/government/current-bid-opportunities',
    listUrls: ['https://www.rdn.ca/government/current-bid-opportunities'], place: place(null, 'Nanaimo'),
    layout: 'list', timeZone: PACIFIC, keyBy: 'link', details: true },
  // The default view shows "Open" only; "Open - Amended" is a separate status, so both are listed.
  { id: 'srd', label: 'Strathcona Regional District', host: 'www.srd.ca', url: 'https://www.srd.ca/government/bid-opportunities',
    listUrls: ['https://www.srd.ca/government/bid-opportunities?status=66', 'https://www.srd.ca/government/bid-opportunities?status=67'],
    place: place(null, 'Strathcona'), layout: 'table', timeZone: PACIFIC, keyBy: 'number', details: false },
  { id: 'penticton', label: 'City of Penticton', host: 'www.penticton.ca', url: 'https://www.penticton.ca/business-building/bid-opportunities/open-bid-opportunities',
    listUrls: ['https://www.penticton.ca/business-building/bid-opportunities/open-bid-opportunities'], place: place('Penticton', 'Okanagan-Similkameen'),
    layout: 'table', timeZone: PACIFIC, listStatus: 'Open', keyBy: 'link', slashDates: 'mdy', details: true },
  // Fernie keeps Mountain Time.
  { id: 'fernie', label: 'City of Fernie', host: 'www.fernie.ca', url: 'https://www.fernie.ca/EN/main/business/bid-opportunities.html',
    listUrls: ['https://www.fernie.ca/EN/main/business/bid-opportunities.html'], place: place('Fernie', 'East Kootenay'),
    layout: 'table', timeZone: 'America/Edmonton', keyBy: 'link', slashDates: 'mdy', details: true },
  { id: 'fvrd', label: 'Fraser Valley Regional District', host: 'www.fvrd.ca', url: 'https://www.fvrd.ca/EN/main/government/tenders-rfps.html',
    listUrls: ['https://www.fvrd.ca/EN/main/government/tenders-rfps.html'], place: place(null, 'Fraser Valley'),
    layout: 'table', timeZone: PACIFIC, keyBy: 'link', details: true },
  // Up&Up Drupal template (Courtenay, Esquimalt as tables; Quesnel as a list): `<time datetime>` closing instants.
  { id: 'courtenay', label: 'City of Courtenay', host: 'www.courtenay.ca', url: 'https://www.courtenay.ca/business-and-building/business-resources/doing-business-city/bid-opportunities',
    listUrls: ['https://www.courtenay.ca/business-and-building/business-resources/doing-business-city/bid-opportunities'], place: place('Courtenay', 'Comox Valley'),
    layout: 'table', timeZone: PACIFIC, keyBy: 'link', details: true },
  { id: 'esquimalt', label: 'Township of Esquimalt', host: 'www.esquimalt.ca', url: 'https://www.esquimalt.ca/business-development/bids-tenders',
    listUrls: ['https://www.esquimalt.ca/business-development/bids-tenders'], place: place('Esquimalt', 'Capital'),
    layout: 'table', timeZone: PACIFIC, keyBy: 'link', details: true },
  { id: 'quesnel', label: 'City of Quesnel', host: 'www.quesnel.ca', url: 'https://www.quesnel.ca/business-services/doing-business-city/bid-opportunities',
    // Unfiltered, the list pages through closed notices 8 at a time; "Open" (54) fits on one page.
    listUrls: ['https://www.quesnel.ca/business-services/doing-business-city/bid-opportunities?bid_status=54'], place: place('Quesnel', 'Cariboo'),
    layout: 'list', timeZone: PACIFIC, keyBy: 'link', details: true },
  { id: 'comox', label: 'Town of Comox', host: 'www.comox.ca', url: 'https://www.comox.ca/opportunities',
    listUrls: ['https://www.comox.ca/opportunities'], place: place('Comox', 'Comox Valley'),
    layout: 'list', timeZone: PACIFIC, keyBy: 'link', details: true },
  // Saanich's own list (open and closed, eSolutions) names its Bonfire portal for documents and submissions.
  { id: 'saanich', label: 'District of Saanich', host: 'www.saanich.ca', url: 'https://www.saanich.ca/EN/main/business/selling-to-saanich/bid-opportunities.html',
    listUrls: ['https://www.saanich.ca/EN/main/business/selling-to-saanich/bid-opportunities.html'], place: place('Saanich', 'Capital'),
    layout: 'table', timeZone: PACIFIC, keyBy: 'link', details: true },
  // GovStack table with separate closing date and time columns; Dawson Creek keeps Mountain Standard Time all year.
  // The page moved from /business-development/tenders/ (301 since 2026-10-04) to /bidding-opportunities/, same layout.
  { id: 'dawsoncreek', label: 'City of Dawson Creek', host: 'www.dawsoncreek.ca', url: 'https://www.dawsoncreek.ca/business-development/bidding-opportunities/',
    listUrls: ['https://www.dawsoncreek.ca/business-development/bidding-opportunities/'], place: place('Dawson Creek', 'Peace River'),
    layout: 'table', timeZone: 'America/Dawson_Creek', keyBy: 'link', details: true },
  // Surrey also has a bids&tenders portal (empty on 2026-10-03); its own site lists the open tenders, most issued through BC Bid.
  { id: 'surrey', label: 'City of Surrey', host: 'www.surrey.ca', url: 'https://www.surrey.ca/business-economy/tenders-rfqs-rfps',
    listUrls: ['https://www.surrey.ca/business-economy/tenders-rfqs-rfps?status=191'], place: place('Surrey', 'Metro Vancouver'),
    layout: 'cards', timeZone: PACIFIC, keyBy: 'link', details: true },
  // Regional districts checked on 2026-11-28 (robots.txt allows every path on all three; notes in CONNECTORS.md, Changes).
  // RDCK: open, closed and awarded notices as cards on one WordPress page, everything on the card (no notice pages), and
  // a Builders Lien Act table of completed contracts (awardee, amount excl. GST, substantial completion date). Titles
  // carry a project number (`PRJ26027:`) on most notices; others are keyed by title. Its headings print "(MST)" in winter
  // and "(PDT)" in summer for BC time.
  { id: 'rdck', label: 'Regional District of Central Kootenay', host: 'www.rdck.ca', url: 'https://www.rdck.ca/corporate/bids-tenders/',
    listUrls: ['https://www.rdck.ca/corporate/bids-tenders/'], place: place(null, 'Central Kootenay'),
    layout: 'info-cards', timeZone: PACIFIC, keyBy: 'number', details: false, ownZoneLabels: true, awards: 'lien-table' },
  // RDBN: one hand-edited table per year (current year open, earlier years in accordions on the same page), closing
  // times "4:00 pm (local time)", the awardee and amount in an Awarded column. Most notices are also on BC Bid.
  { id: 'rdbn', label: 'Regional District of Bulkley-Nechako', host: 'www.rdbn.bc.ca', url: 'https://www.rdbn.bc.ca/departments/administration/bid-opportunities',
    listUrls: ['https://www.rdbn.bc.ca/departments/administration/bid-opportunities'], place: place(null, 'Bulkley-Nechako'),
    layout: 'deadline-table', timeZone: PACIFIC, keyBy: 'number', details: false, awards: 'deadline-table' },
  // TNRD: the Open section shows each post in full (closing date and time without a zone, a "View on BC Bid" link) and
  // notices of intent to award; the Closed section (titles only, 18 pages) is not read. Most notices are BC Bid copies:
  // records keep the BC Bid process id, which `catalog.normalize` uses to mark them `duplicateOf` the BC Bid notice.
  { id: 'tnrd', label: 'Thompson-Nicola Regional District', host: 'www.tnrd.ca', url: 'https://www.tnrd.ca/stay-connected/tenders-rfps/',
    listUrls: ['https://www.tnrd.ca/stay-connected/tenders-rfps/'], place: place(null, 'Thompson-Nicola'),
    layout: 'posts', timeZone: PACIFIC, keyBy: 'link', details: false, awards: 'intent-notices' },
];
