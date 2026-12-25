import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Btn } from '@zoer/plugin-ui/controls';
import { type ProcurementFilters, type SavedSearch } from './state-contract';
import { readProcurementState, saveProcurementState } from './state-client';
import { savedFilterPills } from './browse-saved';
import { useCapabilities } from '../capabilities';
import './workflow.css';

export type SavedSearchesProps = { filters: ProcurementFilters; onApply: (filters: ProcurementFilters) => void; onConfigureAlert?: (search: SavedSearch) => void; initialSearchId?: string };

export function SavedSearches({ filters, onApply, onConfigureAlert, initialSearchId }: SavedSearchesProps) {
  const client = useQueryClient();
  const state = useQuery({ queryKey: ['catalog', 'procurement-state'], queryFn: readProcurementState, refetchInterval: 30_000 });
  const [id, setId] = useState(''), [name, setName] = useState(''), [showArchived, setShowArchived] = useState(false);
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [message, setMessage] = useState('');
  const lifecycle = useRef<AbortController | null>(null);
  const appliedLink = useRef('');
  useEffect(() => { const controller = new AbortController(); lifecycle.current = controller; return () => controller.abort(); }, []);
  const selected = state.data?.searches.find(item => item.id === id);
  useEffect(() => {
    if (!initialSearchId || !state.data) return;
    const item = state.data.searches.find(item => item.id === initialSearchId && !item.archived);
    const token = item ? `${initialSearchId}:${item.version}` : `${initialSearchId}:missing`;
    if (appliedLink.current === token) return;
    appliedLink.current = token;
    if (!item) { setError('The linked saved search does not exist or was archived.'); return; }
    setId(item.id); setName(item.name); onApply(structuredClone(item.filters));
  }, [initialSearchId, state.data, onApply]);
  const { writes } = useCapabilities();
  const visible = (state.data?.searches ?? []).filter(item => showArchived || !item.archived);
  const persist = async (operation: 'save' | 'archive' | 'restore') => {
    if (busy) return;
    setBusy(true); setError(''); setMessage('');
    try {
      const input = operation === 'archive' && selected
        ? { operation: 'search.archive' as const, id: selected.id, expectedVersion: selected.version }
        : { operation: 'search.upsert' as const, id: selected?.id ?? crypto.randomUUID(), expectedVersion: selected?.version ?? 0, name: operation === 'restore' && selected ? selected.name : name.trim(), filters: operation === 'restore' && selected ? selected.filters : filters };
      const saved = await saveProcurementState(input, lifecycle.current?.signal);
      client.setQueryData(['catalog', 'procurement-state'], saved);
      if (operation === 'archive') { setId(''); setName(''); } else setId(input.id);
      setMessage(operation === 'archive' ? 'Saved search archived. Existing notices are retained.' : 'Saved search verified.');
    } catch (e) { setError((e as Error).message); void state.refetch(); }
    finally { setBusy(false); }
  };
  const pills = savedFilterPills(filters), choose = (item?: SavedSearch) => { setId(item?.id ?? ''); setName(item?.name ?? ''); setError(''); setMessage(''); };
  return <section className="procurement-workflow" aria-label="Saved searches">
    <header><h2>Saved searches</h2><p>{writes ? 'Choose a saved search to use it, or save the current filters below.' : 'Choose a saved search to use it.'}</p></header>
    {/* Listed, not hidden in a menu: each with what it filters, so the right one is found at a glance. */}
    {state.isPending ? <p role="status">Loading saved searches…</p> : <ul className="pc-saved-list" aria-label="Saved searches">
      {visible.map(item => { const text = savedFilterPills(item.filters).join(' · ') || 'Every saved notice'; return <li key={item.id}>
        <button type="button" className="pc-saved-pick" disabled={busy || item.archived} onClick={() => { choose(item); onApply(structuredClone(item.filters)); }}><strong>{item.name}{item.archived ? ' (archived)' : ''}</strong><small>{text}</small></button>
        {/* Replacing, archiving and alerts change the saved search, so they wait behind Edit. */}
        {(writes || onConfigureAlert) && <Btn size="sm" variant="ghost" disabled={busy} aria-pressed={id === item.id} aria-label={`Edit saved search: ${item.name}`} onClick={() => choose(id === item.id ? undefined : item)}>Edit</Btn>}
      </li>; })}
      {!visible.length && <li className="pc-saved-none">No saved searches yet.</li>}
    </ul>}
    <label className="procurement-check"><input type="checkbox" checked={showArchived} onChange={event => { setShowArchived(event.target.checked); if (!event.target.checked && selected?.archived) choose(); }} />Show archived searches</label>
    {writes && <div className="pc-saved-current">
      <p className="pc-saved-label">{selected ? <>Editing “{selected.name}”. Replacing it saves the current filters under this name:</> : 'Current filters:'}</p>
      {pills.length ? <ul className="pc-saved-pills" aria-label="Current filters">{pills.map(pill => <li key={pill}>{pill}</li>)}</ul>
        : <p className="rw-warn" role="note">No filters are set, so this search would match every saved notice and its alert would report each new one.</p>}
      <div className="procurement-actions">
        <label>Search name<input aria-label="Saved search name" maxLength={100} value={name} disabled={busy} onChange={event => setName(event.target.value)} /></label>
        <Btn disabled={busy || !name.trim() || state.isPending || !!state.error || selected?.archived} onClick={() => void persist('save')}>{selected ? 'Replace with current filters' : 'Save current filters'}</Btn>
        {selected && <Btn variant="ghost" disabled={busy} onClick={() => choose()}>New search instead</Btn>}
        {selected && !selected.archived && <Btn variant="ghost" disabled={busy} onClick={() => void persist('archive')}>Archive “{selected.name}”</Btn>}
        {selected?.archived && <Btn variant="secondary" disabled={busy} onClick={() => void persist('restore')}>Restore search</Btn>}
      </div>
    </div>}
    {selected && onConfigureAlert && !selected.archived && <div className="procurement-saved-summary"><Btn variant="secondary" onClick={() => onConfigureAlert(selected)}>Configure alerts</Btn><p>The shared alert schedule watches all active saved searches.</p></div>}
    {(error || state.error) && <p role="alert">{error || state.error?.message} <Btn variant="ghost" onClick={() => void state.refetch()}>Refresh saved searches</Btn></p>}{message && <p role="status">{message}</p>}{busy && <p role="status">Saving search…</p>}
  </section>;
}
