import { useEffect, useRef, useState } from 'react';
import { Btn } from '@zoer/plugin-ui/controls';
import { ModelLine } from '../ai/ModelPicker';
import { modelRun, type ModelChoice } from '../ai/model';
import { host } from '../bridge';
import { useCapabilities } from '../capabilities';
import { rememberReviewModel } from '../review-workspace/review-model-memory';
import { AiResult } from './AiResult';
import { CATEGORY_PROMPT, CATEGORY_PROMPT_NAME, askScopeText, hasUsableText, textState } from './ai';
import { runProcurementAction } from './state-client';

const ACTIONS: [string, string][] = [['summary', 'Summarize & tag'], ['requirements', 'Mandatory requirements'], ['bid-no-bid', 'Bid / no-bid'], ['amendments', 'What changed in addenda?']];

/**
 * One-click questions about this notice, with every saved answer below. Simpler than the AI stages on the Decision tab
 * and separate from them: these answers don't use the company profile or the reviewed requirements.
 */
export function AskAi({ id, reviews, documents, onCite, onRefresh }: { id: string; reviews: any[]; documents: any[]; onCite(documentId: string, quote: string): void; onRefresh(): void }) {
  const { writes, ai } = useCapabilities(), canRun = writes && ai;
  const [model, setModel] = useState<ModelChoice | null>(null);
  const [running, setRunning] = useState(''), [error, setError] = useState(''), [question, setQuestion] = useState('');
  const lifecycle = useRef<AbortController | null>(null);
  useEffect(() => { const controller = new AbortController(); lifecycle.current = controller; return () => controller.abort(); }, []);
  const docNames = Object.fromEntries(documents.map(doc => [doc.id, doc.name]));
  const askScope = { readable: documents.filter(hasUsableText).length, textless: documents.filter(doc => textState(doc) === 'none').length, pending: documents.filter(doc => textState(doc) === 'pending').length };
  const run = async (action: string) => {
    if (running || !model) return;
    setRunning(action); setError('');
    const at = (name: string) => { const target = modelRun(name, model); return [target.actionId, target.input, { modelProfileId: target.modelProfileId }] as const; };
    try {
      if (action === 'summary') {
        const saved = await host('catalog.state');
        let prompt = saved.prompts?.find((item: any) => item.name === CATEGORY_PROMPT_NAME);
        if (!prompt) prompt = await host('catalog.prompts', { name: CATEGORY_PROMPT_NAME, prompt: CATEGORY_PROMPT });
        const [actionId, input, options] = at('records.review');
        await runProcurementAction(actionId, { recordIds: [id], promptId: prompt.id, includeDocuments: true, force: true, ...input }, lifecycle.current?.signal, options);
      } else {
        const [actionId, input, options] = at('records.evidence');
        await runProcurementAction(actionId, { recordIds: [id], mode: action, ...(action === 'question' ? { question: question.trim() } : {}), ...input }, lifecycle.current?.signal, options);
        if (action === 'question') setQuestion('');
      }
      rememberReviewModel(model);
      onRefresh();
    } catch (e) { setError((e as Error).message); } finally { setRunning(''); }
  };
  const sorted = [...reviews].sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
  return <div className="pc-notice-section">
    {canRun && <section className="pc-card pc-ask" aria-label="Ask AI about this notice">
      <header><h3>Ask about this notice</h3></header>
      <p className="pc-card-meta">{askScopeText(askScope)}</p>
      <ModelLine onChange={setModel} disabled={!!running} startOnActive />
      <div className="pc-ask-actions">{ACTIONS.map(([action, label]) => <Btn key={action} size="sm" variant={action === 'summary' && model ? 'primary' : 'secondary'} disabled={!!running || !model} onClick={() => void run(action)}>{running === action ? 'Running…' : label}</Btn>)}</div>
      <form className="pc-ask-question" onSubmit={event => { event.preventDefault(); if (question.trim()) void run('question'); }}>
        <input aria-label="Question about this notice" maxLength={1000} value={question} disabled={!!running} onChange={e => setQuestion(e.target.value)} placeholder="Ask a question, e.g. “Is a professional engineer’s seal required?”" />
        <Btn size="sm" type="submit" disabled={!!running || !model || !question.trim()}>{running === 'question' ? 'Asking…' : 'Ask'}</Btn>
      </form>
      {running && <p role="status" className="pc-running"><span className="pc-spinner" aria-hidden="true" />Running on the server. You can close this notice; the result will be saved here.</p>}
      {error && <p role="alert">{error}</p>}
    </section>}
    {!sorted.length && <p className="procurement-coverage">No AI results yet.</p>}
    {sorted.map(review => <AiResult key={review.id} review={review} onCite={onCite} docNames={docNames} />)}
    {sorted.length > 0 && <p className="procurement-coverage">AI results can be wrong or incomplete. Check the cited documents and the official notice before you bid.</p>}
  </div>;
}
