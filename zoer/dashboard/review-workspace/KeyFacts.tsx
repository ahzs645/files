import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { EvidenceInspector } from './EvidenceInspector';
import { readNoticeFieldValues, sourceTitle } from './fields-queries';
import { keyFacts, type KeyFact } from './key-facts';
import { noticeKey } from './notice-queries';
import './review.css';
import './notice-polish.css';

/**
 * Decision tab: the extracted facts a bid/no-bid call leans on (how to submit, questions deadline, evaluation, initial
 * term, mandatory credentials), each with a link to the passage it comes from. Only facts the notice states are listed;
 * nothing renders when there are none. The full list stays on Requirements.
 */
export function KeyFacts({ recordId, portal, onCite, onTab }: { recordId: string; portal: string; onCite(documentId: string, quote: string): void; onTab(tab: 'requirements'): void }) {
  // Same query key as the Requirements tab's Fields panel, so the two share one read.
  const values = useQuery({ queryKey: noticeKey(recordId, 'field-values'), queryFn: () => readNoticeFieldValues(recordId) });
  const [inspect, setInspect] = useState<string | null>(null);
  const facts = keyFacts(values.data);
  if (!facts.length) return null;
  return <section className="rw-panel rw-kf" aria-labelledby={`rw-kf-${recordId}`}>
    <div className="rw-panel-head"><h3 id={`rw-kf-${recordId}`}>Key terms from the documents</h3><button type="button" className="pc-link-btn" onClick={() => onTab('requirements')}>All fields and requirements</button></div>
    <dl className="rw-kf-list">{facts.map(fact => <div key={fact.label}>
      <dt>{fact.label}</dt>
      <dd>
        <span className="rw-kf-value" data-conflict={fact.conflicting || undefined}>{fact.conflicting ? 'Sources disagree; check on Requirements' : fact.text}{fact.lots > 1 ? <small className="rw-note"> · {fact.lots} lots differ</small> : null}</span>
        <SourceLink fact={fact} portal={portal} onCite={onCite} onInspect={setInspect} />
      </dd>
    </div>)}</dl>
    {inspect && <EvidenceInspector recordId={recordId} target={{ type: 'fact', id: inspect }} onClose={() => setInspect(null)} />}
  </section>;
}

function SourceLink({ fact, portal, onCite, onInspect }: { fact: KeyFact; portal: string; onCite(documentId: string, quote: string): void; onInspect(factId: string): void }) {
  const where = fact.fromListing ? `${portal} listing` : sourceTitle(fact.sourceName);
  const name = `${where ?? 'source'}${fact.page != null ? `, page ${fact.page}` : ''}`;
  if (fact.documentId && fact.quote) return <button type="button" className="pc-link-btn rw-kf-source" aria-label={`${fact.label}: show the passage in ${name}`} onClick={() => onCite(fact.documentId!, fact.quote!)}>{name}</button>;
  if (fact.factId) return <button type="button" className="pc-link-btn rw-kf-source" aria-label={`${fact.label}: review the evidence`} onClick={() => onInspect(fact.factId!)}>{where ? name : 'Evidence'}</button>;
  return where ? <small className="rw-note">{name}</small> : null;
}
