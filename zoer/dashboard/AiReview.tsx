import { useEffect, useState } from 'react';
import { Select } from '@zoer/plugin-ui/database';
import { ReviewModelSelector } from '@zoer/plugin-ui/analysis';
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
  const [reviewModel, setReviewModel] = useState<any>(null);
  const { writes, ai, collection } = useCapabilities();
  const [legacyModels, setLegacyModels] = useState<any[]>([]);
  const modelId = reviewModel?.modelProfileId ?? '';
  useEffect(() => {
    // Older hosts do not provide the shared selector (the import is then undefined at run time).
    if ((ReviewModelSelector as typeof ReviewModelSelector | undefined) || !(writes && ai)) return;
    let active = true;
    void host('models').then(r => { if (active) setLegacyModels(r.models.filter((m: any) => m.authReady)); }).catch(e => { if (active) setError(e.message); });
    return () => { active = false; };
  }, []);
  const [promptId, setPromptId] = useState(''), [editing, setEditing] = useState<'' | 'new' | 'edit'>('');
  // A select with exactly one choice starts on it (the host's computer picker keeps its own state).
  useEffect(() => { const only = onlyOption(state.prompts, promptId); if (only !== promptId) setPromptId(only); }, [state.prompts, promptId]);
  useEffect(() => { const only = onlyOption(legacyModels, modelId); if (only !== modelId) setReviewModel({ modelProfileId: only, computerId: only.slice(only.indexOf(':') + 1) }); }, [legacyModels, modelId]);
  const [view, setView] = usePluginQuery('view');
  // From Analysis: load chosen notices into the record picker, ready to review.
  const selectFromAnalysis = (ids: string[]) => { setSelection(new Set(ids.slice(0, 50))); setView(''); setMessage(`Selected ${Math.min(50, ids.length)} opportunities from AI results. Choose a prompt and model, then review.`); };
  const [documents, setDocuments] = useState(true), [force, setForce] = useState(false);
  const run = async (fn: () => Promise<void>) => { setBusy(true); setError(''); setMessage(''); try { await fn(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); } };
  const cli = /^(codex|opencode|claude):/.test(modelId);
  const runner: ReviewRunner = modelId ? { actionId: cli ? 'records.review.cli' : 'records.review', extra: cli ? { computerId: reviewModel.computerId, cliSelection: reviewModel.cliSelection } : {}, modelProfileId: modelId } : null;
  const review = () => run(async () => {
    if (!model) throw new Error('Wait for the saved catalog to load.');
    await host('action', { actionId: runner!.actionId, input: { recordIds: [...selection], force, promptId, includeDocuments: documents, ...runner!.extra }, modelProfileId: modelId });
    setMessage('Review started.'); await refresh();
  });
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
        {ReviewModelSelector ? <ReviewModelSelector request={host} onChange={setReviewModel} disabled={busy} /> : <>
          <Choice label="Model" value={modelId} options={legacyModels} onChange={id => setReviewModel({ modelProfileId:id, computerId:id.slice(id.indexOf(':') + 1) })} />
          <p className="research-note">Update Zoer to choose computers and models with the shared chat selector.</p>
        </>}
        <label className="research-check"><input type="checkbox" checked={documents} onChange={e => setDocuments(e.target.checked)} />Include downloaded documents</label>
        <label className="research-check"><input type="checkbox" checked={force} onChange={e => setForce(e.target.checked)} />Re-run unchanged opportunities</label>
        <div className="research-toolbar"><Button variant={reviewBlocker ? 'ghost' : 'primary'} aria-describedby={reviewBlocker ? "review-requirements" : undefined} disabled={!!reviewBlocker} onClick={() => void review()}>Review {selection.size || ''} selected</Button></div>
        {reviewBlocker && <p id="review-requirements" role="status" className="research-note">{reviewBlocker}</p>}
      </section>
    </div>
    {error && <p role="alert">{error}</p>}{message && <p role="status">{message}</p>}
    {state.batches.some((batch: any) => batch.kind === 'review') ? <BatchHistory title="Review history" kind="review" batches={state.batches} tasks={state.tasks} modelId={modelId} onChanged={refresh} onError={setError}
      details={batch => <RunResults batch={batch} prompts={state.prompts} onOpen={setRecordId} />} />
      // Only a read that answered can say there are none; Operations › Runs is linked where this host shows it (collection).
      : state.loaded && !state.loadError ? <p className="research-note">No AI reviews run yet.{collection && <> Past runs are listed in <a href={pluginHref(RUNS)} onClick={event => { if (!event.metaKey && !event.ctrlKey && !event.shiftKey) { event.preventDefault(); navigatePlugin(RUNS); } }}>Operations › Runs</a>.</>}</p> : null}
    {prompt && <ReviewResults prompt={prompt} revision={revision} onOpen={setRecordId} />}
    </>}
    {writes && editing && <PromptEditor key={editing === 'new' ? 'new' : promptId} prompt={editing === 'new' ? null : prompt} testIds={[...selection]} runner={runner} includeDocuments={documents}
      onSaved={async saved => { setPromptId(saved.id); await refresh(); }} onClose={() => setEditing('')} />}
    {recordId && <NoticeView id={recordId} layout="dialog" onClose={() => setRecordId('')} />}
  </section>;
}
