import type { ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { host } from './bridge';
import { runSummary } from './BatchHistory';
import { plainError } from './error-text';
import { isActiveRun, plural, runStateText, when } from './format';
import { StatusBadge } from './host-ui';
import { SettingsLink } from './procurement/links';
import { ScheduleBadge, useSchedules } from './procurement/ScheduleControl';
import { findSchedule } from './procurement/schedule-state';
import { PORTAL_DOWNLOAD_ACTION } from './research-retry';
import { useDownloadRuns, useRunFileStats } from './use-download-runs';

type PortalOutput = { completed: number; failed: number; remaining: number; deferred: number; deferredByReason?: Record<string, number>;
  discovery?: { sources: number; requests: number; monthRequests: number; monthLimit: number } };
const reasonLabels: Record<string, string> = {
  'outside-window': 'Outside the download window',
  blocked: 'Source asked Zoer to wait',
  unreadable: 'Crawler rules could not be read',
  disallowed: 'Blocked by the site’s crawler rules',
};

export function PortalDownloadStatus({ latestTransfer, progress }: {
  latestTransfer?: Parameters<typeof runSummary>[0]; progress?: ReactNode;
}) {
  const schedules = useSchedules();
  const schedule = findSchedule(schedules.data, PORTAL_DOWNLOAD_ACTION);
  const runs = useDownloadRuns(true, PORTAL_DOWNLOAD_ACTION);
  const portalRuns = [...runs.values()].filter(run => run.actionId === PORTAL_DOWNLOAD_ACTION && !Array.isArray(run.input?.verifyDocumentIds))
    .sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? ''));
  const activeRun = portalRuns.find(run => isActiveRun(run.status));
  const latest = activeRun ?? portalRuns[0];
  const runId = latest?.id ?? schedule?.lastRunId;
  const run = useQuery({ queryKey: ['procurement', 'portal-run', runId], enabled: !!runId, retry: false,
    queryFn: async () => (await host('run', { id: runId }))?.run as (typeof latest & { output?: PortalOutput; completedAt?: string }) | undefined,
    refetchInterval: query => isActiveRun(query.state.data?.status) ? 10_000 : false });
  const current = run.data ?? latest;
  const output = run.data?.output;
  const active = isActiveRun(current?.status);
  const label = active && current?.cancelRequestedAt ? 'Stopping'
    : current?.paused ? 'Paused for update' : current?.status === 'retry_scheduled' ? 'Waiting to retry'
    : current?.status === 'waiting_for_event' ? 'Waiting'
    : current?.status === 'succeeded' && output && output.failed > 0 ? 'Partly failed'
    : current ? runStateText(current.status) : run.isError ? 'Run unavailable' : runId ? 'Checking run…' : 'No runs yet';
  const attention = ['Partly failed', 'Waiting to retry', 'Waiting for you', 'Paused for update', 'Interrupted'].includes(label);
  const tone = label === 'Done' ? 'success' : label === 'Failed' ? 'error' : attention ? 'warning' : active ? 'running' : 'neutral';
  const fileStats = useRunFileStats(latestTransfer?.id ? [latestTransfer.id] : [], active);
  const deferred = Object.entries(output?.deferredByReason ?? {}).filter(([reason, count]) => !!reasonLabels[reason] && count > 0);
  const unclassified = (output?.deferred ?? 0) - deferred.reduce((sum, [, count]) => sum + count, 0);
  return <section className="doc-card" aria-label="Public portal downloads">
    <header className="doc-card-head">
      <div><h2>Public portal downloads</h2><p className="research-note">Find public issuer files and save them in Zoer.</p></div>
      <p className="doc-card-schedule pc-wrap"><span>Portal schedule</span>
        {schedules.isSuccess ? <ScheduleBadge row={schedule} /> : schedules.isError ? 'Schedule unavailable' : 'Checking schedule…'}
        <SettingsLink section="schedules">Manage portal schedule</SettingsLink>
      </p>
    </header>
    <p className="pc-run-line pc-wrap"><span>{active ? 'Current run' : 'Latest check'}</span> <StatusBadge tone={tone}>{label}</StatusBadge>
      {run.data?.completedAt && <span>{when(run.data.completedAt)}</span>}
      {output && <span>{[
        output.completed > 0 ? `${plural(output.completed, 'file')} processed` : output.failed ? '' : 'No files ready',
        output.failed > 0 ? `${plural(output.failed, 'file')} failed` : '',
        output.remaining > 0 ? `${plural(output.remaining, 'file')} ready for the next batch` : '',
      ].filter(Boolean).join(' · ')}</span>}
    </p>
    {current?.error && <p className="pc-run-detail pc-wrap">{plainError(current.error)}</p>}
    {!!output?.deferred && <div className="pc-run-detail pc-wrap">
      <p>{plural(output.deferred, 'file')} deferred. Zoer rechecks them on later runs.</p>
      {deferred.length > 0 && <ul>{deferred.map(([reason, count]) => <li key={reason}>{reasonLabels[reason]} · {count}</li>)}
        {unclassified > 0 && <li>Other deferrals · {unclassified}</li>}</ul>}
      {deferred.length === 0 && <p className="research-note">This run recorded the total only.</p>}
    </div>}
    {output?.discovery && <p className="research-note">Firecrawl · {plural(output.discovery.sources, 'issuer page')} · {output.discovery.monthRequests.toLocaleString()} of {output.discovery.monthLimit.toLocaleString()} monthly requests used</p>}
    {latestTransfer && !active && <p className="pc-run-line pc-wrap"><span>Last transfer</span><span>{runSummary(latestTransfer, fileStats.data?.get(latestTransfer.id), false)}{latestTransfer.updated_at ? ` · ${when(latestTransfer.updated_at)}` : ''}</span></p>}
    {active && progress}
  </section>;
}
