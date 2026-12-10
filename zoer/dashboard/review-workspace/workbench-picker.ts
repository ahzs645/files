import { listedOpenSql } from '../procurement/lifecycle';
import { recordColumns, type Fragment } from './queue';

/**
 * AI pipeline test picker (Setup › AI pipeline): saved opportunities matching the search, best test candidates first.
 * Tier 0 is open with at least one saved file (newest closing first), tier 1 open without files, tier 2 closed with
 * files, tier 3 the rest (most recently updated first). One SELECT through the host's catalog reader: no `FROM (`,
 * only allowlisted functions, a statement well under the 3-second budget (the file check is one uncorrelated IN list).
 */
export const PICKER_LIMIT = 20;
export function workbenchPickerSql(search: string, asOf: number = Date.now()): Fragment {
  const c = recordColumns(), open = listedOpenSql(asOf);
  const saved = "id IN (SELECT record_id FROM documents WHERE status='downloaded')";
  const tier = `CASE WHEN ${open.sql} THEN CASE WHEN ${saved} THEN 0 ELSE 1 END WHEN ${saved} THEN 2 ELSE 3 END`;
  const like = `%${search.trim().replace(/[\\%_]/g, ch => `\\${ch}`)}%`;
  return {
    sql: `SELECT id, ${c.title} AS title, ${c.buyer} AS buyer, ${c.closing} AS closing, ${tier} AS tier FROM records WHERE kind='opportunity' AND CASE WHEN title LIKE ? ESCAPE '\\' OR id LIKE ? ESCAPE '\\' THEN 1 ELSE 0 END=1 ORDER BY tier, CASE WHEN tier<2 THEN ${c.closing} END DESC, updated_at DESC, id LIMIT ${PICKER_LIMIT}`,
    parameters: [...open.parameters, like, like],
  };
}
/** What a picker row adds to its buyer and deadline: whether a test can read any saved file. */
export const pickerNote = (tier: unknown) => Number(tier) === 0 || Number(tier) === 2 ? 'Files saved' : 'No saved files';
