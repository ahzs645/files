import { useQuery } from '@tanstack/react-query';
import { Btn } from '@zoer/plugin-ui/controls';
import { count, plural } from '../format';
import { navigatePlugin } from '../navigation';
import { sql } from './display';

type CountQuery = { countStatement: string; countParameters: (string | number)[] };

/** The empty list's sentence. Browse lists open opportunities unless told otherwise, so it names the status it searched. */
export function emptyHeading(one: string, many: string, status: string, search: string): string {
  const scope = status ? `${status} ` : '';
  return search ? `No ${scope}${one} matches “${search}”` : `No matching ${scope}${many}`;
}

/**
 * What the list and table show when nothing matches: which status was searched, whether the same search matches notices
 * in any other status (`anyStatus`, absent when every status was searched already), and the ways out.
 */
export function BrowseEmpty({ one, many, status, search, note, filters, hiddenLeftOut, collection, anyStatus, onAnyStatus, onClear }: {
  one: string; many: string; /** "open", "closed"…; empty for any status. */ status: string; search: string;
  /** Replaces the explanation (review filters this Zoer cannot apply, nothing saved yet). */ note?: string;
  /** Plain-language active filters. */ filters: string[]; hiddenLeftOut: boolean; collection: boolean;
  anyStatus?: CountQuery | null; onAnyStatus: () => void; onClear?: () => void;
}) {
  const others = useQuery({ queryKey: ['catalog', 'procurement-any-status', anyStatus?.countStatement, anyStatus?.countParameters], enabled: !!anyStatus && !note,
    queryFn: async () => Number((await sql(anyStatus!.countStatement, anyStatus!.countParameters))[0]?.total ?? 0) });
  const more = others.data ?? 0;
  return <div className="procurement-empty" role="status">
    <h2>{emptyHeading(one, many, status, search)}</h2>
    {note ? <p>{note}</p> : <>
      {more > 0 && <p>{plural(more, `${one} matches`, `${many} match`)} in any status, including closed.</p>}
      {anyStatus && others.data === 0 && <p>No {one} in any other status matches either.</p>}
      {search && <p>Every word has to appear somewhere in the notice: title, description, number, buyer or region. Put quotes around words that belong together.{hiddenLeftOut ? ' Hidden notices are left out.' : ''}</p>}
    </>}
    {filters.length > 0 && <ul className="pc-empty-filters">{filters.map(line => <li key={line}>{line}</li>)}</ul>}
    <div className="procurement-actions">
      {more > 0 && <Btn onClick={onAnyStatus}>{`Show ${count(more)} in any status`}</Btn>}
      {onClear && <Btn variant="secondary" onClick={onClear}>{filters.length ? 'Clear filters' : 'Clear search'}</Btn>}
      {collection && <Btn variant="secondary" onClick={() => navigatePlugin('/sources')}>Open Sources</Btn>}
    </div>
  </div>;
}
