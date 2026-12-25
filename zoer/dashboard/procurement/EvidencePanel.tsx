import { useEffect, useRef, useState } from 'react';
import { ModelPicker } from '../ai/ModelPicker';
import { modelRun, type ModelChoice } from '../ai/model';
import { rememberReviewModel } from '../review-workspace/review-model-memory';
import { AiResult } from './AiResult';
import { Btn, Modal, Select } from '@zoer/plugin-ui/controls';
import { host } from '../bridge';
import { runProcurementAction } from './state-client';
import './workflow.css';

const MODES = [
  ['requirements', 'Extract mandatory requirements'], ['bid-no-bid', 'Assess bid / no-bid'],
  ['compare', 'Compare notices'], ['amendments', 'Review amendments'],
] as const;
type EvidenceMode = typeof MODES[number][0];

/** One evidence question over the selected notices, answered by the model chosen here; the answer is also saved on them. */
export function EvidencePanel({ recordIds, onClose }: { recordIds: string[]; onClose: () => void }) {
  const [mode, setMode] = useState<EvidenceMode>(recordIds.length > 1 ? 'compare' : 'requirements');
  const [model, setModel] = useState<ModelChoice | null>(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [review, setReview] = useState<any>();
  const lifecycle = useRef<AbortController | null>(null);
  useEffect(() => {
    const controller = new AbortController(); lifecycle.current = controller;
    return () => controller.abort();
  }, []);
  const ids = [...new Set(recordIds)];
  const run = async () => {
    if (busy || !model || !ids.length) return;
    setBusy(true); setError(''); setReview(undefined);
    try {
      const target = modelRun('records.evidence', model);
      const completed = await runProcurementAction(target.actionId, { recordIds: ids, mode, ...target.input }, lifecycle.current?.signal, { modelProfileId: target.modelProfileId });
      rememberReviewModel(model);
      const saved = await host('catalog.record', { id: ids[0] });
      const evidence = saved.reviews.find((item: any) => item.run_id === completed.id && item.result?.purpose === mode);
      if (!evidence) throw Error('The run finished but its evidence review could not be read back. Check AI review before retrying.');
      setReview(evidence);
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  return <Modal title="Procurement evidence review" mobileSheet onClose={() => { if (!busy) onClose(); }} footer={<div className="procurement-actions"><Btn variant="secondary" disabled={busy} onClick={onClose}>Close</Btn><Btn disabled={busy || !model || !ids.length || (mode === 'compare' && ids.length < 2)} onClick={() => void run()}>{busy ? 'Reviewing…' : 'Run evidence review'}</Btn></div>}>
    <div className="procurement-detail"><p>{ids.length} selected {ids.length === 1 ? 'notice' : 'notices'}. The answer uses the saved notices and every downloaded document with readable text; what it could not read is listed with it.</p>
      <label>Review task<Select aria-label="Evidence review task" value={mode} disabled={busy} onChange={event => setMode(event.target.value as EvidenceMode)}>{MODES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</Select></label>
      <ModelPicker onChange={setModel} disabled={busy} />
      {mode === 'compare' && ids.length < 2 && <p>Select at least two opportunities for comparison.</p>}
      {mode === 'amendments' && <p>Amendment review compares retained source versions. Without an earlier readable version, it will report that the change cannot be verified.</p>}
      {busy && <p role="status">Running on the server. The answer is saved on the notices when it finishes.</p>}{error && <p role="alert">{error}</p>}{review && <AiResult review={review} />}
    </div>
  </Modal>;
}
