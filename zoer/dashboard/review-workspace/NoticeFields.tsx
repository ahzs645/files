import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { optionText, renderValue } from '@bcbid/procurement-core';
import { EvidenceInspector } from './EvidenceInspector';
import { noticeKey } from './notice-queries';
import {
  discrepancyText, groupRows, groupText, readFieldCandidates, readNoticeFieldValues, sourceTitle, uniqueRows, uniqueVariants, valueLine, type NoticeFieldValue,
} from './fields-queries';
import './review.css';

/**
 * A notice's resolved field values (`procurement_field_values`, schema v3), by category. Registered fields come first;
 * fields only the AI proposed are folded under "More details". Each value is said once: the value (or its state in
 * words), at most one chip, where it came from and how it compares with the listing (`portal`, e.g. "BC Bid"). When
 * sources disagree, the competing statements are listed with their sources. Renders nothing without a field registry.
 */
export function NoticeFields({ recordId, portal, onCite }: { recordId: string; portal: string; onCite(documentId: string, quote: string): void }) {
  const values = useQuery({ queryKey: noticeKey(recordId, 'field-values'), queryFn: () => readNoticeFieldValues(recordId) });
  const [inspect, setInspect] = useState<string | null>(null);
  if (values.isPending) return <p role="status" className="rw-muted">Loading fields…</p>;
  if (values.isError) return <p role="alert" className="rw-error">Could not load fields: {values.error.message}</p>;
  if (values.data === null) return null;
  const rows = uniqueRows(values.data);
  const registered = rows.filter(row => row.defStatus !== 'discovered'), more = rows.filter(row => row.defStatus === 'discovered');
  const check = rows.filter(row => row.state === 'conflicting' || row.discrepancy === 'differs').length;
  const summary = rows.length ? [`${rows.length} from the latest extraction`, check ? `${check} to check` : ''].filter(Boolean).join(' · ') : '';
  const list = (items: NoticeFieldValue[]) => groupRows(items).map(({ group, rows: groupRowsList }) => <div key={group} className="rw-nf-group">
    <h4 className="rw-subhead">{groupText(group)}</h4>
    <ul className="rw-nf-list">{groupRowsList.map(row => <FieldRow key={`${row.fieldKey}|${row.lotId}`} recordId={recordId} row={row} portal={portal} onCite={onCite} onInspect={setInspect} />)}</ul>
  </div>);
  return <section className="rw-panel rw-nf" aria-labelledby={`rw-nf-${recordId}`}>
    <div className="rw-panel-head"><h3 id={`rw-nf-${recordId}`}>Fields</h3><span className="rw-note">{summary}</span></div>
    {!rows.length ? <p className="rw-note">No resolved fields yet. They appear after requirements are extracted with the field registry.</p> : <>
      {registered.length ? list(registered) : <p className="rw-note">None of the registered fields were stated.</p>}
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
  const variantText = (variant: NoticeFieldValue['variants'][number]) => variant.state === 'conflicting' ? 'Sources disagree' : renderValue(variant.valueType ?? row.defType, variant.value, variant.state as never, variant.valueType).text;
  const line = valueLine(row), compared = discrepancyText(row.discrepancy, row.portalValue, portal);
  // One chip: a disagreement with the listing first, then the value's own state, then "Matches BC Bid".
  const comparedChip = compared && row.discrepancy !== 'match' && row.discrepancy !== 'not_comparable' && row.discrepancy !== 'portal_missing' ? compared : null;
  const source = row.sourceKind === 'notice' ? 'Saved notice' : sourceTitle(row.sourceName);
  const cite = row.sourceKind !== 'notice' && row.documentId && row.quote ? { documentId: row.documentId, quote: row.quote } : null;
  const chip = comparedChip ?? line.chip ?? (row.discrepancy === 'match' ? compared : null);
  return <li data-state={row.state}>
    <div className="rw-nf-label">{row.label}{row.lotId ? <small> · lot {row.lotId}</small> : null}{row.qualifier ? <small> · {optionText(row.qualifier)}</small> : null}</div>
    <div className="rw-nf-value">
      <span data-muted={line.muted || undefined}>{line.text}{chip && <> <span className="rw-chip" data-tone={chip.tone} title={'title' in chip ? chip.title : undefined}><b>{chip.text}</b></span></>}</span>
      {line.note && <small className="rw-note">{line.note}</small>}
      {uniqueVariants(row.variants, variantText).map((variant, i) => <small key={i} className="rw-note">{variant.qualifier ? `${optionText(variant.qualifier)}: ` : ''}{variantText(variant)}</small>)}
      {row.state === 'conflicting' ? <Candidates recordId={recordId} row={row} onCite={onCite} />
        : (source || cite || row.winningFactId) && <small className="rw-note rw-nf-source">
          {source && <>From {source}{row.page != null ? `, page ${row.page}` : ''}</>}
          {cite && <button type="button" className="pc-link-btn" onClick={() => onCite(cite.documentId, cite.quote)}>Show in document</button>}
          {row.winningFactId && <button type="button" className="pc-link-btn" onClick={() => onInspect(row.winningFactId!)}>Review</button>}
        </small>}
    </div>
  </li>;
}

/** The different statements behind a conflicting value, one line each, each with its source. */
function Candidates({ recordId, row, onCite }: { recordId: string; row: NoticeFieldValue; onCite(documentId: string, quote: string): void }) {
  const candidates = useQuery({ queryKey: noticeKey(recordId, 'field-candidates', row.fieldKey, row.lotId, row.contributingFactIds.join(',')), queryFn: () => readFieldCandidates(recordId, row) });
  if (candidates.isPending) return <small className="rw-muted" role="status">Loading the statements…</small>;
  if (candidates.isError) return <small className="rw-error" role="alert">Could not load the statements: {candidates.error.message}</small>;
  return <ul className="rw-nf-candidates" aria-label={`Statements for ${row.label}`}>{candidates.data.map(c => <li key={c.id}>
    <span>{c.text}</span>
    <small className="rw-note">{c.source ? `${c.source}${c.page != null ? `, page ${c.page}` : ''}` : ''}
      {c.documentId && c.quote && <button type="button" className="pc-link-btn" onClick={() => onCite(c.documentId!, c.quote!)}>Show in document</button>}</small>
  </li>)}</ul>;
}
