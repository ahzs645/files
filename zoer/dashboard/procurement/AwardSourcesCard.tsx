import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Btn } from '@zoer/plugin-ui/controls';
import { host } from '../bridge';
import { useCapabilities } from '../capabilities';
import { plainError } from '../error-text';
import { count } from '../format';
import { ALL_AWARDS_INPUT, AWARD_KEYS, AWARD_SOURCES, awardRows, awardSummary, liveAwardRun, type AwardInput } from './award-sources';
import { PluginLink } from './links';
import { PortalTable } from './PortalTable';
import { ScheduleControl, useSchedules } from './ScheduleControl';
import { findSchedule } from './schedule-state';
import { AWARD_COLLECT_ACTION } from './source-adapters';
import { scheduleSlot } from './source-cards';
import type { RecentRun } from './source-schedules';
import { SourceCard } from './SourceCard';

const STATE_KEY = ['catalog', 'procurement-award-collections'] as const, RUNS_KEY = ['catalog', 'procurement-award-runs'] as const;

/** Award collection state, runs and schedule, read once for every place that shows them. `inventory`: INVENTORY_SQL rows. */
export function useAwardSources(inventory: readonly any[] | undefined, enabled = true) {
  const state = useQuery({ enabled, queryKey: STATE_KEY, queryFn: () => host('catalog.workspace', { keys: AWARD_KEYS }), refetchInterval: 5000 });
  const runs = useQuery({ enabled, queryKey: RUNS_KEY, retry: false, refetchInterval: 5000, queryFn: async () => ((await host('runs.recent', { actionId: AWARD_COLLECT_ACTION, limit: 10 }))?.runs ?? []) as RecentRun[] });
  const schedules = useSchedules();
  const input: AwardInput = { entries: state.data?.entries ?? (state.data ? [] : undefined), entriesError: !!state.error, runs: runs.data,
    saved: inventory && new Map(inventory.filter(row => row.kind === 'award').map(row => [String(row.sourceId), Number(row.count)])) };
  const rows = awardRows(input), row = findSchedule(schedules.data, AWARD_COLLECT_ACTION);
  return { rows, ...awardSummary(rows, input), run: liveAwardRun(runs.data), error: state.error as Error | null,
    schedule: schedules.error ? 'Unknown' : !schedules.data ? 'Loading…' : scheduleSlot(row) };
}

/** Operations › Sources: contract awards from sources other than BC Bid, in the same card shape as every other source. */
export function AwardSourcesCard({ inventory, inventoryError = false }: { inventory: readonly any[] | undefined; inventoryError?: boolean }) {
  const { rows, status, last, run, error: stateError, schedule } = useAwardSources(inventory), { collection: canCollect } = useCapabilities(), client = useQueryClient();
  const [busy, setBusy] = useState(''), [error, setError] = useState(''), [message, setMessage] = useState('');
  const collect = async (sourceId: string) => {
    setBusy(sourceId); setError(''); setMessage('');
    try { await host('action', { actionId: AWARD_COLLECT_ACTION, input: { sourceId } }); setMessage('Award collection started. Progress shows on this card; you can leave this page.'); await client.invalidateQueries({ queryKey: RUNS_KEY }); }
    catch (e) { setError(plainError((e as Error).message)); } finally { setBusy(''); }
  };
  const running = !!busy || !!run;
  return <SourceCard id="awards" name="Contract awards" kind="Who won, from CanadaBuys, bids&tenders and local government websites" status={busy ? { tone: 'busy', text: 'Starting' } : status}
    savedLabel="Saved awards" saved={inventoryError ? 'Unknown' : !inventory ? 'Loading…' : <>{count(rows.reduce((sum, row) => sum + (row.saved ?? 0), 0))}<small><PluginLink to="/contract-awards">Open awards</PluginLink></small></>}
    last={last} schedule={schedule}
    action={canCollect && <Btn variant="secondary" disabled={running} onClick={() => void collect('all')}>{busy === 'all' ? 'Starting…' : 'Collect now'}</Btn>}
    options={canCollect && <ScheduleControl actionId={AWARD_COLLECT_ACTION} title="Contract awards schedule" input={ALL_AWARDS_INPUT} defaultHours={168}
      matches={row => row.body?.input?.sourceId === 'all'} describe={row => AWARD_SOURCES.some(source => source.id === row.body?.input?.sourceId) ? 'one award source' : 'a different input'} />}
    how={<div className="pc-source-how"><p className="procurement-coverage">CanadaBuys: the official award-notice and contract-history files for this fiscal year, keeping awards delivered in BC or with a BC buyer or supplier. bids&tenders: each portal’s awarded notices. Local governments: the three regional districts that publish results. BC Bid awards are collected on the BC Bid card. Saved awards are never deleted.</p></div>}>
    {stateError && <p role="alert">Award collection state could not be read: {stateError.message}</p>}
    {error && <p role="alert">{error}</p>}{message && <p role="status">{message}</p>}
    <PortalTable rows={rows} noun="source" savedLabel="Saved awards" known={!stateError} countsError={inventoryError} disabled={running}
      starting={row => busy === row.id} onCollect={canCollect ? row => void collect(row.id) : undefined} />
  </SourceCard>;
}
