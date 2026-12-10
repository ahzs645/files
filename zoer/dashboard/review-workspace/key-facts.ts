import { humanDateText, valueLine, type NoticeFieldValue } from './fields-queries';

/**
 * The few extracted fields a bid/no-bid call leans on, in reading order. Each entry lists registry keys (live field
 * registry, `procurement_field_defs.key`); the first one the notice actually states is shown. Budget is not here: the
 * Decision tab's fact grid already shows the buyer budget or estimated value.
 */
export const KEY_FACTS: readonly { label: string; keys: readonly string[] }[] = [
  { label: 'How to submit', keys: ['submission.method'] },
  { label: 'Questions deadline', keys: ['questions_deadline'] },
  { label: 'Evaluation', keys: ['evaluation.weights', 'evaluation.price_weight'] },
  { label: 'Initial term', keys: ['term.initial', 'contract_duration'] },
  { label: 'Mandatory credentials', keys: ['credentials'] },
];

export interface KeyFact {
  label: string; fieldLabel: string; text: string; conflicting: boolean; lots: number;
  /** Where the value comes from: a document passage to open, the listing, or only the fact to inspect. */
  documentId: string | null; quote: string | null; page: number | null; sourceName: string | null; fromListing: boolean; factId: string | null;
}

/** States that say nothing was found; a key fact row is never shown for these. */
const SILENT = new Set(['not_found', 'explicitly_absent']);

/** Key facts the notice states (pure, for tests). Rows that were not found or stated as absent are left out. */
export function keyFacts(values: readonly NoticeFieldValue[] | null | undefined): KeyFact[] {
  if (!values?.length) return [];
  const out: KeyFact[] = [];
  for (const entry of KEY_FACTS) {
    for (const key of entry.keys) {
      const rows = values.filter(row => row.fieldKey === key && !SILENT.has(row.state));
      if (!rows.length) continue;
      // The notice-wide value first, then lots in order; the rest are counted.
      const row = rows.find(item => !item.lotId) ?? rows[0], line = valueLine(row);
      // A list reads "3 items"; the items themselves are the fact.
      // Dates read as on Evidence ("Dec 28, 2026 · 12:00 AM"), not the stored "2026-12-28 00:00".
      const text = /^\d+ items$/.test(line.text) && line.note ? line.note : humanDateText(line.text) ?? line.text;
      if (!text.trim()) continue;
      out.push({
        label: entry.label, fieldLabel: row.label, text, conflicting: row.state === 'conflicting', lots: rows.length,
        documentId: row.sourceKind !== 'notice' ? row.documentId : null, quote: row.quote, page: row.page, sourceName: row.sourceName,
        fromListing: row.sourceKind === 'notice', factId: row.winningFactId,
      });
      break;
    }
  }
  return out;
}
