import { Hint } from '../host-ui';
import { useEffect, useState } from 'react';
import { Btn } from '@zoer/plugin-ui/controls';
import { ModelLine } from '../ai/ModelPicker';
import type { ModelChoice } from '../ai/model';
import { useCapabilities } from '../capabilities';
import { startPipeline } from './actions';
import { Chip } from './decision-parts';
import { coverageGaps, friendly, scopeText, stageName, stageStatus, usageText, when, type StageRunRow } from './notice-queries';
import { label } from './queries';
import { carriedSentence, useRerunNote } from './reviewed-work';
import { TERMINAL, followLaunch, useLaunches } from './stage-launches';

const TRIAGE_LABELS: Record<string, string> = { potentially_relevant: 'Potentially relevant', outside_stated_preferences: 'Outside stated preferences', insufficient_information: 'Insufficient information' };
const STAGE_WORD: Record<string, string> = { neutral: 'Not run', running: 'Running', failed: 'Failed', partial: 'Needs review', ok: 'Current' };
// Purposeful colour (coordinator spec): succeeded = ok, failed = bad, running = info (it's AI output in flight).
const STAGE_TONE: Record<string, string> = { neutral: 'neutral', running: 'info', failed: 'bad', partial: 'warn', ok: 'ok' };

/**
 * What the AI read and when, and the buttons that run it again. Folded once both stages have a current result: it is how
 * the suggestion came about, not something to read on every visit. It opens itself while a stage is missing, running or failed.
 */
export function AiStages({ recordId, runs, loading, error, profileVersionId, triage }: { recordId: string; runs: StageRunRow[]; loading: boolean; error: Error | null; profileVersionId: string | null; triage: any | null }) {
  const [choice, setChoice] = useState<ModelChoice | null>(null), [force, setForce] = useState(false), [starting, setStarting] = useState(''), [problem, setProblem] = useState('');
  const { writes, ai } = useCapabilities(), canRun = writes && ai;
  const mine = useLaunches(recordId), activeLaunch = mine.find(item => !TERMINAL.includes(item.status)), finished = mine.find(item => TERMINAL.includes(item.status));
  const extract = stageStatus(runs, 'extract'), triaged = stageStatus(runs, 'triage');
  const scopeStage = extract.current ? 'extract' : triaged.current ? 'triage' : null, gaps = coverageGaps(extract.current?.coverage);
  const rerun = useRerunNote([recordId], canRun && !!extract.current);
  const launch = async (stage: 'triage' | 'extract') => {
    if (!choice) return;
    setStarting(stage); setProblem('');
    try {
      const run = await startPipeline({ recordIds: [recordId], stage, profileVersionId, ...(force ? { force: true } : {}) }, choice);
      if (!run?.id) throw Error('No run was returned. Check run history before retrying.');
      followLaunch(recordId, run.id, stage);
    } catch (e) { setProblem(friendly(e)); } finally { setStarting(''); }
  };
  const running = !!activeLaunch || runs.some(run => !run.dryRun && (run.status === 'queued' || run.status === 'running'));
  const attention = !loading && (!!error || running || !extract.current || extract.tone === 'failed' || triaged.tone === 'failed' || !!problem || (!!finished && finished.status !== 'succeeded'));
  const [open, setOpen] = useState(false), [touched, setTouched] = useState(false), shown = touched ? open : attention;
  useEffect(() => { if (problem) { setOpen(true); setTouched(true); } }, [problem]);
  const summary = loading ? 'Loading…' : running ? 'Running' : error ? 'Could not be loaded' : (['extract', 'triage'] as const).map(stage => { const status = stage === 'extract' ? extract : triaged, run = status.current ?? status.latest; return `${stage === 'extract' ? 'Requirements' : 'Triage'}: ${STAGE_WORD[status.tone].toLowerCase()}${run && status.tone === 'ok' ? `, ${when(run.finishedAt ?? run.startedAt)}` : ''}`; }).join(' · ');
  return <section className="rw-panel rw-nd-ai" id={`rw-stages-panel-${recordId}`} aria-labelledby={`rw-stages-${recordId}`}>
    <h3 id={`rw-stages-${recordId}`}><button type="button" className="rw-nd-fold" aria-expanded={shown} aria-controls={`rw-stages-body-${recordId}`} onClick={() => { setTouched(true); setOpen(!shown); }}><span>AI stages and evidence</span><span className="rw-note">{summary}</span></button></h3>
    {shown && <div id={`rw-stages-body-${recordId}`} className="rw-nd-ai-body">
    {error ? <p className="rw-error" role="alert">Could not load stage runs: {error.message}</p> : loading ? <p className="rw-muted" role="status">Loading stage runs…</p> :
      <ul className="rw-nd-stages">{(['triage', 'extract'] as const).map(stage => { const status = stageStatus(runs, stage), run = status.current ?? status.latest; return <li key={stage} data-tone={status.tone}>
        <div className="rw-nd-stage-row">
          <strong>{stageName(stage)}</strong>
          <span className="rw-chip" data-tone={STAGE_TONE[status.tone]}><b>{STAGE_WORD[status.tone]}</b></span>
          {/* Model id and token usage stay off the line, in the tooltip. */}
          {run && <Hint content={[run.model && `Model: ${run.model}`, usageText(run.usage)].filter(Boolean).join(' · ') || undefined}><span className="rw-note">{[when(run.finishedAt ?? run.startedAt), run.quality && `quality: ${label(run.quality)}`].filter(Boolean).join(' · ')}</span></Hint>}
        </div>
        {status.tone !== 'ok' && <small className="rw-note">{status.note}</small>}
        {carriedSentence(status.current?.summary) && <small className="rw-note">{carriedSentence(status.current?.summary)}</small>}
      </li>; })}</ul>}
    {canRun && <><ModelLine onChange={setChoice} disabled={!!starting} />
    <div className="rw-nd-run-row">
      <Btn size="sm" variant="secondary" disabled={!choice || !!starting} loading={starting === 'triage'} onClick={() => void launch('triage')}>Triage from notice</Btn>
      <Btn size="sm" variant={choice && !extract.current ? 'primary' : 'secondary'} disabled={!choice || !!starting} loading={starting === 'extract'} aria-describedby={rerun ? `rw-rerun-${recordId}` : undefined} onClick={() => void launch('extract')}>{extract.current ? 'Extract requirements again' : 'Extract requirements'}</Btn>
      {(extract.current || triaged.current) && <label className="rw-check"><input type="checkbox" checked={force} onChange={event => setForce(event.target.checked)} />Run again even if nothing changed</label>}
    </div>
    {rerun && <p id={`rw-rerun-${recordId}`} role={rerun.warn ? 'alert' : undefined} className={rerun.warn ? 'rw-warn' : 'rw-note'}>{rerun.text}</p>}
    <p className="rw-note">Triage reads only the saved notice; extraction also reads every downloaded file, then re-assesses. Neither makes a bid decision.</p></>}
      <p className="rw-nd-scope-line"><strong>Evidence scope</strong> {scopeText(extract.current?.coverage, scopeStage)}{scopeStage === 'triage' ? ' — requirements not yet extracted' : ''}</p>
      {gaps.length > 0 && <details className="rw-nd-disclosure"><summary data-zoer-disclosure="">{gaps.length} file{gaps.length === 1 ? '' : 's'} not processed</summary><ul className="rw-items">{gaps.map((gap, i) => <li key={i}>{gap.name}: {gap.reason}{gap.critical ? ' (may hold requirements)' : ''}</li>)}</ul></details>}
      {triage && <div className="rw-nd-triage">
        <h4 className="rw-subhead">Triage · based on the saved notice only</h4>
        <p><Chip value={triage.classification} text={TRIAGE_LABELS[triage.classification] ?? label(triage.classification)} /> <Chip value={triage.relevance} text={`Relevance: ${label(triage.relevance)}`} />{triage.workCategory ? <span className="rw-note"> · {triage.workCategory}</span> : null}</p>
        {triage.summary && <p className="rw-note">{triage.summary}</p>}
        {Array.isArray(triage.missingInformation) && triage.missingInformation.length > 0 && <><p className="rw-note">Missing information:</p><ul className="rw-items">{triage.missingInformation.map((item: string, i: number) => <li key={i}>{item}</li>)}</ul></>}
      </div>}
    </div>}
    {running && <p role="status" className="pc-running"><span className="pc-spinner" aria-hidden="true" />{activeLaunch ? stageName(activeLaunch.stage) : 'A stage'} is running on the server. You can close this notice; results appear here when it finishes.</p>}
    {!running && finished && finished.status !== 'succeeded' && <p role="alert" className="rw-error">{stageName(finished.stage)} {finished.status.replace(/_/g, ' ')}{finished.error ? `: ${finished.error}` : ''}. Earlier results are kept.</p>}
    {problem && <p role="alert" className="rw-error">{problem}</p>}
  </section>;
}
