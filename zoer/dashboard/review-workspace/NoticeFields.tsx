import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Btn } from '@zoer/plugin-ui/controls';
import { optionText, renderValue } from '@bcbid/procurement-core';
import { useCapabilities } from '../capabilities';
import { useReviewAction } from './DecisionHeader';
import { EvidenceInspector } from './EvidenceInspector';
import { noticeKey } from './notice-queries';
import {
  discrepancyText, fieldProblem, groupRows, groupText, readFieldCandidates, readNoticeFieldValues, sourceTitle, uniqueRows, uniqueVariants, valueLine,
  type FieldCandidate, type FieldProblem, type NoticeFieldValue,
} from './fields-queries';
import './review.css';

/**
 * A notice's resolved field values (`procurement_field_values`, schema v3), by category. Values that need a person
 * come first under "To check", each with the choice that settles it: pick one of the disagreeing statements, keep the
 * listing's or the documents' value, or pick the right option. Registered fields come next by category; fields only
 * the AI proposed are folded under "More details". Each value is said once. Renders nothing without a field registry.
 */
export function NoticeFields({ recordId, portal, onCite }: { recordId: string; portal: string; onCite(documentId: string, quote: string): void }) {
  const values = useQuery({ queryKey: noticeKey(recordId, 'field-values'), queryFn: () => readNoticeFieldValues(recordId) });
  const [inspect, setInspect] = useState<string | null>(null);
  if (values.isPending) return <p role="status" className="rw-muted">Loading fields…</p>;
  if (values.isError) return <p role="alert" className="rw-error">Could not load fields: {values.error.message}</p>;
  if (values.data === null) return null;
  const rows = uniqueRows(values.data);
  const toCheck = rows.filter(row => fieldProblem(row)), settled = rows.filter(row => !fieldProblem(row));
  const registered = settled.filter(row => row.defStatus !== 'discovered'), more = settled.filter(row => row.defStatus === 'discovered');
  const summary = rows.length ? [`${rows.length} from the latest extraction`, toCheck.length ? `${toCheck.length} to check` : ''].filter(Boolean).join(' · ') : '';
  const item = (row: NoticeFieldValue) => <FieldRow key={`${row.fieldKey}|${row.lotId}`} recordId={recordId} row={row} portal={portal} onCite={onCite} onInspect={setInspect} />;
  const list = (items: NoticeFieldValue[]) => groupRows(items).map(({ group, rows: groupRowsList }) => <div key={group} className="rw-nf-group">
    <h4 className="rw-subhead">{groupText(group)}</h4>
    <ul className="rw-nf-list">{groupRowsList.map(item)}</ul>
  </div>);
  return <section className="rw-panel rw-nf" aria-labelledby={`rw-nf-${recordId}`}>
    <div className="rw-panel-head"><h3 id={`rw-nf-${recordId}`}>Fields</h3><span className="rw-note">{summary}</span></div>
    {!rows.length ? <p className="rw-note">No resolved fields yet. They appear after requirements are extracted with the field registry.</p> : <>
      {toCheck.length > 0 && <div className="rw-nf-group rw-nf-check">
        <h4 className="rw-subhead">To check · {toCheck.length}</h4>
        <p className="rw-note">Values the documents leave open. Your choice is kept for this opportunity and wins over the AI's reading.</p>
        <ul className="rw-nf-list">{toCheck.map(item)}</ul>
      </div>}
      {registered.length ? list(registered) : !toCheck.length && <p className="rw-note">None of the registered fields were stated.</p>}
      {more.length > 0 && <details className="rw-nf-more">
        <summary>More details found in the documents · {more.length}</summary>
        <p className="rw-note">Fields the AI proposed while reading. Register the useful ones on the Fields page so every extraction asks for them.</p>
        {list(more)}
      </details>}
    </>}
    {inspect && <EvidenceInspector recordId={recordId} target={{ type: 'fact', id: inspect }} onClose={() => setInspect(null)} />}
  </section>;
}

function FieldRow({ recordId, row, portal, onCite, onInspect }: { recordId: string; row: NoticeFieldValue; portal: string; onCite(documentId: string, quote: string): void; onInspect(factId: string): void }) {
  const problem = fieldProblem(row), line = valueLine(row);
  const listingWins = row.sourceKind === 'notice';
  const variantText = (variant: NoticeFieldValue['variants'][number]) => variant.state === 'conflicting' ? 'Sources disagree' : renderValue(variant.valueType ?? row.defType, variant.value, variant.state as never, variant.valueType).text;
  const compared = discrepancyText(row.discrepancy, row.portalValue, portal);
  const reviewed = row.winningReview === 'accepted' || row.winningReview === 'corrected';
  // One chip: what a person did, then a disagreement with the listing, then the value's own state, then "Matches BC Bid".
  const chip: { text: string; tone: string; title?: string } | null = reviewed ? { text: row.winningReview === 'corrected' ? 'Corrected' : 'Checked', tone: 'supported' }
    : row.discrepancy === 'differs' ? (listingWins ? { text: 'Documents say otherwise', tone: 'needs_information' } : compared)
    : problem === 'option' ? { text: 'Not one of the options', tone: 'needs_information' }
    : line.chip ?? (row.discrepancy === 'match' ? compared : null);
  const source = row.sourceKind === 'notice' ? `${portal} listing` : sourceTitle(row.sourceName);
  const cite = row.sourceKind !== 'notice' && row.documentId && row.quote ? { documentId: row.documentId, quote: row.quote } : null;
  return <li data-state={row.state} data-problem={problem ?? undefined}>
    <div className="rw-nf-label">{row.label}{row.lotId ? <small> · lot {row.lotId}</small> : null}{row.qualifier ? <small> · {optionText(row.qualifier)}</small> : null}</div>
    <div className="rw-nf-value">
      <span data-muted={line.muted || undefined}>{line.text}{chip && <> <span className="rw-chip" data-tone={chip.tone} title={chip.title}><b>{chip.text}</b></span></>}</span>
      {line.note && problem !== 'option' && <small className="rw-note">{line.note}</small>}
      {row.alsoFiledAs?.length ? <small className="rw-note">Also filed as {row.alsoFiledAs.join(', ')}</small> : null}
      {uniqueVariants(row.variants, variantText).map((variant, i) => <small key={i} className="rw-note">{variant.qualifier ? `${optionText(variant.qualifier)}: ` : ''}{variantText(variant)}</small>)}
      {problem ? <Decision recordId={recordId} row={row} problem={problem} portal={portal} onCite={onCite} onInspect={onInspect} />
        : (source || cite || row.winningFactId) && <small className="rw-note rw-nf-source">
          {source && <>From {source}{row.page != null ? `, page ${row.page}` : ''}</>}
          {cite && <button type="button" className="pc-link-btn" onClick={() => onCite(cite.documentId, cite.quote)}>Show in document</button>}
          {row.winningFactId && <button type="button" className="pc-link-btn" onClick={() => onInspect(row.winningFactId!)}>Review</button>}
        </small>}
    </div>
  </li>;
}

const QUESTION: Record<FieldProblem, (row: NoticeFieldValue, portal: string) => string> = {
  conflict: () => 'The documents disagree. Which statement is right?',
  listing: (row, portal) => row.sourceKind === 'notice'
    ? `The ${portal} listing and the documents disagree. The listing is shown because ${portal} amends it for every change; keep it, or use the documents' value.`
    : `The documents and the ${portal} listing disagree. Keep the documents' value, or use the listing's.`,
  option: row => row.supersededFactIds.length
    ? 'The AI kept wording that is not one of this field’s options. Pick the option it means, or use another statement.'
    : 'The AI kept wording that is not one of this field’s options. Which option is it?',
};

/** The choice that settles one value: a statement to keep, an option to pick, or "all of these apply". */
function Decision({ recordId, row, problem, portal, onCite, onInspect }: { recordId: string; row: NoticeFieldValue; problem: FieldProblem; portal: string; onCite(documentId: string, quote: string): void; onInspect(factId: string): void }) {
  const { writes } = useCapabilities(), action = useReviewAction();
  const [confirmAll, setConfirmAll] = useState(false);
  const ids = problem === 'conflict' ? row.contributingFactIds : [row.winningFactId, ...row.supersededFactIds].filter((id): id is string => !!id);
  // An off-list wording needs no list when nothing else was said about the field.
  const listed = problem !== 'option' || row.supersededFactIds.length > 0;
  const statements = useQuery({ queryKey: noticeKey(recordId, 'field-candidates', row.fieldKey, row.lotId, ids.join(',')), queryFn: () => readFieldCandidates(recordId, row, ids), enabled: listed && ids.length > 0 });
  const choose = (c: FieldCandidate, current: boolean) => action.run(`use:${c.id}`, { op: 'review.append', targetType: 'fact', targetId: c.id, event: 'accept', reason: current ? `Kept for ${row.label} after checking the other statements.` : `Chosen for ${row.label} over the other statements.`, expectedRevision: c.revision }, `${row.label} set.`);
  const pick = (option: string | null) => row.winningFactId ? action.run(`option:${option ?? 'none'}`, option
    ? { op: 'review.append', targetType: 'fact', targetId: row.winningFactId, event: 'correct', reason: `Chose “${optionText(option)}”: the AI's wording was not one of the options.`, correction: { value: { option, raw: (row.value as { raw?: string } | null)?.raw ?? null } }, expectedRevision: row.winningRevision }
    : { op: 'review.append', targetType: 'fact', targetId: row.winningFactId, event: 'reject', reason: `Not a statement about ${row.label}.`, expectedRevision: row.winningRevision }, `${row.label} updated.`) : null;
  const keepAll = async () => { if (row.defVersion == null) return; if (await action.run('multiple', { op: 'field.configure', key: row.fieldKey, expectedVersion: row.defVersion, multiple: true }, `${row.label} now keeps every value.`)) setConfirmAll(false); };
  return <div className="rw-nf-decide" role="group" aria-label={`Settle ${row.label}`}>
    <small className="rw-note">{QUESTION[problem](row, portal)}</small>
    {listed && statements.isPending && ids.length > 0 && <small className="rw-muted" role="status">Loading the statements…</small>}
    {statements.isError && <small className="rw-error" role="alert">Could not load the statements: {statements.error.message}</small>}
    {statements.data && <ul className="rw-nf-candidates" aria-label={`Statements for ${row.label}`}>{statements.data.map(c => {
      const current = problem === 'listing' && c.id === row.winningFactId, offList = problem === 'option' && c.id === row.winningFactId;
      return <li key={c.id}>
        <span>{c.text}</span>
        <small className="rw-note">{c.fromListing ? `${portal} listing` : c.source ?? ''}{c.page != null ? `, page ${c.page}` : ''}
          {c.documentId && c.quote && <button type="button" className="pc-link-btn" onClick={() => onCite(c.documentId!, c.quote!)}>Show in document</button>}
        </small>
        {writes && !offList && <div className="rw-nf-choice"><Btn size="sm" variant="secondary" disabled={!!action.busy} loading={action.busy === `use:${c.id}`} onClick={() => void choose(c, current)}>{current ? 'Keep this' : 'Use this'}</Btn></div>}
      </li>;
    })}</ul>}
    {problem === 'option' && writes && row.winningFactId && <div className="rw-actions rw-nf-options" role="group" aria-label={`Options for ${row.label}`}>
      {row.options.map(option => <Btn key={option} size="sm" variant="secondary" disabled={!!action.busy} onClick={() => void pick(option)}>{optionText(option)}</Btn>)}
      <Btn size="sm" variant="ghost" disabled={!!action.busy} onClick={() => void pick(null)}>Not about this field</Btn>
    </div>}
    {problem === 'conflict' && writes && row.defVersion != null && !row.multiple && (confirmAll
      ? <div className="rw-callout rw-nf-confirm" role="group" aria-label="Keep every value">
        <small>Keep every statement as a list for <b>{row.label}</b>? This changes the field for every opportunity: different statements will add up instead of disagreeing.</small>
        <div className="rw-actions"><Btn size="sm" disabled={!!action.busy} onClick={() => void keepAll()}>{action.busy === 'multiple' ? 'Saving…' : 'Keep every value'}</Btn><Btn size="sm" variant="ghost" onClick={() => setConfirmAll(false)}>Cancel</Btn></div>
      </div>
      : <small className="rw-note"><button type="button" className="pc-link-btn" onClick={() => setConfirmAll(true)}>They are all right (several values)</button></small>)}
    {!writes && <small className="rw-note">You can read this notice but not review it.</small>}
    {row.winningFactId && problem !== 'conflict' && <small className="rw-note rw-nf-source"><button type="button" className="pc-link-btn" onClick={() => onInspect(row.winningFactId!)}>Review in detail</button></small>}
    {action.error && <small className="rw-error" role="alert">{action.error}</small>}
  </div>;
}
