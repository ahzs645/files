/**
 * Counts over every record of a kind, read a rowid range at a time. One statement that reads every award's JSON
 * (~48,000 on the live catalog) can pass the host's three-second limit on a cold cache; a range of at most 4,096 rows
 * cannot. The ranges themselves come from the kind index alone (no record JSON is read).
 */
type Read = (statement: string, parameters: (string | number)[]) => Promise<any[]>;
const RANGES_SQL = 'SELECT min(rowid) AS first, max(rowid) AS last FROM records WHERE kind=? AND rowid>? GROUP BY rowid / 4096 ORDER BY last LIMIT 200';

/** The kind's occupied rowid ranges. The last one is open-ended, so a row saved after they were read is still covered. */
export async function kindRowidRanges(kind: string, read: Read): Promise<[number, number][]> {
  const ranges: [number, number][] = [];
  for (let after = -1; ;) {
    const page = await read(RANGES_SQL, [kind, after]);
    ranges.push(...page.map(row => [Number(row.first), Number(row.last)] as [number, number]));
    if (page.length < 200) break;
    after = ranges.at(-1)![1];
  }
  if (ranges.length) ranges[ranges.length - 1] = [ranges.at(-1)![0], Number.MAX_SAFE_INTEGER];
  return ranges;
}

/**
 * Runs `statement` (which ends in `rowid>=? AND rowid<=?` after its own parameters) once per range and hands each
 * range's rows to `add`.
 */
export async function eachRowidRange(kind: string, statement: string, parameters: (string | number)[], read: Read, add: (rows: any[]) => void, signal?: AbortSignal) {
  for (const [first, last] of await kindRowidRanges(kind, read)) {
    signal?.throwIfAborted();
    add(await read(statement, [...parameters, first, last]));
  }
}
