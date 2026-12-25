import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Btn, Select } from '@zoer/plugin-ui/controls';
import { useCapabilities } from '../capabilities';
import { saveProcurementState } from '../procurement/state-client';
import { Chip } from './decision-parts';
import { pursuitChange, pursuitDoneText, pursuitOffer, pursuitOfferText, type DecisionPursuit, type StopChoice } from './decision-pursuit';
import { DECISION_OPTIONS, decisionNoteRule, friendly, noteSatisfies, when, type DecisionChoice } from './notice-queries';
import { label, type AssessmentRow, type DecisionRow } from './queries';
import { useReviewAction } from './review-action';

const DECISION_TONE: Record<string, string> = { pursue: 'ok', no_bid: 'bad', monitor: 'info', defer: 'neutral' };

/**
 * The person's decision, first on the Decision tab: what was decided, what the AI suggests beside it (never merged) and
 * the pursuit, on two lines. The form opens in place from its button (or from the suggestion card, through `open`), takes
 * the keyboard, and closes once the decision is saved, leaving what happened.
 */
export function DecisionPanel({ recordId, sourceId, assessment, decisions, pursuit, loading, open, onOpen, onWhy }: { recordId: string; sourceId: string; assessment: AssessmentRow | null; decisions: DecisionRow[]; pursuit: DecisionPursuit | undefined; loading: boolean; open: boolean; onOpen(open: boolean): void; onWhy(): void }) {
  const formRef = useRef<HTMLFormElement>(null), openerRef = useRef<HTMLSpanElement>(null), wasOpen = useRef(open);
  // Opening puts the keyboard on the choices; closing returns it to the button that opened them.
  useEffect(() => {
    if (open === wasOpen.current) return;
    wasOpen.current = open;
    if (open) { formRef.current?.querySelector<HTMLElement>('input')?.focus({ preventScroll: true }); formRef.current?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' }); }
    else openerRef.current?.querySelector<HTMLElement>('button')?.focus({ preventScroll: true });
  }, [open]);
  const finish = () => onOpen(false);
  const [decision, setDecision] = useState<DecisionChoice | ''>(''), [note, setNote] = useState(''), [history, setHistory] = useState(false);
  const [alsoPursue, setAlsoPursue] = useState(true), [stop, setStop] = useState<StopChoice>('close'), [pursuitProblem, setPursuitProblem] = useState(''), [pursuitDone, setPursuitDone] = useState(''), [pursuing, setPursuing] = useState(false);
  const { writes } = useCapabilities();
  const action = useReviewAction(), client = useQueryClient();
  const rule = decisionNoteRule(assessment, decision), ok = !!decision && noteSatisfies(rule, note);
  const latest = decisions[0] ?? null;
  // Pursuits that can't be read offer no change: a blind write could overwrite a newer pursuit.
  const offer = pursuit === undefined || !decision ? null : pursuitOffer(decision, pursuit);
  const save = async () => {
    setPursuitProblem(''); setPursuitDone('');
    const change = pursuit === undefined ? null : pursuitChange(offer, alsoPursue, stop, pursuit);
    if (!await action.run('decide', { op: 'decision.record', recordId, assessmentId: assessment?.id ?? null, decision: decision as DecisionChoice, note: note.trim() }, change ? '' : 'Decision recorded. Nothing was submitted.')) return;
    setDecision(''); setNote(''); setAlsoPursue(true); setStop('close');
    finish();
    if (!change || !offer) return;
    setPursuing(true);
    try {
      const saved = await saveProcurementState({ operation: 'pursuit.upsert', recordId, sourceId, stage: change.stage, notes: change.notes, expectedVersion: change.expectedVersion });
      client.setQueryData(['catalog', 'procurement-state'], saved);
      setPursuitDone(pursuitDoneText(change, offer));
    } catch (e) {
      setPursuitProblem(`Decision recorded. Pursuits did not change: ${friendly(e)}`);
      void client.invalidateQueries({ queryKey: ['catalog', 'procurement-state'] });
    } finally { setPursuing(false); }
  };
  const busy = !!action.busy || pursuing;
  return <section className="rw-panel rw-nd-decide" id={`rw-decide-${recordId}`} data-tone={latest ? DECISION_TONE[latest.decision] ?? 'neutral' : 'none'} aria-labelledby={`rw-decide-title-${recordId}`}>
    <div className="rw-nd-decide-row">
      <h3 id={`rw-decide-title-${recordId}`}>Your decision</h3>
      <span className="rw-nd-decide-value">{loading ? <span className="rw-note" role="status">Loading…</span> : latest ? <><strong>{label(latest.decision)}</strong> <span className="rw-note">{when(latest.createdAt)}</span></> : <strong className="rw-nd-decide-none">Not decided</strong>}{latest?.needsReconfirmation && <span className="rw-chip" data-tone="stale"><b>Needs reconfirmation</b></span>}</span>
      {writes && !open && <span ref={openerRef} className="rw-nd-decide-open"><Btn size="sm" variant={latest && !latest.needsReconfirmation ? 'secondary' : 'primary'} aria-expanded={false} disabled={loading} onClick={() => onOpen(true)}>{latest ? latest.needsReconfirmation ? 'Reconfirm or change' : 'Change decision' : 'Record decision'}</Btn></span>}
    </div>
    <p className="rw-nd-decide-context">
      <button type="button" className="rw-nd-decide-why" onClick={onWhy} aria-label="See the AI suggestion and its reasons">AI suggests {assessment ? <Chip value={assessment.suggestedAction} /> : <span className="rw-note">{loading ? '…' : 'nothing yet'}</span>}</button>
      <span>Pursuit: {pursuit === undefined ? 'unknown' : pursuit?.stage ?? 'Not in pursuits'}</span>
    </p>
    {writes && open && <form ref={formRef} className="rw-form" id={`rw-decide-form-${recordId}`} onKeyDown={event => { if (event.key === 'Escape' && !busy && !note.trim()) { event.stopPropagation(); finish(); } }} onSubmit={event => { event.preventDefault(); if (ok) void save(); }}>
      <fieldset className="rw-nd-choices"><legend className="sr-only">Decision</legend>
        {DECISION_OPTIONS.map(([value, text]) => <label key={value} className="rw-check rw-nd-decision-option" data-tone={DECISION_TONE[value] ?? 'neutral'}><input type="radio" name={`decision-${recordId}`} value={value} checked={decision === value} disabled={busy} onChange={() => setDecision(value)} />{text}</label>)}
      </fieldset>
      {offer && offer.kind !== 'stop' && <label className="rw-check rw-nd-pursuit-offer"><input type="checkbox" checked={alsoPursue} disabled={busy} onChange={event => setAlsoPursue(event.target.checked)} />{pursuitOfferText(offer)}</label>}
      {offer?.kind === 'stop' && <div className="rw-nd-pursuit-offer" role="group" aria-label="Pursuit">
        <span className="rw-note">{pursuitOfferText(offer)}</span>
        <span className="rw-nd-pursuit-select"><Select aria-label="What happens to the pursuit" presentation="dropdown" searchable={false} value={stop} disabled={busy} onChange={event => setStop(event.target.value as StopChoice)}>
          <option value="close">Close it: no bid</option>
          {offer.from !== 'Watching' && <option value="watch">Move it back to Watching</option>}
          <option value="keep">Leave it in {offer.from}</option>
        </Select></span>
      </div>}
      <label className="rw-field"><span>Note{rule.required ? ' (required)' : ' (optional)'}</span><textarea rows={3} maxLength={4000} value={note} disabled={busy} aria-describedby={`rw-rule-${recordId}`} onChange={event => setNote(event.target.value)} placeholder="Your reasoning and any conditions" /></label>
      <p id={`rw-rule-${recordId}`} className={rule.required && !ok ? 'rw-warn' : 'rw-note'}>{rule.required ? `${rule.reason} At least 3 characters.` : assessment ? `References the assessment of ${when(assessment.createdAt)}.` : 'Choose a decision.'}</p>
      <div className="rw-actions"><Btn size="sm" type="submit" disabled={!ok || busy || loading} loading={busy}>{pursuing ? 'Updating Pursuits…' : 'Save decision'}</Btn><Btn size="sm" variant="ghost" disabled={busy} onClick={finish}>Cancel</Btn></div>
      <p className="rw-note">Recording a decision never submits a bid or contacts the buyer. It changes Pursuits only through the option shown with Pursue or No bid. Earlier decisions stay in the history.</p>
      {action.error && <p role="alert" className="rw-error">{action.error}</p>}
    </form>}
    {action.done && <p role="status" className="rw-note">{action.done}</p>}
    {pursuing && !open && <p role="status" className="rw-note">Decision recorded. Updating Pursuits…</p>}
    {pursuitDone && <p role="status" className="rw-note">{pursuitDone}</p>}{pursuitProblem && <p role="alert" className="rw-error">{pursuitProblem}</p>}
    {decisions.length > 0 && <>
      <button type="button" className="pc-link-btn rw-nd-toggle" aria-expanded={history} onClick={() => setHistory(!history)}>{history ? 'Hide' : 'Show'} decision history ({decisions.length})</button>
      {history && <ol className="rw-nd-history">{decisions.map((item, i) => <li key={item.id}><strong>{label(item.decision)}</strong> · {when(item.createdAt)} · {item.actor}{i === 0 && item.needsReconfirmation ? <span className="rw-chip" data-tone="stale"><b>Needs reconfirmation</b></span> : i > 0 ? <span className="rw-note"> (history)</span> : null}{item.note && <p className="rw-note">{item.note}</p>}{!item.assessmentId && <small className="rw-note">No assessment referenced.</small>}</li>)}</ol>}
    </>}
  </section>;
}
