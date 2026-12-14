import { useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Btn } from '@zoer/plugin-ui/controls';
import { host } from '../bridge';
import { plainError } from '../error-text';
import { SCHEDULE_PRESETS, findSchedule, intervalText, parseInterval, scheduleState, stopDiffers, stopMessage, type ScheduleBrowsers, type ScheduleRow } from './schedule-state';

export const SCHEDULES_KEY = ['catalog', 'procurement-schedules'] as const;
type ScheduleRead = { schedules: ScheduleRow[]; browsers?: ScheduleBrowsers };
const readSchedules = async (): Promise<ScheduleRead> => { const result = await host('schedules.read'); return { schedules: result?.schedules ?? [], ...(result?.browsers ? { browsers: result.browsers } : {}) }; };
/** Every schedule of this plugin; one shared read for all controls on a page. `poll` false reads the cached list (at most once a minute) without polling. */
export function useSchedules(poll = true) {
  return useQuery({ queryKey: SCHEDULES_KEY, queryFn: readSchedules, select: data => data.schedules, refetchInterval: poll ? 10_000 : false, ...(poll ? {} : { staleTime: 60_000 }) });
}
/** The plugin's collection and download browsers as newer Zoer reports them with its schedules; undefined on older Zoer. */
export function useScheduleBrowsers(enabled = true) {
  return useQuery({ queryKey: SCHEDULES_KEY, queryFn: readSchedules, enabled, select: data => data.browsers, refetchInterval: 10_000 });
}

/** One-line schedule status (badge + next run), for overview rows and cards. */
export function ScheduleBadge({ row, label }: { row: ScheduleRow | undefined; label?: string }) {
  const state = scheduleState(row);
  return <span className="pc-schedule-line"><span className="pc-status" data-tone={state.tone}>{label ?? state.status}</span>{state.next && <span>{state.next}</span>}</span>;
}

/**
 * Interval schedule for one action with a fixed input: presets (6 h, 12 h, daily, weekly) or custom whole hours,
 * turn on, turn off, next run, last result and, when Zoer stopped it, why in plain words. Without `row`/`onSave` it
 * edits the action's own schedule (one per action: when that runs a different input, `matches` false, saving here
 * replaces it). With them it edits one preset-backed schedule (S6), e.g. one source's collection: `row` is that
 * schedule (null when none is saved) and `onSave` saves it.
 */
export function ScheduleControl({ actionId, input = {}, title, defaultHours = 24, matches = () => true, describe, row, onSave, actions }: {
  actionId: string; input?: Record<string, unknown>; title: string; defaultHours?: number;
  matches?: (row: ScheduleRow) => boolean; describe?: (row: ScheduleRow) => string;
  row?: ScheduleRow | null; onSave?: (enabled: boolean, intervalHours: number) => Promise<unknown>;
  /** More buttons on the schedule's own button row (e.g. "Check alerts now" beside "Turn on again"). */
  actions?: ReactNode;
}) {
  const client = useQueryClient(), schedules = useSchedules();
  const own = row !== undefined, saved = own ? row ?? undefined : findSchedule(schedules.data, actionId);
  const mine = own ? saved : saved && matches(saved) ? saved : undefined, other = !own && saved && !mine ? saved : undefined;
  const initial = mine?.intervalHours ?? defaultHours;
  const [choice, setChoice] = useState<number | 'custom' | null>(null), [custom, setCustom] = useState('');
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [message, setMessage] = useState('');
  const selected = choice ?? (SCHEDULE_PRESETS.some(([hours]) => hours === initial) ? initial : 'custom');
  const customText = custom || String(initial), hours = selected === 'custom' ? parseInterval(customText) : selected;
  const state = scheduleState(mine), changed = !mine?.enabled || hours !== mine.intervalHours;
  const save = async (enabled: boolean) => {
    if (enabled && hours === null) return;
    setBusy(true); setError(''); setMessage('');
    try {
      const intervalHours = enabled ? hours! : mine?.intervalHours ?? defaultHours;
      if (onSave) await onSave(enabled, intervalHours); else await host('schedules.save', { actionId, enabled, intervalHours, input });
      await client.invalidateQueries({ queryKey: SCHEDULES_KEY });
      setMessage(enabled ? `${title}: ${intervalText(hours!).toLowerCase()}.` : `${title} turned off.`); setChoice(null); setCustom('');
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  const id = `pc-schedule-${actionId.replace(/\W/g, '-')}-${String(input.sourceId ?? mine?.presetId ?? 'own')}`;
  return <div className="pc-schedule" role="group" aria-labelledby={`${id}-title`}>
    <div className="pc-schedule-head">
      <strong id={`${id}-title`}>{title}</strong>
      {schedules.isPending ? <span className="pc-status">Loading…</span> : schedules.error ? <span className="pc-status" data-tone="warn">Schedule unknown</span> : <span className="pc-status" data-tone={state.tone}>{state.status}</span>}
    </div>
    {schedules.error && <p role="alert">Schedules could not be read: {(schedules.error as Error).message}</p>}
    {(state.next || state.last) && <p className="pc-schedule-meta">{[state.next, state.last].filter(Boolean).join(' · ')}</p>}
    {other && <p className="pc-schedule-note">Zoer keeps one schedule per action. It is set to {describe ? describe(other) : 'a different input'} · {scheduleState(other).status}. Turning this on replaces that schedule.</p>}
    {state.retrying && <p className="pc-schedule-note">{state.retrying}{state.error ? ` ${plainError(state.error)}` : ''}</p>}
    {state.stopped && <div className="pc-schedule-stopped" role="alert"><p>{state.stopped}</p>{stopDiffers(state.error) && <p className="pc-schedule-meta">Zoer’s message: “{stopMessage(state.error)}”</p>}</div>}
    <fieldset className="pc-presets" disabled={busy}>
      <legend>Repeat</legend>
      {SCHEDULE_PRESETS.map(([value, text]) => <button key={value} type="button" aria-pressed={selected === value} onClick={() => setChoice(value)}>{text}</button>)}
      <button type="button" aria-pressed={selected === 'custom'} onClick={() => setChoice('custom')}>Custom</button>
      {selected === 'custom' && <label className="pc-presets-custom"><span>Every</span><input aria-label={`${title} interval in hours`} inputMode="numeric" type="number" min={1} max={720} step={1} value={customText} onChange={e => setCustom(e.target.value)} /><span>hours</span></label>}
    </fieldset>
    {selected === 'custom' && hours === null && <p className="pc-schedule-note" role="alert">Use whole hours from 1 to 720 (30 days).</p>}
    <div className="procurement-actions">
      <Btn size="sm" variant={schedules.isPending || schedules.error || hours === null || !changed ? 'secondary' : 'primary'} disabled={busy || schedules.isPending || !!schedules.error || hours === null || !changed} onClick={() => void save(true)}>{busy ? 'Saving…' : mine?.enabled ? 'Save interval' : state.stopped ? 'Turn on again' : 'Turn on'}</Btn>
      {mine?.enabled && <Btn size="sm" variant="secondary" disabled={busy} onClick={() => void save(false)}>Turn off</Btn>}
      {actions}
    </div>
    {error && <p role="alert">{error}</p>}{message && <p role="status" className="pc-schedule-meta">{message}</p>}
  </div>;
}
