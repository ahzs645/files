import { Hint, StatusBadge } from '../host-ui';
import type { ReactElement, ReactNode } from 'react';
import { Star } from 'lucide-react';
import { cardDeadline } from '../review-workspace/deadline-text';
import { sourceReference } from '../bid-summaries';
import { rowStatus, sourceName } from './display';
import { cleanRegionText } from './region';

/** The fields a result card reads from a saved-notice row. */
export type ResultRowData = { id: string; kind: string; title?: string | null; buyer?: string | null; region?: string | null; deadline?: string | null; sourceId?: string | null; status?: string | null; hidden?: number | string | null; externalId?: string | null; opportunityId?: string | null; sourceKey?: string | null; type?: string | null; starred?: boolean | number | null };
/** What the catalog knows about a notice's documents (the row review's evidence counts); absent while loading. */
export type RowDocuments = { checked: boolean; hasLinks: boolean; downloaded: number };

/** "3 files saved", "Documents listed", "No documents listed", or nothing before the source page was checked. */
export function documentsText(documents: RowDocuments | undefined): string {
  if (!documents) return '';
  if (documents.downloaded > 0) return `${documents.downloaded.toLocaleString()} file${documents.downloaded === 1 ? '' : 's'} saved`;
  if (documents.hasLinks) return 'Documents listed';
  return documents.checked ? 'No documents listed' : '';
}

/**
 * One saved notice: title, buyer, one meta line ("Closes Tue, Dec 1 · 4 days left · Request for Proposal · BC Bid ·
 * 235846 · Open · 3 files saved"; every row has one status chip from the same vocabulary, `rowStatus`, except an open
 * notice in a list already filtered to Open; another record type is named), then the tags and decision lines passed as
 * children. The source's own ID is quieter than the rest. A shortlisted notice shows a small star; the selection
 * checkbox only exists when the host can act on a selection.
 */
export function ResultRow({ row, asOf, writes, checked, open, onCheck, onOpen, flags, side, children, openScope, documents }: { row: ResultRowData; asOf: number; writes: boolean; checked: boolean; open: boolean; onCheck(checked: boolean): void; onOpen(): void; flags?: ReactNode; side?: ReactNode; children?: ReactNode; openScope?: boolean; documents?: RowDocuments }) {
  const when = cardDeadline(row.deadline, row.kind, asOf), status = rowStatus(row.status, row.deadline, row.kind, asOf), isHidden = Number(row.hidden) === 1, cleaned = cleanRegionText(row.region);
  const region = cleaned && cleaned.toLowerCase() !== (row.buyer ?? '').trim().toLowerCase() ? cleaned : ''; // "Capital Regional District · Capital Regional District" says it once
  const reference = sourceReference(row), type = (row.type ?? '').trim(), docs = documentsText(documents);
  // The Status filter already says Open, so an open row's chip would repeat it; a row the deadline closed keeps its chip.
  const statusChip = !(openScope && status.key === 'open');
  const meta = [<Hint key="date" content={when.detail || undefined}><span className="pc-row-date" data-tone={when.tone || undefined}>{status.key !== 'open' && when.state !== 'closed' ? when.text.replace(/^Closes /, 'Closing date ') : when.text}</span></Hint>,
    type && <span key="type" className="pc-row-type">{type}</span>,
    <span key="source" className="pc-tag" data-source={row.sourceId || 'bc-bid'}>{sourceName(row.sourceId || 'bc-bid')}</span>,
    reference && <Hint key="ref" content="The source's ID for this notice"><span className="pc-row-ref">{reference}</span></Hint>,
    row.kind !== 'opportunity' && row.kind !== 'award' && <span key="kind" data-kind={row.kind}>{row.kind}</span>,
    statusChip && <Hint key="status" content={status.title}><span className="pc-row-status" data-status={status.key}><StatusBadge tone={status.tone}>{status.text}</StatusBadge></span></Hint>,
    docs && <span key="docs" className="pc-row-docs" data-docs={documents!.downloaded > 0 ? 'saved' : documents!.hasLinks ? 'listed' : 'none'}>{docs}</span>,
    isHidden && <span key="hidden" className="pc-row-hidden-tag">Hidden</span>].filter(Boolean);
  return <article className="pc-row" data-selected={checked || undefined} data-open={open || undefined} data-hidden={isHidden || undefined} data-row-id={row.id}>
    {writes && <label className="pc-check pc-row-check-hit"><input type="checkbox" className="pc-row-check" aria-label={`Select ${row.title || 'untitled notice'}`} checked={checked} onChange={event => onCheck(event.target.checked)} /></label>}
    <div className="pc-row-main">
      <Hint content={row.externalId ? `${row.title || 'Untitled notice'} · ${row.externalId}` : undefined} action><button type="button" className="pc-row-title" aria-expanded={open} onClick={onOpen}>{row.title || 'Untitled notice'}</button></Hint>
      <p className="pc-row-buyer">{row.buyer || 'Buyer not provided'}{region ? ` · ${region}` : ''}</p>
      <p className="pc-row-meta"><span className="pc-row-meta-items"><span className="pc-row-meta-list">{meta.map((item, i) => <span key={i} className="pc-row-meta-item" data-meta={(item as ReactElement).key ?? undefined}><span className="pc-row-dot" aria-hidden="true">·</span>{item}</span>)}</span></span>{flags}</p>
      {children}
    </div>
    <div className="pc-row-side">
      {side}
      {!writes && row.starred ? <Hint content="Shortlisted"><span className="pc-star pc-star-mark" role="img" aria-label="Shortlisted"><Star aria-hidden="true" className="h-3.5 w-3.5" fill="currentColor" /></span></Hint> : null}
    </div>
  </article>;
}
