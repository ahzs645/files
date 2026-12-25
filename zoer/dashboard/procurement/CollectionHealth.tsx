import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Btn } from '@zoer/plugin-ui/controls';
import { host } from '../bridge';
import { savedFullCheckpoint, useWorkspace } from '../backend';
import { useCapabilities } from '../capabilities';
import { assertDocumentBrowserIdle } from '../document-run';
import { plainError } from '../error-text';
import { StatusBadge, type Tone } from '../host-ui';
import { hostHref, hostSettingsHref } from '../navigation';
import { PluginLink, SettingsLink } from './links';
import { useSchedules } from './ScheduleControl';
import { scheduleLabel, scheduleState } from './schedule-state';
import { amendmentsMayBeMissing, collectionHealth, type CollectionHealth, type CollectionHealthState } from './collection-health';
import { parsePosting, recoveryResult, savedPosting, searchInput, type PostingRef, type SavedPosting } from './missed-posting';

/**
 * BC Bid collection health on Home, Operations › Overview and the BC Bid source page, and its notes on notices. It
 * reads only what those pages already poll: Zoer's schedules (shared query) and the workspace's own run list and
 * `checkpoint:full` (backend.tsx), so it adds no reads of its own. Notice views pass `poll` false: they use the cached
 * schedule list instead of polling it.
 */
export function useCollectionHealth(poll = true): CollectionHealth {
  const schedules = useSchedules(poll), { model, error } = useWorkspace(), checkpoint = savedFullCheckpoint();
  return collectionHealth({ schedules: schedules.data, schedulesError: !!schedules.error, runs: model?.captureRuns, runsError: !model && !!error,
    checkpoint: checkpoint.value ?? undefined, checkpointRead: checkpoint.read });
}

const BADGE: Record<CollectionHealthState, [string, Tone]> = {
  loading: ['Checking…', 'neutral'], unavailable: ['Unknown', 'neutral'], running: ['Running', 'running'], healthy: ['Current', 'success'],
  'no-evidence': ['No evidence', 'neutral'], attention: ['Needs attention', 'warning'],
};
export const RECOVER_PATH = '/scraper?recover=1';

/**
 * The warning itself. `place` decides how much shows: Home only when something is wrong or unknown (nothing when
 * current), Operations and the BC Bid page always. Links go to the existing review and recovery controls; nothing here
 * turns a schedule on.
 */
export function CollectionHealthBanner({ place }: { place: 'home' | 'operations' | 'bc-bid' }) {
  const health = useCollectionHealth(), { writes } = useCapabilities();
  if (health.state === 'loading' || (place === 'home' && health.state === 'healthy')) return null;
  const [badge, tone] = BADGE[health.state], warn = health.state === 'attention';
  const compact = !warn && health.state !== 'no-evidence';
  return <section className="pc-health" data-tone={health.tone} data-compact={compact || undefined} aria-labelledby={`pc-health-${place}`}>
    <div className="pc-health-head">
      {warn && <span className="pc-health-mark" aria-hidden="true">!</span>}
      <h2 id={`pc-health-${place}`}>{health.title}</h2>
      <StatusBadge tone={tone}>{badge}</StatusBadge>
    </div>
    {health.summary && <p className="pc-wrap">{health.summary}</p>}
    {health.problems.length > 0 && <ul className="pc-health-problems">{health.problems.map(problem => <li key={problem.id}>{problem.text}</li>)}</ul>}
    {!compact && <p className="pc-health-coverage pc-wrap"><strong>Saved-file counts:</strong> {health.coverage}</p>}
    {health.reviewRows.length > 0 && <ul className="pc-health-review" aria-label="Schedules to review">{health.reviewRows.map(row => <li key={row.actionId}>
      <span><strong>{scheduleLabel(row)}</strong> · {scheduleState(row).status}</span>
      <SettingsLink section="schedules">Review in Zoer plugin settings</SettingsLink>
    </li>)}</ul>}
    {(warn || health.state === 'no-evidence' || health.state === 'unavailable') && <div className="pc-health-actions">
      {place !== 'operations' && <PluginLink to="/status">Review schedules in Operations › Overview</PluginLink>}
      {place !== 'bc-bid' && <PluginLink to="/scraper">Open Operations › Sources › BC Bid</PluginLink>}
      {writes && <PluginLink to={RECOVER_PATH}>Recover a known missed posting</PluginLink>}
    </div>}
  </section>;
}

/**
 * Beside a BC Bid notice's saved-file count: while discovery is stale or stopped, "all saved" covers only the links
 * saved at the last capture; amendments posted since are not known. Nothing when collection is current.
 */
export function StaleFilesNote({ processUrl }: { processUrl?: string | null }) {
  const health = useCollectionHealth(false), { writes } = useCapabilities();
  if (!amendmentsMayBeMissing(health)) return null;
  return <p className="pc-health-note pc-wrap" role="note">
    <strong>Files may be incomplete.</strong> {health.lastFullAt ? `BC Bid has not been fully collected since ${new Date(health.lastFullAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}` : 'No full BC Bid collection is recorded'}, so
    amendments or a reposted version may not be listed here. Retrying downloads only fetches the links already saved. {processUrl && <><a href={processUrl} target="_blank" rel="noreferrer">Check the current BC Bid page ↗</a>{writes ? ' · ' : ''}</>}
    {writes && <PluginLink to={RECOVER_PATH}>Recover a missed posting</PluginLink>}
  </p>;
}

const TERMINAL = ['succeeded', 'failed', 'cancelled', 'outcome_unknown'];
/**
 * Operations › Sources › BC Bid: recover one posting someone knows about. Not saved: a one-page targeted search with
 * the opportunity number or title words. Saved: capture its page in the collection browser. Both are existing actions,
 * started only by the person; the result is read back by process number.
 */
export function MissedPostingRecovery({ open }: { open: boolean }) {
  const { writes, collection } = useCapabilities(), { model } = useWorkspace(), client = useQueryClient();
  const [text, setText] = useState(''), [keyword, setKeyword] = useState('');
  const [started, setStarted] = useState<{ kind: 'search' | 'capture'; runId: string; ref: PostingRef; before?: SavedPosting } | null>(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const parsed = parsePosting(text), ref = parsed && 'processId' in parsed ? parsed : null;
  const record = useQuery({ queryKey: ['catalog', 'procurement-detail', ref?.recordId ?? ''], enabled: !!ref, queryFn: () => host('catalog.record', { id: ref!.recordId }) });
  const posting = ref && record.data !== undefined ? savedPosting(record.data, ref.processId) : undefined;
  const liveRun = started ? (model?.captureRuns ?? []).find((run: any) => run.id === started.runId) : undefined;
  const finished = !!liveRun && TERMINAL.includes(liveRun.status);
  // The finished run's own output says which page a capture read; the record is read again once.
  const output = useQuery({ queryKey: ['catalog', 'procurement-recovery-run', started?.runId ?? ''], enabled: finished, queryFn: async () => (await host('run', { id: started!.runId }))?.run ?? null, staleTime: Infinity });
  const after = useQuery({ queryKey: ['catalog', 'procurement-recovery-readback', started?.runId ?? ''], enabled: finished, staleTime: Infinity,
    queryFn: async () => savedPosting(await host('catalog.record', { id: started!.ref.recordId }), started!.ref.processId) });
  const result = started && liveRun ? recoveryResult(started.kind, started.ref.processId, { status: liveRun.status, error: liveRun.error, output: output.data?.output }, after.data, started.before) : null;
  const active = (model?.captureRuns ?? []).some((run: any) => !TERMINAL.includes(run.status));
  const browserHref = hostSettingsHref('browsers') ? hostHref('#/browsers') : null;
  const start = async (kind: 'search' | 'capture') => {
    if (!ref) return;
    setBusy(true); setError('');
    try {
      await assertDocumentBrowserIdle(host, 'capture');
      const { run } = await host('action', kind === 'search' ? { actionId: 'scrape.targeted', input: searchInput(keyword) } : { actionId: 'detail.capture', input: {} });
      setStarted({ kind, runId: run.id, ref, before: posting });
      await client.invalidateQueries({ queryKey: ['catalog', 'procurement-workflow-runs'] });
    } catch (e) { setError(plainError((e as Error).message)); } finally { setBusy(false); }
  };
  if (!collection) return null;
  return <section id="bid-recover" className="zoer-history zoer-setup pc-recover" aria-labelledby="bid-recover-title">
    <div><h2 id="bid-recover-title">Recover a missed posting</h2>
      <p>For one posting you know about while full collection is stopped or behind: a new posting, a repost or an amendment. File downloads only fetch links already saved, so this comes first.</p></div>
    <details className="bid-targeted-details" open={open || !!started}><summary data-zoer-disclosure="">Find the posting</summary>
      <label className="bid-targeted-field pc-recover-field"><span>BC Bid address or process number</span>
        <input type="text" inputMode="url" maxLength={300} value={text} placeholder="https://bcbid.gov.bc.ca/page.aspx/en/bpm/process_manage_extranet/…" onChange={event => { setText(event.target.value); setStarted(null); }} /></label>
      {parsed && 'error' in parsed && <p role="alert">{parsed.error}</p>}
      {ref && <div className="pc-recover-state">
        <p><a href={ref.url} target="_blank" rel="noreferrer">Open process {ref.processId} on BC Bid ↗</a></p>
        {record.isPending ? <p role="status">Checking the catalog…</p> : record.isError ? <p role="alert">The catalog could not be read: {plainError((record.error as Error).message)}</p> : posting?.saved
          ? <p><StatusBadge tone="success" variant="dot">Saved</StatusBadge> {[posting.title, posting.opportunityId, posting.buyer].filter(Boolean).join(' · ')} · {posting.savedFiles} of {posting.links} linked files saved{posting.lastSeen ? ` · last seen on BC Bid ${new Date(posting.lastSeen).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}` : ''}</p>
          : <p><StatusBadge tone="warning" variant="dot">Not saved</StatusBadge> No BC Bid notice with process {ref.processId} is in the catalog; full collection has not found it.</p>}
        {posting && !posting.saved && <div className="pc-recover-step">
          <p><strong>Save it with a one-page search.</strong> Enter its opportunity number or distinctive title words. BC Bid’s keyword search is not checked against the results, so the result is read back by process number.</p>
          <div className="pc-recover-row"><input aria-label="Opportunity number or title words" maxLength={200} value={keyword} onChange={event => setKeyword(event.target.value)} />
            {writes && <Btn size="sm" variant="secondary" loading={busy} disabled={busy || active || !keyword.trim()} onClick={() => void start('search')}>Search one page and save</Btn>}</div>
        </div>}
        {posting?.saved && <div className="pc-recover-step">
          <p><strong>Pick up amendments by capturing its page.</strong> Open the address above in the collection browser{browserHref ? <> (<a href={browserHref}>Open the Zoer browser</a>)</> : ''}, complete any browser check, then capture. The capture reads only the page that is open, so it is checked against process {ref.processId}.</p>
          {writes && <Btn size="sm" variant="secondary" loading={busy} disabled={busy || active} onClick={() => void start('capture')}>Capture the open page</Btn>}
        </div>}
        {active && !started && <p role="status">Another BC Bid run is using the collection browser. Recover when it finishes.</p>}
        {started && !finished && <p role="status">{started.kind === 'search' ? 'Searching BC Bid…' : 'Capturing the open page…'} It also shows under Operations › Runs.</p>}
        {result && <p role={result.ok ? 'status' : 'alert'} className="pc-wrap">{result.ok ? '✓ ' : ''}{result.text}{result.ok && <> <PluginLink to={`/procurement?kind=opportunity&notice=${encodeURIComponent(started!.ref.recordId)}`}>Open the notice</PluginLink></>}</p>}
        {error && <p role="alert" className="pc-wrap">{error}</p>}
      </div>}
    </details>
  </section>;
}
