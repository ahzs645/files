import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { renderValue } from '@bcbid/procurement-core';
import { EvidenceInspector } from './EvidenceInspector';
import { noticeKey } from './notice-queries';
import { VALUE_STATE_TEXT, discrepancyText, readNoticeFieldValues, type NoticeFieldValue } from './fields-queries';
import './review.css';

const COMPACT = 8;

/**
 * A notice's resolved field values (`procurement_field_values`, schema v3): label, value rendered by core `renderValue`,
 * its state (superseded and conflicting said in words), where it came from and how it compares with the listing
 * (`portal`, e.g. "BC Bid"). "Show in document" opens the cited file through the notice's own citation path.
 * Renders nothing on a catalog without a field registry.
 */
export function NoticeFields({ recordId, portal, onCite }: { recordId: string; portal: string; onCite(documentId: string, quote: string): void }) {
  const values = useQuery({ queryKey: noticeKey(recordId, 'field-values'), queryFn: () => readNoticeFieldValues(recordId) });
  const [all, setAll] = useState(false), [inspect, setInspect] = useState<string | null>(null);
  if (values.isPending) return <p role="status" className="rw-muted">Loading fields…</p>;
  if (values.isError) return <p role="alert" className="rw-error">Could not load fields: {values.error.message}</p>;
  if (values.data === null) return null;
  const rows = values.data, shown = all ? rows : rows.slice(0, COMPACT);
  return <section className="rw-panel rw-nf" aria-labelledby={`rw-nf-${recordId}`}>
    <div className="rw-panel-head"><h3 id={`rw-nf-${recordId}`}>Fields</h3><span className="rw-note">{rows.length ? `${rows.length} resolved from the latest extraction` : ''}</span></div>
    {!rows.length ? <p className="rw-note">No resolved fields yet. They appear after requirements are extracted with the field registry.</p>
      : <ul className="rw-nf-list">{shown.map(row => <FieldRow key={`${row.fieldKey}|${row.lotId}`} row={row} portal={portal} onCite={onCite} onInspect={setInspect} />)}</ul>}
    {rows.length > COMPACT && <button type="button" className="pc-link-btn" aria-expanded={all} onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${rows.length} fields`}</button>}
    {inspect && <EvidenceInspector recordId={recordId} target={{ type: 'fact', id: inspect }} onClose={() => setInspect(null)} />}
  </section>;
}

function FieldRow({ row, portal, onCite, onInspect }: { row: NoticeFieldValue; portal: string; onCite(documentId: string, quote: string): void; onInspect(factId: string): void }) {
  const state = VALUE_STATE_TEXT[row.state], compared = discrepancyText(row.discrepancy, row.portalValue, portal);
  const source = row.sourceKind === 'notice' ? 'Saved notice' : row.sourceName;
  const cite = row.sourceKind !== 'notice' && row.documentId && row.quote ? { documentId: row.documentId, quote: row.quote } : null;
  return <li data-state={row.state}>
    <div className="rw-nf-label">{row.label}{row.lotId ? <small> · lot {row.lotId}</small> : null}{row.qualifier ? <small> · {row.qualifier}</small> : null}</div>
    <div className="rw-nf-value">
      <span data-muted={row.rendered.tone === 'muted' || undefined}>{row.rendered.text}</span>
      {row.rendered.detail && row.state !== 'not_found' && <small className="rw-note">{row.rendered.detail}</small>}
      {row.variants.map((variant, i) => <small key={i} className="rw-note">{variant.qualifier ? `${variant.qualifier}: ` : ''}{renderValue(variant.valueType ?? row.defType, variant.value, variant.state as never, variant.valueType).text}</small>)}
      {(state || compared) && <span className="rw-chips" data-compact="">
        {state && <span className="rw-chip" data-tone={state.tone}><b>{state.text}</b></span>}
        {row.state === 'superseded_resolved' && row.superseded > 0 && <small className="rw-note">replaced {row.superseded} earlier statement{row.superseded === 1 ? '' : 's'}</small>}
        {compared && <span className="rw-chip" data-tone={compared.tone}><b>{compared.text}</b></span>}
      </span>}
      {source && <small className="rw-note">From {source}{row.page != null ? `, page ${row.page}` : ''}</small>}
      {(cite || row.winningFactId) && <span className="rw-nf-actions">
        {cite && <button type="button" className="pc-link-btn" onClick={() => onCite(cite.documentId, cite.quote)}>Show in document</button>}
        {row.winningFactId && <button type="button" className="pc-link-btn" onClick={() => onInspect(row.winningFactId!)}>Review value</button>}
      </span>}
    </div>
  </li>;
}
