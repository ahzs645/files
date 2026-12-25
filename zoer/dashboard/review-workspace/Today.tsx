import { useEffect, useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Btn } from '@zoer/plugin-ui/controls';
import { host } from '../bridge';
import { sourceName } from '../procurement/display';
import { readProcurementState } from '../procurement/state-client';
import { useSchedules } from '../procurement/ScheduleControl';
import { findSchedule, scheduleKind, scheduleState } from '../procurement/schedule-state';
import { REVIEW_KEY } from './actions';
import { Panel } from '../ui/Panel';
import { RouteLink } from '../ui/RouteLink';
import { OpportunityRow } from './OpportunityRow';
import { deadlineBlock } from './deadline-text';
import { reviewScopeHref } from './queue';
import { count, plural, runStateText, scheduleStateText, when } from '../format';
import { AGENDA_DAYS, closingWithin, readClosingCalendar } from './home-data';
import { LAST_VISIT_KEY, QUIET_DAYS, nextVisit, quietPursuits, readClosingSoon, readNewSince, runsSince, visitSeen, type RunRow, type VisitMarker } from './today-data';

const SHOW = 5;
/** "New since your last visit": how many "Show more" adds, and the most one read lists. */
const NEW_STEP = 15, NEW_MAX = 100;
/** Agenda rows shown for a day at first, and how many "Show more" adds (the reader allows 100 per read). */
const DAY_ROWS = 8, DAY_STEP = 12, DAY_MAX = 80;
/** A chosen day with fewer opportunities left than this is followed by the next day that has any. */
const FEW = 5;
const at = (ms: number) => when(ms);

// The last-visit rule (today-data.ts `nextVisit`): reloads within a visit keep the same window; the window advances
// only when a new visit starts (30 minutes unseen) or on "Mark as seen". Read once per page load, then kept "seen".
let session: VisitMarker | undefined;
const store = (marker: VisitMarker) => { try { localStorage.setItem(LAST_VISIT_KEY, JSON.stringify(marker)); } catch { /* Storage blocked: this page only. */ } };
function useVisit() {
  const [visit, setVisit] = useState(() => {
    if (!session) {
      let stored: string | null = null;
      try { stored = localStorage.getItem(LAST_VISIT_KEY); } catch { /* Storage blocked: every load is a first visit. */ }
      session = nextVisit(stored, Date.now()); store(session);
    }
    return session;
  });
  useEffect(() => {
    // Seen while visible: keeps a long stay one visit, so a reload after it does not empty the list.
    const touch = () => { if (session && document.visibilityState === 'visible') { session = visitSeen(session, Date.now()); store(session); } };
    const timer = window.setInterval(touch, 60_000);
    document.addEventListener('visibilitychange', touch);
    return () => { window.clearInterval(timer); document.removeEventListener('visibilitychange', touch); };
  }, []);
  const markSeen = () => { const now = Date.now(); session = { since: now, seen: now, first: false }; store(session); setVisit(session); };
  return [visit, markSeen] as const;
}

const Failed = ({ what, error, retry }: { what: string; error: Error | null; retry: () => unknown }) => <p className="rw-error" role="alert">Could not load {what}: {error?.message ?? 'no result'}. Not shown as zero. <button type="button" onClick={() => void retry()}>Retry</button></p>;

const useRuns = (asOf: number) => useQuery({ queryKey: [...REVIEW_KEY, 'home', 'today-runs', asOf], queryFn: async () => { const s = await host('state', { summary: true }); return { runs: (s?.runs ?? []) as RunRow[], truncated: s?.runsTruncated === true }; }, refetchInterval: 60_000 });
/** Pursuits the person is still working (not Closed): ranked first on the agenda. */
const usePursuits = () => useQuery({ queryKey: ['catalog', 'procurement-state'], queryFn: readProcurementState });

const noon = (date: string) => new Date(`${date}T12:00:00Z`);
const dayPart = (date: string, options: Intl.DateTimeFormatOptions) => noon(date).toLocaleDateString('en-US', { timeZone: 'UTC', ...options });
/** "Today", "Tomorrow" or the weekday, for the strip and the day heading. */
const dayName = (index: number, date: string, long = false) => index === 0 ? 'Today' : index === 1 ? 'Tomorrow' : dayPart(date, { weekday: long ? 'long' : 'short' });

type AgendaDay = { date: string; count: number };
/**
 * One day of the agenda: its heading and its opportunities, pursued and shortlisted first, then by closing time.
 * `more` lets the reader lengthen the list (the chosen day); a day shown only as "what comes next" stays short.
 */
function DayGroup({ source, asOf, day, index, pursuedIds, ready, rows: initial, more, listHref, onPick }: { source: string; asOf: number; day: AgendaDay; index: number; pursuedIds: string[]; ready: boolean; rows: number; more: boolean; listHref: string; /** Chooses this day (the follow-on day's way to its full list). */ onPick: () => void }) {
  const [limit, setLimit] = useState(initial);
  const rows = useQuery({
    queryKey: [...REVIEW_KEY, 'home', 'closing-day', source, asOf, day.date, limit, pursuedIds], enabled: ready && day.count > 0,
    queryFn: () => readClosingSoon(source, asOf, pursuedIds, index, index, limit), refetchInterval: 60_000, placeholderData: keepPreviousData,
  });
  const shown = rows.data?.rows.length ?? 0, total = rows.data?.total ?? day.count;
  // Many sources give a closing date and no time: a column of "Date only" says nothing, so the day says it once.
  const timed = (rows.data?.rows ?? []).some(row => deadlineBlock(row.closing, asOf).time !== '');
  return <section className="rw-agenda-group" aria-label={`${dayName(index, day.date, true)}, ${dayPart(day.date, { month: 'long', day: 'numeric' })}`}>
    <div className="rw-agenda-day">
      <h3><span>{dayName(index, day.date, true)}</span><small>{dayPart(day.date, index < 2 ? { weekday: 'long', month: 'long', day: 'numeric' } : { month: 'long', day: 'numeric' })}</small></h3>
      <span className="rw-agenda-count">{count(day.count)} closing{rows.data && shown > 0 && !timed ? ' · closing times not given' : ''}</span>
    </div>
    {day.count === 0 ? <p className="rw-muted rw-agenda-empty">No open opportunity closes on this day.</p>
      : rows.isPending ? <p className="rw-muted" role="status">Loading…</p> : rows.isError ? <Failed what="opportunities" error={rows.error} retry={rows.refetch} /> : <>
        <ul className="rw-opps" data-busy={rows.isPlaceholderData || undefined}>{rows.data.rows.map(row => <OpportunityRow key={row.id} row={row} asOf={asOf} lead={timed ? 'time' : 'none'} source={source ? 'none' : 'chip'} />)}</ul>
        {total > shown && <div className="rw-agenda-more">
          <span className="rw-muted">Showing {count(shown)} of {count(total)}</span>
          {!more ? <Btn size="sm" variant="ghost" onClick={onPick}>Show {dayName(index, day.date, true)}</Btn> : limit < DAY_MAX ? <Btn size="sm" variant="ghost" disabled={rows.isFetching} onClick={() => setLimit(value => Math.min(DAY_MAX, value + DAY_STEP))}>Show more</Btn> : <RouteLink to={listHref} className="rw-drill">Open the full list →</RouteLink>}
        </div>}
      </>}
  </section>;
}

/**
 * Closing soon: the next two weeks as a strip of days, each with how many open opportunities close on it, and the
 * chosen day's opportunities below. The first day with anything closing is chosen until the person picks another;
 * when that day is nearly done (fewer than FEW left), the next day with anything closing follows it.
 */
export function ClosingAgenda({ source, asOf }: { source: string; asOf: number }) {
  const state = usePursuits();
  const pursuedIds = (state.data?.pursuits ?? []).filter(item => item.stage !== 'Closed').map(item => item.recordId);
  const calendar = useQuery({ queryKey: [...REVIEW_KEY, 'home', 'closing-calendar', source, asOf], queryFn: () => readClosingCalendar(source, asOf), refetchInterval: 60_000 });
  const [picked, setPicked] = useState<string | null>(null);
  const days = calendar.data?.days ?? [], peak = Math.max(1, ...days.map(day => day.count));
  const selected = (picked && days.some(day => day.date === picked) ? picked : null) ?? days.find(day => day.count > 0)?.date ?? days[0]?.date ?? null;
  const index = days.findIndex(day => day.date === selected), day = index >= 0 ? days[index] : null;
  const nextIndex = day && day.count < FEW ? days.findIndex((item, i) => i > index && item.count > 0) : -1;
  const listHref = reviewScopeHref({ source: source || undefined, open: true }) + closingWithin(asOf);
  const group = (i: number, rows: number, more: boolean) => <DayGroup key={`${days[i].date}:${more}`} source={source} asOf={asOf} day={days[i]} index={i} pursuedIds={pursuedIds} ready={!state.isPending} rows={rows} more={more} listHref={listHref} onPick={() => setPicked(days[i].date)} />;

  return <section className="rw-panel rw-agenda" aria-labelledby="rw-agenda-title">
    <header className="rw-agenda-head">
      <div>
        <h2 id="rw-agenda-title">Closing soon</h2>
        <p>{calendar.data ? `${plural(calendar.data.total, 'open opportunity closes', 'open opportunities close')} in the next ${AGENDA_DAYS} days${source ? '' : ', all sources'}.` : 'Open opportunities by closing day.'}</p>
      </div>
      <RouteLink to={listHref} className="rw-drill">Open these as a list →</RouteLink>
    </header>
    {calendar.isPending ? <p className="rw-muted" role="status">Loading closing dates…</p> : calendar.isError ? <Failed what="closing dates" error={calendar.error} retry={calendar.refetch} /> : <>
      <div className="rw-cal" role="group" aria-label="Closing day">{days.map((item, i) => <button key={item.date} type="button" className="rw-cal-day" aria-pressed={item.date === selected} data-empty={item.count === 0 || undefined}
        aria-label={`${dayName(i, item.date, true)}, ${dayPart(item.date, { month: 'long', day: 'numeric' })}: ${plural(item.count, 'opportunity closes', 'opportunities close')}`} onClick={() => setPicked(item.date)}>
        <span className="rw-cal-name">{i === 0 ? 'Today' : dayPart(item.date, { weekday: 'short' })}</span>
        <span className="rw-cal-date">{dayPart(item.date, i === 0 || item.date.endsWith('-01') ? { month: 'short', day: 'numeric' } : { day: 'numeric' })}</span>
        <span className="rw-cal-bar" aria-hidden="true"><span style={{ height: item.count ? `${Math.max(12, Math.round(item.count / peak * 100))}%` : 0 }} /></span>
        <span className="rw-cal-count">{count(item.count)}</span>
      </button>)}</div>
      {day && group(index, DAY_ROWS, true)}
      {nextIndex >= 0 && group(nextIndex, DAY_ROWS - (day?.count ?? 0), false)}
    </>}
  </section>;
}

/** New since the last visit: notices first saved by collection runs after it (hosts that collect only). */
export function NewSince({ source, asOf }: { source: string; asOf: number }) {
  const [visit, markSeen] = useVisit();
  const runs = useRuns(asOf);
  const win = runs.data ? runsSince(runs.data.runs, visit.since, runs.data.truncated) : null;
  // One source at a time and a longer list, in place: Browse has no "first saved since" filter to link to.
  const [only, setOnly] = useState(''), [limit, setLimit] = useState(SHOW);
  useEffect(() => { setOnly(''); setLimit(SHOW); }, [source, visit]);
  const fresh = useQuery({ queryKey: [...REVIEW_KEY, 'home', 'today-new', source, asOf, win?.ids, only, limit], enabled: !!win, queryFn: () => readNewSince(source, win!.ids, asOf, only, limit), refetchInterval: 60_000, placeholderData: keepPreviousData });
  const sinceText = win?.narrowed ? `since ${at(win.from)}` : visit.first ? 'in the last 24 hours' : `since ${at(visit.since)}`;
  return <Panel title="New since your last visit" className="rw-new" note={<>{fresh.data ? <><b className="rw-panel-count">{count(fresh.data.total)}</b> first saved {sinceText}.</> : <>First saved {sinceText}.</>}{fresh.data && fresh.data.total > 0 && <> <button type="button" className="rw-today-seen" onClick={markSeen}>Mark as seen</button></>}</>}>
    {runs.isError ? <Failed what="run history" error={runs.error} retry={runs.refetch} /> : !win || fresh.isPending ? <p className="rw-muted" role="status">Loading…</p> : fresh.isError ? <Failed what="new notices" error={fresh.error} retry={fresh.refetch} /> :
      win.ids.length === 0 ? <p className="rw-muted">No collection ran {sinceText}, so nothing new was saved.</p> : fresh.data.total === 0 ? <p className="rw-muted">{plural(win.ids.length, 'collection run')} {sinceText}; no notice was new.</p> : <>
        {fresh.data.openBySource.length === 0 ? <p className="rw-muted">None of them is still open.</p> : <>
          {fresh.data.openBySource.length > 1 && <ul className="rw-today-sources" aria-label="Show one source">{fresh.data.openBySource.map(row => <li key={row.sourceId}><button type="button" className="rw-chip" aria-pressed={only === row.sourceId} onClick={() => { setOnly(only === row.sourceId ? '' : row.sourceId); setLimit(SHOW); }}><b>{count(row.count)}</b> {sourceName(row.sourceId)}</button></li>)}</ul>}
          <ul className="rw-opps rw-opps-compact" data-busy={fresh.isPlaceholderData || undefined}>{fresh.data.rows.map(row => <OpportunityRow key={row.id} row={row} asOf={asOf} source={source || fresh.data.openBySource.length < 2 ? 'none' : 'meta'} />)}</ul>
          {fresh.data.openTotal > fresh.data.rows.length && <div className="rw-agenda-more"><span className="rw-muted">Showing {count(fresh.data.rows.length)} of {count(fresh.data.openTotal)} still open</span>
            {limit < NEW_MAX && <Btn size="sm" variant="ghost" disabled={fresh.isFetching} onClick={() => setLimit(value => Math.min(NEW_MAX, value + NEW_STEP))}>Show more</Btn>}</div>}
        </>}
      </>}
    {win?.narrowed && <p className="rw-today-note">Zoer lists only recent runs, so earlier ones are not counted.</p>}
  </Panel>;
}

/** Active pursuits with no update in QUIET_DAYS, longest quiet first; nothing when every pursuit is current. */
export function QuietPursuits({ source, asOf }: { source: string; asOf: number }) {
  const state = usePursuits(), quiet = state.data ? quietPursuits(state.data.pursuits, asOf, source) : [];
  if (!quiet.length) return null;
  return <div className="rw-quiet">
    <h3>{plural(quiet.length, 'pursuit')} quiet for {QUIET_DAYS}+ days</h3>
    <ul className="rw-list">{quiet.slice(0, SHOW).map(item => <li key={item.recordId}>
      <RouteLink to={`/pursuits?notice=${encodeURIComponent(item.recordId)}`} className="rw-item-title">{item.title || item.recordId}</RouteLink>
      <span className="rw-item-meta">{[item.stage, item.idleDays === null ? 'last update unknown' : `no update for ${plural(item.idleDays, 'day')}`].join(' · ')}</span>
    </li>)}</ul>
    {quiet.length > SHOW && <p className="rw-today-note">and {count(quiet.length - SHOW)} more on the board.</p>}
  </div>;
}

/** Whether the alert schedule ran (hosts that collect only). When Zoer turned it off, the badge opens Operations › Overview, which says why. */
export function AlertsLine({ asOf }: { asOf: number }) {
  const schedules = useSchedules(), runs = useRuns(asOf);
  const row = findSchedule(schedules.data, 'procurement.alerts'), alerts = scheduleState(row, asOf), kind = row ? scheduleStateText(scheduleKind(row, asOf)) : null;
  const lastCheck = runs.data?.runs.filter(run => run.actionId === 'procurement.alerts').sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  const checkText = !runs.data ? '' : lastCheck ? `Last check ${lastCheck.status === 'succeeded' ? 'succeeded' : lastCheck.status === 'failed' ? 'failed' : String(runStateText(lastCheck.status)).toLowerCase()} ${at(Date.parse(lastCheck.completedAt ?? lastCheck.createdAt))}` : 'No check in recent run history';
  const badge = <span className="pc-status" data-tone={schedules.error ? 'warn' : alerts.tone}>{schedules.isPending ? 'Loading…' : schedules.error ? 'Schedule unknown' : kind === 'Needs review' ? 'Needs review' : alerts.status}</span>;
  return <section className="rw-alerts-line" aria-label="Alerts">
    <span className="rw-alerts-title"><b>Alerts</b> {kind === 'Needs review' ? <RouteLink to="/status" className="rw-today-alert-badge" label="Alert schedule needs review: open Operations › Overview">{badge}</RouteLink> : badge}</span>
    <span className="rw-muted">{[kind === 'Needs review' ? 'Zoer turned the alert schedule off; Operations › Overview says why' : alerts.next, runs.isError ? 'Run history unavailable' : checkText].filter(Boolean).join(' · ')}</span>
    <RouteLink to="/procurement?view=saved" className="rw-drill">Alert settings →</RouteLink>
  </section>;
}
