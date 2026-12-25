import { useEffect, useState } from 'react';
import { Select } from '@zoer/plugin-ui/database';
import { ModelPicker } from './ai/ModelPicker';
import { modelRun, type ModelChoice } from './ai/model';
import { isAiRun, isPipelineRun } from './ai/runs';
import { PipelineResults } from './ai/PipelineResults';
import { Button } from '../../apps/dashboard/src/components/ui/Button';
import { BatchProgress } from './BatchProgress';
import { BatchHistory, useCatalogState } from './BatchHistory';
import { RecordPicker } from './RecordPicker';
import { useWorkspace } from './backend';
import { host } from './bridge';
import { navigatePlugin, pluginHref, usePluginQuery } from './navigation';
import { onlyOption } from './review-prompt';
import { useCapabilities } from './capabilities';
import { NoticeView } from './procurement/NoticeView';
import { useReviewEstimate } from './ai/estimate';
import { rememberReviewModel } from './review-workspace/review-model-memory';
import { PromptEditor, type ReviewRunner } from './PromptEditor';
import { ReviewResults, RunResults } from './ReviewResults';
import { ReviewAnalysis } from './ReviewAnalysis';

const RUNS = '/runs?kind=reviews';

function Choice({ label, value, options, onChange }: { label: string; value: string; options: { id: string; name: string }[]; onChange: (v: string) => void }) {
  return <label className="research-label"><span>{label}</span><Select searchable aria-label={label} value={value} onChange={e => onChange(e.target.value)}><option value="">Choose…</option>{options.map(o => <option key={o.id} value={o.id}>{o.name}</option>)}</Select></label>;
}

export function AiReview() {
  const { model } = useWorkspace();
  const [error, setError] = useState(''), [message, setMessage] = useState(''), [busy, setBusy] = useState(false);
  const [selection, setSelection] = useState<Set<string>>(new Set());
  const [recordId, setRecordId] = usePluginQuery('record');
  const [state, refresh] = useCatalogState(setError);
  const [reviewModel, setReviewModel] = useState<ModelChoice | null>(null);
  const { writes, collection } = useCapabilities();
  const modelId = reviewModel?.modelProfileId ?? '';
  const [promptId, setPromptId] = useState(''), [editing, setEditing] = useState<'' | 'new' | 'edit'>('');
  // A select with exactly one choice starts on it (the host's computer picker keeps its own state).
  useEffect(() => { const only = onlyOption(state.prompts, promptId); if (only !== promptId) setPromptId(only); }, [state.prompts, promptId]);
  const [view, setView] = usePluginQuery('view');
  // From Analysis: load chosen notices into the record picker, ready to review.
  const selectFromAnalysis = (ids: string[]) => { setSelection(new Set(ids.slice(0, 50))); setView(''); setMessage(`Selected ${Math.min(50, ids.length)} opportunities from AI results. Choose a prompt and model, then review.`); };
  const [documents, setDocuments] = useState(true), [force, setForce] = useState(false);
  const run = async (fn: () => Promise<void>) => { setBusy(true); setError(''); setMessage(''); try { await fn(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); } };
  const target = reviewModel && modelRun('records.review', reviewModel);
  const runner: ReviewRunner = target && { actionId: target.actionId, extra: target.input, modelProfileId: target.modelProfileId };
  const review = () => run(async () => {
    if (!model) throw new Error('Wait for the saved catalog to load.');
    await host('action', { actionId: runner!.actionId, input: { recordIds: [...selection], force, promptId, includeDocuments: documents, ...runner!.extra }, modelProfileId: modelId });
    rememberReviewModel(reviewModel!);
    setMessage('Review started. It is listed below; you can leave this page.'); await refresh();
  });
  const estimate = useReviewEstimate([...selection], documents);
  const prompt = state.prompts.find((p: any) => p.id === promptId);
  const latest = state.batches[0], revision = `${promptId}:${prompt?.version}:${latest?.id}:${latest?.completed}:${latest?.status}`;
  const reviewBlocker = busy ? 'Starting review…' : !selection.size ? 'Select at least one opportunity to review.' : !promptId ? (state.prompts.length ? 'Choose a review prompt above.' : 'Create a review prompt with New.') : !modelId ? 'Choose a computer and an available review model.' : '';
  return <section className="research">
    {/* The section tabs name this page (Operations › AI reviews), so it has no heading of its own. */}
    {/* Only AI review runs: a document download in progress belongs to Operations › Downloads, not to AI results. */}
    <BatchProgress batches={state.batches.filter((batch: any) => batch.kind !== 'download')} tasks={state.tasks} />
    {view === 'analysis' ? <ReviewAnalysis prompts={state.prompts} onOpen={setRecordId} onSelect={writes ? selectFromAnalysis : undefined} /> : <>
    <div className="research-grid">
      <RecordPicker selection={selection} setSelection={setSelection} onDetails={setRecordId} more={[{ label: 'Open database viewer', onClick: () => void host('catalog.open') }]} />
      <section className="zoer-history" aria-label="Review settings">
        <h2>Review settings</h2>
        <div className="research-toolbar research-fill"><Choice label="Prompt" value={promptId} options={state.prompts} onChange={setPromptId} />{prompt && <Button variant="ghost" onClick={() => setEditing('edit')}>Edit</Button>}<Button variant="ghost" onClick={() => setEditing('new')}>New</Button></div>
        <ModelPicker onChange={setReviewModel} disabled={busy} />
        <label className="research-check"><input type="checkbox" checked={documents} onChange={e => setDocuments(e.target.checked)} />Include downloaded documents</label>
        <label className="research-check"><input type="checkbox" checked={force} onChange={e => setForce(e.target.checked)} />Re-run unchanged opportunities</label>
        {estimate && <p className="research-note" role="status">{estimate}</p>}
        <div className="research-toolbar"><Button variant={reviewBlocker ? 'ghost' : 'primary'} aria-describedby={reviewBlocker ? "review-requirements" : undefined} disabled={!!reviewBlocker} onClick={() => void review()}>Review {selection.size || ''} selected</Button></div>
        {reviewBlocker && <p id="review-requirements" role="status" className="research-note">{reviewBlocker}</p>}
      </section>
    </div>
    {error && <p role="alert">{error}</p>}{message && <p role="status">{message}</p>}
    {state.batches.some(isAiRun) ? <BatchHistory title="AI runs" prompts={state.prompts} kind="review" batches={state.batches} tasks={state.tasks} modelId={modelId} onChanged={refresh} onError={setError}
      details={batch => isPipelineRun(batch) ? <PipelineResults batch={batch} onOpen={setRecordId} /> : <RunResults batch={batch} prompts={state.prompts} onOpen={setRecordId} />} />
      // Only a read that answered can say there are none; Operations › Runs is linked where this host shows it (collection).
      : state.loaded && !state.loadError ? <p className="research-note">No AI reviews run yet.{collection && <> Past runs are listed in <a href={pluginHref(RUNS)} onClick={event => { if (!event.metaKey && !event.ctrlKey && !event.shiftKey) { event.preventDefault(); navigatePlugin(RUNS); } }}>Operations › Runs</a>.</>}</p> : null}
    {prompt && <ReviewResults prompt={prompt} revision={revision} onOpen={setRecordId} />}
    </>}
    {writes && editing && <PromptEditor key={editing === 'new' ? 'new' : promptId} prompt={editing === 'new' ? null : prompt} testIds={[...selection]} runner={runner} includeDocuments={documents}
      onSaved={async saved => { setPromptId(saved.id); await refresh(); }} onClose={() => setEditing('')} />}
    {recordId && <NoticeView id={recordId} layout="dialog" onClose={() => setRecordId('')} />}
  </section>;
}
