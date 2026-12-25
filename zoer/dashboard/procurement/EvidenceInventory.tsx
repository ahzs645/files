import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { plural } from '../format';
import { EvidenceInspector } from '../review-workspace/EvidenceInspector';
import { coverageGaps, noticeKey, readExtractionSpans, readExtractions, readStageRuns, scopeText, stageStatus, when } from '../review-workspace/notice-queries';
import { label } from '../review-workspace/queries';
import { documentCounts, documentSummary } from './ai';

/** File inventory, extraction versions, omitted material and cited passages (the review workspace's view of the documents). */
export function EvidenceInventory({ id, documents, attachments, onShowDocument }: { id: string; documents: any[]; attachments: unknown; onShowDocument(documentId: string): void }) {
  const extractions = useQuery({ queryKey: noticeKey(id, 'extractions'), queryFn: () => readExtractions(id) });
  const runs = useQuery({ queryKey: noticeKey(id, 'runs'), queryFn: () => readStageRuns(id) });
  const [open, setOpen] = useState(''), [inspect, setInspect] = useState<{ type: 'requirement' | 'fact'; id: string } | null>(null);
  const spans = useQuery({ queryKey: noticeKey(id, 'extraction-spans', open), enabled: !!open, queryFn: () => readExtractionSpans(open) });
  const current = runs.data ? stageStatus(runs.data, 'extract').current : null, triaged = runs.data ? stageStatus(runs.data, 'triage').current : null;
  const gaps = coverageGaps(current?.coverage), limitations: string[] = Array.isArray(current?.coverage?.limitations) ? current!.coverage.limitations.map(String) : [];
  const extracted = new Set((extractions.data ?? []).map(item => item.documentId).filter(Boolean));
  const notExtracted = documents.filter(doc => doc.status === 'downloaded' && !extracted.has(doc.id));
  return <details className="pc-fold" data-fold="extracted">
    <summary data-zoer-disclosure="">Extracted text and cited passages{extractions.data?.length ? ` · ${plural(extractions.data.length, 'version')}` : ''}</summary>
    <section className="rw-panel" aria-label="Extracted text and cited passages">
    <dl className="rw-summary">
      <div><dt>Files</dt><dd>{documentSummary(documentCounts(documents, attachments))}</dd></div>
      <div><dt>AI scope</dt><dd>{scopeText(current?.coverage, current ? 'extract' : triaged ? 'triage' : null)}</dd></div>
      {gaps.length > 0 && <div><dt>Omitted material</dt><dd><ul>{gaps.map((gap, i) => <li key={i}>{gap.name}: {gap.reason}</li>)}</ul></dd></div>}
      {limitations.length > 0 && <div><dt>Limitations</dt><dd>{limitations.join('; ')}</dd></div>}
    </dl>
    {extractions.isPending ? <p className="rw-muted" role="status">Loading extracted text…</p> : extractions.error ? <p className="rw-error" role="alert">Could not load extracted text: {(extractions.error as Error).message}</p>
      : !extractions.data?.length ? <p className="rw-note">No extracted text yet. AI triage and extraction save the text they read here, so their citations keep pointing at the same words.</p>
      : <ul className="rw-nd-extractions">{extractions.data.map(item => <li key={item.id}>
        <div><strong>{item.sourceKind === 'notice' ? 'Saved notice text' : item.name}</strong> <span className="rw-note">{item.status === 'unreadable' ? 'Saved; no usable text extracted' : label(item.status)} · {plural(item.codePoints, 'character')} · extracted {when(item.createdAt)} · {item.extractorVersion}</span></div>
        {item.limitations.length > 0 && <small className="rw-note">{item.limitations.join('; ')}</small>}
        <div className="rw-actions">
          {(item.spans ?? 0) > 0 && <button type="button" className="pc-link-btn" aria-expanded={open === item.id} onClick={() => setOpen(open === item.id ? '' : item.id)}>{open === item.id ? 'Hide' : 'Show'} {plural(item.spans ?? 0, 'cited passage')}</button>}
          {item.documentId && documents.some(doc => doc.id === item.documentId) && <button type="button" className="pc-link-btn" onClick={() => onShowDocument(item.documentId!)}>Show file</button>}
        </div>
        {open === item.id && (spans.isPending ? <p className="rw-muted" role="status">Loading passages…</p> : spans.error ? <p className="rw-error" role="alert">{(spans.error as Error).message}</p>
          : <ul className="rw-nd-passages">{(spans.data ?? []).map(span => <li key={span.id}><button type="button" onClick={() => setInspect({ type: span.targetType as 'requirement' | 'fact', id: span.targetId })}>“{span.quote.length > 220 ? `${span.quote.slice(0, 220)}…` : span.quote}”</button><small className="rw-note">{[span.targetType, span.page != null ? `page ${span.page}` : '', span.heading, span.alignment === 'unverified' ? 'quote not found in source' : ''].filter(Boolean).join(' · ')}</small></li>)}</ul>)}
      </li>)}</ul>}
    {notExtracted.length > 0 && <p className="rw-note">Saved but not read by AI triage or extraction yet: {notExtracted.map(doc => doc.name).join(', ')}.</p>}
    {inspect && <EvidenceInspector recordId={id} target={inspect} onClose={() => setInspect(null)} />}
  </section></details>;
}
