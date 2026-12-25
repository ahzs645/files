import { useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { History } from 'lucide-react';
import { Btn } from '@zoer/plugin-ui/controls';
import { AiStages } from './AiStages';
import { focusSection } from './decision-parts';
import type { DecisionPursuit } from './decision-pursuit';
import { DecisionPanel } from './DecisionPanel';
import { Judgements } from './Judgements';
import { noticeKey, readChanges, readConflicts, readDecisions, readStageRuns, readTriageOutput, stageStatus, type NoticeTabId } from './notice-queries';
import { useActiveProfile } from './profile-context';
import { label, readCurrentAssessments } from './queries';
import { SuggestionCard } from './SuggestionCard';
import { TaskPanel } from './TaskPanel';
import './review.css';
import './notice-polish.css';

/**
 * The Decision tab. Order follows use: what changed, your decision (its form opens in place), then the notice itself
 * (`children`: facts and key terms), the AI suggestion, how the AI got there, your judgements and tasks. The suggestion,
 * the decision and the pursuit stage stay separate and are never merged.
 *
 * `pursuit`: the notice's pursuit, null when it is not in Pursuits, undefined while Pursuits can't be read (the decision
 * form then offers no pursuit change). `sourceId` is needed to add the notice to Pursuits.
 */
export function DecisionHeader({ recordId, sourceId, pursuit, onTab, children }: { recordId: string; sourceId: string; pursuit: DecisionPursuit | undefined; onTab(tab: NoticeTabId): void; children?: ReactNode }) {
  const profile = useActiveProfile(), { profileVersionId, active, loading } = profile;
  const runs = useQuery({ queryKey: noticeKey(recordId, 'runs'), queryFn: () => readStageRuns(recordId), refetchInterval: query => (query.state.data ?? []).some(run => run.status === 'queued' || run.status === 'running') ? 5000 : false });
  const assessment = useQuery({ queryKey: noticeKey(recordId, 'assessment', profileVersionId), enabled: !loading, queryFn: async () => (await readCurrentAssessments([recordId], profileVersionId)).get(recordId) ?? null });
  const triage = useQuery({ queryKey: noticeKey(recordId, 'triage'), queryFn: () => readTriageOutput(recordId) });
  const decisions = useQuery({ queryKey: noticeKey(recordId, 'decisions'), queryFn: () => readDecisions(recordId) });
  const changes = useQuery({ queryKey: noticeKey(recordId, 'changes'), queryFn: () => readChanges(recordId) });
  const extract = runs.data ? stageStatus(runs.data, 'extract') : null;
  const conflicts = useQuery({ queryKey: noticeKey(recordId, 'conflicts', extract?.current?.id), enabled: !!extract?.current, queryFn: () => readConflicts(recordId, extract!.current!.id) });
  const [taskPreset, setTaskPreset] = useState<{ kind: string; title: string } | null>(null), [deciding, setDeciding] = useState(false);
  const a = assessment.data ?? null, latest = decisions.data?.[0] ?? null;
  const unacknowledged = (changes.data ?? []).filter(change => !change.acknowledgedAt).length;
  const stale = a?.freshness === 'stale' || !!latest?.needsReconfirmation || unacknowledged > 0;
  const nextStep = (kind: string, title: string) => { setTaskPreset({ kind, title }); setTimeout(() => focusSection(`rw-tasks-${recordId}`), 0); };
  const showSuggestion = () => { const card = document.getElementById(`rw-suggestion-${recordId}`); card?.scrollIntoView({ block: 'start', behavior: 'smooth' }); card?.focus({ preventScroll: true }); };
  return <div className="rw-nd">
    {stale && <div className="rw-nd-alert rw-nd-alert-row" data-tone="stale" role="note">
      <History aria-hidden="true" className="rw-nd-alert-icon" />
      <span className="rw-nd-alert-text"><strong>{latest?.needsReconfirmation ? 'Evidence changed; reconfirm this decision' : latest ? 'Evidence changed since your decision' : a?.freshness === 'stale' ? 'Evidence changed; this assessment is out of date' : 'Evidence changed'}</strong>{' '}
        <span className="rw-note">{[a?.freshness === 'stale' ? 'assessment predates the latest change' : '', unacknowledged ? `${unacknowledged} unacknowledged change${unacknowledged === 1 ? '' : 's'}` : '', latest?.needsReconfirmation ? `last decision (${label(latest.decision)}) needs reconfirmation${latest.staleReason ? `: ${latest.staleReason.replace(/_/g, ' ')}` : ''}` : ''].filter(Boolean).join(' · ')}</span>
      </span>
      <Btn size="sm" variant="secondary" className="rw-nd-alert-action" onClick={() => onTab('changes')}>Review changes</Btn>
    </div>}
    {(conflicts.data ?? 0) > 0 && <div className="rw-nd-alert rw-nd-alert-row" data-tone="warning" role="note"><strong>{conflicts.data} conflicting source statement{conflicts.data === 1 ? '' : 's'}</strong><span className="rw-nd-alert-text rw-note">Conflicts stay visible until the source resolves them; a working assumption does not.</span><Btn size="sm" variant="secondary" className="rw-nd-alert-action" onClick={() => onTab('requirements')}>Inspect requirements</Btn></div>}

    <DecisionPanel recordId={recordId} sourceId={sourceId} assessment={a} decisions={decisions.data ?? []} pursuit={pursuit} loading={decisions.isPending || assessment.isPending} open={deciding} onOpen={setDeciding} onWhy={showSuggestion} />
    {children}
    <SuggestionCard recordId={recordId} assessment={a} pending={assessment.isPending && !loading} error={assessment.error as Error | null} profile={profile} onTab={onTab} onDecide={() => deciding ? focusSection(`rw-decide-form-${recordId}`) : setDeciding(true)} onNextStep={nextStep} />
    <AiStages recordId={recordId} runs={runs.data ?? []} loading={runs.isPending} error={runs.error as Error | null} profileVersionId={profileVersionId} triage={triage.data ?? null} />
    {profileVersionId && <Judgements recordId={recordId} profileVersionId={profileVersionId} profileName={active ? `${active.name} v${active.version}` : ''} />}
    <TaskPanel recordId={recordId} preset={taskPreset} onPresetUsed={() => setTaskPreset(null)} />
  </div>;
}
