import { useEffect, useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Btn } from '@zoer/plugin-ui/controls';
import { X } from 'lucide-react';
import { SearchInput } from '../../../apps/dashboard/src/components/ui/SearchInput';
import { patchPluginQuery, usePluginLocation } from '../navigation';
import { sql } from '../procurement/display';
import { REVIEW_KEY } from './actions';
import { COMPARE_MAX, COMPARE_MIN } from './compare-rule';
import { comparePickerSql } from './compare-picker';
import { cardDeadline } from './deadline-text';
import { placeholders } from './queries';
import { recordColumns } from './queue';
import './compare-picker.css';

type Pick = { id: string; title: string };
const c = recordColumns();

/**
 * Choose 2–4 opportunities for Compare without going back to Browse: search, add, then Compare. Ids already in the
 * URL (a one-item selection) start in the list. Nothing is saved; Compare reads the same `ids` parameter as Browse.
 */
export function ComparePicker() {
  const location = usePluginLocation(), initial = (new URLSearchParams(location.split('?')[1]).get('ids') ?? '').split(',').filter(Boolean).slice(0, COMPARE_MAX);
  const [chosen, setChosen] = useState<Pick[]>([]), [seeded, setSeeded] = useState(false);
  const [draft, setDraft] = useState(''), [search, setSearch] = useState('');
  useEffect(() => { const timer = setTimeout(() => setSearch(draft.trim()), 250); return () => clearTimeout(timer); }, [draft]);
  const start = useQuery({ queryKey: [...REVIEW_KEY, 'compare-picker', 'start', initial.join(',')], enabled: !seeded && initial.length > 0,
    queryFn: async () => { const rows = await sql(`SELECT id, ${c.title} AS title FROM records WHERE id IN (${placeholders(initial.length)})`, initial); return initial.map(id => rows.find(row => row.id === id)).filter(Boolean).map(row => ({ id: String(row.id), title: String(row.title ?? '') })); } });
  useEffect(() => { if (!seeded && start.data) { setChosen(start.data); setSeeded(true); } }, [seeded, start.data]);
  const matches = useQuery({ queryKey: [...REVIEW_KEY, 'compare-picker', search], placeholderData: keepPreviousData, queryFn: () => { const q = comparePickerSql(search); return sql(q.sql, q.parameters); } });
  const full = chosen.length >= COMPARE_MAX, ready = chosen.length >= COMPARE_MIN, asOf = Date.now();
  const add = (pick: Pick) => setChosen(current => current.some(item => item.id === pick.id) || current.length >= COMPARE_MAX ? current : [...current, pick]);
  const remove = (id: string) => setChosen(current => current.filter(item => item.id !== id));
  const rows = (matches.data ?? []).filter(row => !chosen.some(item => item.id === row.id));
  return <section className="rw-cp" aria-labelledby="rw-cp-title">
    <h2 id="rw-cp-title">Choose opportunities</h2>
    <ul className="rw-cp-chosen" aria-label="Chosen for comparison">
      {chosen.map(item => <li key={item.id}><span>{item.title || 'Untitled opportunity'}</span><button type="button" aria-label={`Remove ${item.title || item.id}`} onClick={() => remove(item.id)}><X aria-hidden="true" size={14} /></button></li>)}
      {!chosen.length && <li className="rw-cp-none">None chosen yet.</li>}
    </ul>
    <div className="rw-actions">
      <Btn variant="primary" disabled={!ready} onClick={() => patchPluginQuery({ view: 'compare', ids: chosen.map(item => item.id).join(','), notice: '' }, 'push')}>{ready ? `Compare ${chosen.length}` : 'Compare'}</Btn>
      <span className="rw-note" role="status">{full ? `${COMPARE_MAX} chosen, the most Compare shows.` : ready ? '' : `Choose at least ${COMPARE_MIN}.`}</span>
    </div>
    <div className="rw-cp-search"><SearchInput value={draft} onChange={setDraft} placeholder="Search by title, buyer or ID" /></div>
    {matches.isError ? <p role="alert" className="rw-error">Could not search opportunities: {matches.error.message} <button type="button" onClick={() => void matches.refetch()}>Retry</button></p>
      : <ul className="rw-cp-results" aria-label={search ? `Opportunities matching ${search}` : 'Open opportunities, closing soonest first'} aria-busy={matches.isFetching || undefined}>
        {rows.map(row => <li key={row.id}>
          <div><span>{row.title || 'Untitled opportunity'}</span><small>{[row.buyer || 'Buyer not provided', row.closing ? cardDeadline(row.closing, 'opportunity', asOf).text : '', Number(row.isOpen) ? '' : 'Closed'].filter(Boolean).join(' · ')}</small></div>
          <Btn size="sm" variant="secondary" disabled={full} onClick={() => add({ id: String(row.id), title: String(row.title ?? '') })}>Add</Btn>
        </li>)}
        {matches.isPending && <li className="rw-cp-none" role="status">Searching…</li>}
        {matches.isSuccess && !rows.length && <li className="rw-cp-none">{search ? `No other opportunity matches “${search}”.` : 'No other opportunities.'}</li>}
      </ul>}
  </section>;
}
