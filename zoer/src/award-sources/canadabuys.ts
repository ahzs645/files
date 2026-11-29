import { calendarDay } from '../../../packages/shared/src/contractAwardTerm';
import { canadaBuysText, compareAmendments, csvRows } from '../../dashboard/procurement/import-canadabuys';
import { ConnectorError } from '../connectors/errors';

/**
 * CanadaBuys award notices and contract history (Open Government Licence – Canada), as contract-award records.
 *
 * Files (checked 2026-11-28; refreshed daily 07:00–08:30 UTC−05:00, award notices from the ABE system arrive monthly):
 * - award notices, one file per fiscal year from 2022-2023: `<FY>-awardNotice-avisAttribution.csv`, one row per notice
 *   reference (the latest amendment of each);
 * - contract history, one file per fiscal year from 2009-2010: `<FY>-contractHistory-contratsOctroyes.csv`, one row per
 *   contract amendment (`000` the original), PSPC contracts only.
 * The "Complete" files (107 MB and 65 MB) and several fiscal-year files are larger than the 20 MiB a Zoer network
 * response may hold, and Zoer sends no Range header, so a file over the limit is reported `too_large` and not read.
 *
 * One record per CanadaBuys reference: a contract-history reference (`CW…`) is usually also an award-notice reference,
 * so both rows describe one contract and are combined (award notice for the notice, latest amendment for value and term).
 * No contact columns are copied: the award catalog keeps who bought what from whom, not people.
 */
export const SOURCE_ID = 'canadabuys';
export type AwardDataset = 'award-notices' | 'contract-history';
export const AWARD_DATASETS: readonly AwardDataset[] = ['award-notices', 'contract-history'];
export const DATASET_PAGES: Record<AwardDataset, string> = {
  'award-notices': 'https://open.canada.ca/data/en/dataset/a1acb126-9ce8-40a9-b889-5da2b1dd20cb',
  'contract-history': 'https://open.canada.ca/data/en/dataset/4fe645a1-ffcd-40c1-9385-2c771be956a4',
};
export const DATASET_LABELS: Record<AwardDataset, string> = { 'award-notices': 'award notices', 'contract-history': 'contract history' };
/** First fiscal year each dataset publishes as its own file. */
const FIRST_YEAR: Record<AwardDataset, number> = { 'award-notices': 2022, 'contract-history': 2009 };
export const MAX_FILE_BYTES = 20 * 1024 * 1024;
/** Bumped when the record shape changes, so a saved cursor over the same files starts over. */
export const PARSER_VERSION = 1;

export const fileUrl = (dataset: AwardDataset, fiscalYear: string) => `https://canadabuys.canada.ca/opendata/pub/${fiscalYear}-${dataset === 'award-notices' ? 'awardNotice-avisAttribution' : 'contractHistory-contratsOctroyes'}.csv`;

/** `2026-2027` for any date from 2026-04-01 to 2027-03-31 (the federal fiscal year). */
export function fiscalYearOf(day: string): string {
  const year = Number(day.slice(0, 4)), start = Number(day.slice(5, 7)) >= 4 ? year : year - 1;
  return `${start}-${start + 1}`;
}
export function validFiscalYear(value: unknown, today: string): value is string {
  const match = typeof value === 'string' ? /^(\d{4})-(\d{4})$/.exec(value) : null;
  return !!match && Number(match[2]) === Number(match[1]) + 1 && Number(match[1]) >= FIRST_YEAR['contract-history'] && match[0] <= fiscalYearOf(today);
}
export const publishedFor = (dataset: AwardDataset, fiscalYear: string) => Number(fiscalYear.slice(0, 4)) >= FIRST_YEAR[dataset];

// Columns (data dictionary achatscanada-canadabuys-dd.xml). Both files share these names.
const C = {
  title: 'title-titre-eng', titleFr: 'title-titre-fra', ref: 'referenceNumber-numeroReference', amendment: 'amendmentNumber-numeroModification',
  solicitation: 'solicitationNumber-numeroSollicitation', contract: 'contractNumber-numeroContrat', published: 'publicationDate-datePublication',
  awarded: 'contractAwardDate-dateAttributionContrat', amendmentDate: 'amendmentDate-dateModification',
  start: 'contractStartDate-contratDateDebut', end: 'contractEndDate-dateFinContrat', amount: 'contractAmount-montantContrat',
  total: 'totalContractValue-valeurTotaleContrat', currency: 'contractCurrency-contratMonnaie',
  awardStatus: 'awardStatus-attributionStatut-eng', contractStatus: 'contractStatus-statutContrat-eng',
  instrument: 'instrumentType-typeInstrument-eng', amendmentType: 'amendmentType-typeModification-eng',
  category: 'procurementCategory-categorieApprovisionnement', noticeType: 'noticeType-avisType-eng',
  method: 'procurementMethod-methodeApprovisionnement-eng', limited: 'limitedTenderingReason-raisonAppelOffresLimite-eng',
  regions: 'regionsOfDelivery-regionsLivraison-eng', supplier: 'supplierLegalName-nomLegalFournisseur-eng',
  supplierLine: 'supplierAddressLine-ligneAdresseFournisseur-eng', supplierCity: 'supplierAddressCity-fournisseurAdresseVille-eng',
  supplierProvince: 'supplierAddressProvince-fournisseurAdresseProvince-eng', supplierPostal: 'supplierAddressPostalCode-fournisseurAdresseCodePostal',
  supplierCountry: 'supplierAddressCountry-fournisseurAdressePays-eng', buyer: 'contractingEntityName-nomEntitContractante-eng',
  buyerCity: 'contractingEntityAddressCity-entiteContractanteAdresseVille-eng', buyerProvince: 'contractingEntityAddressProvince-entiteContractanteAdresseProvince-eng',
  buyerPostal: 'contractingEntityAddressPostalCode-entiteContractanteAdresseCodePostal', endUser: 'endUserEntitiesName-nomEntitesUtilisateurFinal-eng',
  endUserAddress: 'endUserEntitiesAddress-adresseEntitesUtilisateurFinal-eng',
} as const;
const REQUIRED = [C.title, C.ref, C.amendment, C.solicitation, C.contract, C.awarded, C.start, C.end, C.amount, C.total, C.regions, C.supplier,
  C.supplierProvince, C.supplierPostal, C.buyer, C.buyerProvince];

export type Row = Record<string, string>;
/** The file as rows keyed by header. A missing required column is a schema change, never "no awards". */
export function parseAwardCsv(text: string, dataset: AwardDataset): { headers: string[]; rows: Row[] } {
  let table: string[][];
  try { table = csvRows(text.replace(/^﻿/, ''), 50_000); }
  catch (error) { throw new ConnectorError('source_schema', `CanadaBuys ${DATASET_LABELS[dataset]} CSV could not be read: ${(error as Error).message}`); }
  const [headers = [], ...body] = table;
  const missing = REQUIRED.filter(column => !headers.includes(column));
  if (!headers.length || missing.length) throw new ConnectorError('source_schema', `CanadaBuys ${DATASET_LABELS[dataset]} columns changed (missing ${missing.slice(0, 4).join(', ') || 'the header row'}). Saved awards are kept.`);
  const rows = body.map((cells, index) => {
    if (cells.length !== headers.length) throw new ConnectorError('source_schema', `CanadaBuys ${DATASET_LABELS[dataset]} row ${index + 2} has ${cells.length} cells for ${headers.length} columns.`);
    return Object.fromEntries(headers.map((header, i) => [header, cells[i]]));
  });
  return { headers, rows };
}

export type BcMatch = 'delivery' | 'buyer' | 'supplier';
export const BC_MATCHES: readonly BcMatch[] = ['delivery', 'buyer', 'supplier'];
/** Default: an award counts as BC-relevant when the work is delivered in BC, the buyer is in BC, or the supplier is. */
export const DEFAULT_BC_MATCH: readonly BcMatch[] = BC_MATCHES;

const BC_PROVINCE = /^(?:british columbia|b\.?\s?c\.?|colombie[- ]britannique)$/i;
const BC_POSTAL = /^V\d[A-Z]\s?\d[A-Z]\d$/i;
/**
 * Delivery regions are a fixed CanadaBuys vocabulary (`*British Columbia`, cities, `*Canada`). These cities are in BC
 * and appear in it; Peace River (Alberta's town of that name), Fraser and Richmond (also in Quebec and Ontario) are left out as ambiguous. `*Canada`
 * (nationwide) is not BC-specific and does not count.
 */
const BC_DELIVERY = new Set(['British Columbia', 'Abbotsford', 'Burnaby', 'Campbell River', 'Chilliwack', 'Colwood', 'Comox', 'Coquitlam', 'Cranbrook',
  'Delta', 'Esquimalt', 'Fort St. John', 'Golden', 'Kamloops', 'Kelowna', 'Kitimat', 'Langley', 'Maple Ridge', 'Nanaimo', 'New Westminster',
  'North Vancouver', 'Penticton', 'Port Alberni', 'Prince George', 'Prince Rupert', 'Saanich', 'Sidney', 'Squamish', 'Surrey', 'Terrace',
  'Vancouver', 'Vernon', 'Victoria', 'West Vancouver', 'Whistler']);
const cell = (row: Row | undefined, column: string) => (row?.[column] ?? '').trim();
/** `*A\n*B` lists (regions, categories) as plain values. */
export const starList = (value: string) => value.split(/\r?\n/).map(item => item.replace(/^\s*\*\s*/, '').trim()).filter(Boolean);
const endUserInBc = (address: string) => address.split(',').map(part => part.trim()).some(part => BC_PROVINCE.test(part) || BC_POSTAL.test(part));

/** Why a row is BC-relevant: delivery region, buyer (contracting entity or end user) address, supplier address. */
export function bcMatches(row: Row): BcMatch[] {
  const matches: BcMatch[] = [];
  if (starList(cell(row, C.regions)).some(region => BC_DELIVERY.has(region))) matches.push('delivery');
  if (BC_PROVINCE.test(cell(row, C.buyerProvince)) || BC_POSTAL.test(cell(row, C.buyerPostal)) || endUserInBc(cell(row, C.endUserAddress))) matches.push('buyer');
  if (BC_PROVINCE.test(cell(row, C.supplierProvince)) || BC_POSTAL.test(cell(row, C.supplierPostal))) matches.push('supplier');
  return matches;
}

/** CanadaBuys award-notice pages exist for these reference shapes (checked: `cb-121-94123499`, `cw2444081`; unknown ids answer 404). */
export function noticeUrl(reference: string): string | null {
  const slug = reference.trim().toLowerCase();
  return /^(?:cb-\d+-\d+|mx-\d+|cw\d+|ws\d+-doc\d+|pw-\d{2}-\d{8}(?:-\d+)?)$/.test(slug) ? `https://canadabuys.canada.ca/en/tender-opportunities/award-notice/${slug}` : null;
}

const money = (value: string) => /^-?\d+(?:\.\d+)?$/.test(value) && Number(value) !== 0 ? value : null;
const words = (value: string) => value && !/^(?:none|not applicable|n\/a|aucune?|sans objet)$/i.test(value) ? value : null;
/** End dates in 2090 or later (2099-12-30, 2100-12-31, 2126-…) are "no fixed end" placeholders, not dates. */
const PLACEHOLDER_END_YEAR = 2090;
const join = (...parts: string[]) => parts.map(part => part.trim()).filter(Boolean).join(', ') || null;
/** The source row as kept on the record: English and language-neutral columns, no contact columns, no French copies. */
function rawRow(row: Row | undefined) {
  if (!row) return undefined;
  return Object.fromEntries(Object.entries(row).filter(([key, value]) => value !== '' && !key.startsWith('contactInfo') && !key.endsWith('-fra')));
}

export interface AwardFiles { notices?: Row[]; history?: Row[] }
/**
 * One award record per reference in either file that passes the BC filter. Records are sorted by reference so a saved
 * cursor over the same files means the same rows.
 */
export function awardRecords(files: AwardFiles, bcMatch: readonly BcMatch[] = DEFAULT_BC_MATCH) {
  const notices = new Map<string, Row>(), history = new Map<string, Row[]>();
  for (const row of files.notices ?? []) if (cell(row, C.ref)) notices.set(cell(row, C.ref), row);
  for (const row of files.history ?? []) if (cell(row, C.ref)) history.set(cell(row, C.ref), [...history.get(cell(row, C.ref)) ?? [], row]);
  const records: any[] = [];
  for (const reference of [...new Set([...notices.keys(), ...history.keys()])].sort()) {
    const notice = notices.get(reference), amendments = (history.get(reference) ?? []).sort((a, b) => compareAmendments(cell(a, C.amendment), cell(b, C.amendment)));
    const latest = amendments.at(-1);
    const matched = [...new Set([...(notice ? bcMatches(notice) : []), ...amendments.flatMap(bcMatches)])].filter(match => bcMatch.includes(match));
    if (!matched.length) continue;
    records.push(awardRecord(reference, notice, amendments, latest, BC_MATCHES.filter(match => matched.includes(match))));
  }
  return records;
}

function awardRecord(reference: string, notice: Row | undefined, amendments: Row[], latest: Row | undefined, bcMatch: BcMatch[]) {
  const main = notice ?? latest!, term = latest ?? notice!;
  const value = money(cell(latest, C.total)) ?? money(cell(notice, C.total)) ?? money(cell(latest, C.amount)) ?? money(cell(notice, C.amount));
  const endText = cell(term, C.end), end = calendarDay(endText), placeholder = !!end && Number(end.slice(0, 4)) >= PLACEHOLDER_END_YEAR;
  const title = canadaBuysText(cell(main, C.title)) || canadaBuysText(cell(main, C.titleFr)) || reference;
  const awardStatus = cell(notice, C.awardStatus), contractStatus = cell(latest, C.contractStatus);
  const original = amendments.find(row => cell(row, C.amendment) === '000');
  const datasets = [...(notice ? ['award-notices'] : []), ...(amendments.length ? ['contract-history'] : [])];
  const regions = starList(cell(main, C.regions));
  const fields: Array<[string, string | null | undefined]> = [
    ['Source', `CanadaBuys ${datasets.map(id => DATASET_LABELS[id as AwardDataset]).join(' and ')}`], ['Reference number', reference],
    ['Amendment', cell(term, C.amendment)], ['Award status', awardStatus], ['Contract status', contractStatus],
    ['Instrument type', cell(main, C.instrument)], ['Procurement method', cell(main, C.method)],
    ['Regions of delivery', regions.join('; ')], ['End user', cell(main, C.endUser)],
    ['Contract start (source value)', cell(term, C.start)], ['Contract end (source value)', endText],
    ['Contract amount (source value)', cell(term, C.amount)], ['Total contract value (source value)', cell(term, C.total)],
    ['Original amount', cell(original, C.amount)], ['Amendments in this file', amendments.length ? String(amendments.length) : undefined],
  ];
  return {
    sourceId: SOURCE_ID, sourceAwardId: reference,
    opportunityId: cell(main, C.solicitation) || null,
    opportunityDescription: title,
    opportunityType: cell(main, C.noticeType) || cell(main, C.instrument) || null,
    issuingOrganization: cell(main, C.buyer) || null,
    issuingLocation: join(cell(main, C.buyerCity), cell(main, C.buyerProvince)),
    contractNumber: cell(term, C.contract) || null,
    // Contacts are not copied from award rows (see the module note).
    contactEmail: null,
    contractValueText: value,
    // CanadaBuys: "Null entries in this field can be considered to imply the use of Canadian dollars (CAD)".
    currency: value ? cell(term, C.currency) || cell(main, C.currency) || 'CAD' : null,
    successfulSupplier: cell(term, C.supplier) || cell(main, C.supplier) || null,
    supplierAddress: join(cell(term, C.supplierLine), cell(term, C.supplierCity), cell(term, C.supplierProvince), cell(term, C.supplierPostal), cell(term, C.supplierCountry)),
    awardDate: calendarDay(cell(main, C.awarded)) ?? (cell(main, C.awarded) || null),
    justification: words(cell(main, C.limited)),
    sourceUrl: noticeUrl(reference) ?? DATASET_PAGES[notice ? 'award-notices' : 'contract-history'],
    contractStart: calendarDay(cell(term, C.start)),
    contractEnd: placeholder ? null : end,
    ...(placeholder ? { contractEndPlaceholder: true, contractEndRaw: endText } : {}),
    ...(awardStatus === 'Cancelled' ? { contractCancelled: true } : {}),
    ...(cell(latest, C.amendmentType) === 'Termination' ? { contractTerminated: true } : {}),
    sourceStatus: awardStatus || contractStatus || null,
    bcMatch, regionsOfDelivery: regions,
    endUser: cell(main, C.endUser) || null,
    sourceDatasets: datasets,
    amendmentNumber: cell(term, C.amendment) || null,
    sourceFields: fields.filter(([, value]) => value).map(([label, value]) => ({ label, value: String(value) })),
    rawSourceData: { ...(notice ? { awardNotice: rawRow(notice) } : {}), ...(latest ? { contractHistory: rawRow(latest) } : {}) },
  };
}
