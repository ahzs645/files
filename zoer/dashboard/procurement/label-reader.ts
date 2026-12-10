import { sql } from './display';
import { currentCategoryReviewsFrom } from './category-review-query';
import { labelKey } from './catalog';

const PAGE = 200;
const parse = (value: unknown): string[] => { try { const labels = JSON.parse(String(value ?? '[]')); return Array.isArray(labels) ? labels.filter((l): l is string => typeof l === 'string' && !!l.trim()) : []; } catch { return []; } };

/** Select the current review before the host's 200-row result limit is applied. */
export async function readRecordLabels(ids: string[]) {
  const labels = new Map<string, string[]>();
  const unique = [...new Set(ids)];
  for (let offset = 0; offset < unique.length; offset += PAGE) {
    const page = unique.slice(offset, offset + PAGE);
    const rows = await sql(`SELECT c.record_id, json_extract(c.result,'$.labels') AS labels ${currentCategoryReviewsFrom(`record_id IN (${page.map(() => '?').join(',')})`)}`, page);
    for (const row of rows) labels.set(row.record_id, parse(row.labels));
  }
  return labels;
}

/**
 * Lower-case words without punctuation, for comparing a tag with a buyer or place name. "British Columbia" reads as
 * "bc", so a "BC Hydro" tag matches the buyer "British Columbia Hydro and Power Authority".
 */
const words = (value: unknown) => typeof value === 'string' ? value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim().replace(/\bbritish columbia\b/g, 'bc') : '';
const containsWords = (text: string, part: string) => !!part && ` ${text} `.includes(` ${part} `);
/**
 * Whether a tag names the notice's own buyer or place ("BC Hydro", "Nanaimo, BC", "british-columbia") rather than the
 * work: the same words as the buyer, region or BC place, a tag that contains one of them whole, or an acronym or
 * two-word tag found inside one ("DND" in "Department of National Defence (DND)"). A single ordinary word inside a
 * buyer name ("construction") is not enough.
 */
export function namesBuyerOrPlace(label: string, names: unknown[]): boolean {
  const tag = words(label); if (!tag) return false;
  const acronym = /^[A-Z]{2,6}$/.test(label.trim()), phrase = tag.split(' ').length >= 2;
  return names.map(words).some(name => !!name && (name === tag || (name.length >= 4 && containsWords(tag, name)) || ((acronym || phrase) && containsWords(name, tag))));
}

/**
 * Page current reviews by record, not review history; insertion order cannot choose a winner. Spellings of one tag
 * that differ only in case, spaces or hyphens (labelKey) count once per notice under the most used spelling, which the
 * filter matches with all of them. `placeLike` lists tags that mostly name the notice's own buyer or place, so the
 * page can show them apart from the work-type tags.
 */
export async function readLabelFacets() {
  const tags = new Map<string, { spellings: Map<string, number>; notices: number; named: number }>();
  let after = '', reviewed = 0;
  for (;;) {
    const rows = await sql(`SELECT c.record_id, json_extract(c.result,'$.labels') AS labels, (SELECT coalesce(json_extract(r.data,'$.issuedBy'),json_extract(r.data,'$.issuingOrganization')) FROM records r WHERE r.id=c.record_id) AS buyer, (SELECT coalesce(json_extract(r.data,'$.region'),json_extract(r.data,'$.issuingLocation')) FROM records r WHERE r.id=c.record_id) AS region, (SELECT json_extract(r.data,'$.place.municipality') FROM records r WHERE r.id=c.record_id) AS municipality ${currentCategoryReviewsFrom('record_id>?', ` ORDER BY record_id LIMIT ${PAGE}`)} ORDER BY c.record_id`, [after]);
    reviewed += rows.length;
    for (const row of rows) {
      const seen = new Set<string>();
      for (const label of parse(row.labels)) {
        const key = labelKey(label), tag = tags.get(key) ?? { spellings: new Map(), notices: 0, named: 0 };
        tags.set(key, tag);
        tag.spellings.set(label.trim(), (tag.spellings.get(label.trim()) ?? 0) + 1);
        if (seen.has(key)) continue;
        seen.add(key); tag.notices++;
        if (namesBuyerOrPlace(label, [row.buyer, row.region, row.municipality])) tag.named++;
      }
    }
    if (rows.length < PAGE) break;
    after = String(rows.at(-1).record_id);
  }
  const named = (tag: { notices: number; named: number }) => tag.named * 2 > tag.notices;
  const entries = [...tags.values()].map(tag => ({ name: [...tag.spellings].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0][0], tag }));
  return {
    counts: entries.map(({ name, tag }) => [name, tag.notices] as [string, number]).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])),
    reviewed,
    placeLike: entries.filter(({ tag }) => named(tag)).map(({ name }) => name).sort(),
  };
}
