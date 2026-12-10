import { openSql, recordColumns, type Fragment } from './queue';

/**
 * Compare's own picker (Opportunities › Compare with fewer than two chosen): opportunities whose title, buyer or ID
 * contain every word of the search. Open notices come first, soonest closing first (no stated date last); closed ones
 * after, most recently updated first. One SELECT through the host's catalog reader (no `FROM (`, allowlisted functions only).
 */
export const COMPARE_PICKER_LIMIT = 12;
const WORDS = 6;
export function comparePickerSql(search: string, asOf: number = Date.now()): Fragment {
  const c = recordColumns(), open = openSql(asOf);
  const words = search.trim().split(/\s+/).filter(Boolean).slice(0, WORDS);
  const match = words.map(() => `CASE WHEN title LIKE ? ESCAPE '\\' OR ${c.buyer} LIKE ? ESCAPE '\\' OR id LIKE ? ESCAPE '\\' THEN 1 ELSE 0 END=1`);
  const likes = words.flatMap(word => { const like = `%${word.replace(/[\\%_]/g, ch => `\\${ch}`)}%`; return [like, like, like]; });
  return {
    sql: `SELECT id, ${c.title} AS title, ${c.buyer} AS buyer, ${c.closing} AS closing, CASE WHEN ${open.sql} THEN 1 ELSE 0 END AS isOpen FROM records WHERE kind='opportunity'${match.map(part => ` AND ${part}`).join('')} ORDER BY isOpen DESC, CASE WHEN isOpen=0 THEN NULL WHEN coalesce(${c.closing},'')='' THEN '9999' ELSE ${c.closing} END, updated_at DESC, id LIMIT ${COMPARE_PICKER_LIMIT}`,
    parameters: [...open.parameters, ...likes],
  };
}
