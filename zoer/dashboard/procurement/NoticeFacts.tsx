import { Hint } from '../host-ui';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { awardDateCell } from '../award-dates';
import { awardMoney } from '../bid-columns';
import { cardDeadline } from '../review-workspace/deadline-text';
import { headerMoney, noticeKey, readFacts, readStageRuns, stageStatus } from '../review-workspace/notice-queries';
import { buyerValue, documentCounts, documentSummary, latestReview, listedDocumentsText } from './ai';
import { deadlineLabel } from './catalog';
import { rowStatus } from './display';
import { placeHow, placeText } from './NoticeEnrichment';
import { cleanRegionText } from './region';

/** Budget from extracted facts (buyer budget / estimated value only) when the review workspace has a current extraction. */
function useFactMoney(id: string, enabled: boolean) {
  const runs = useQuery({ queryKey: noticeKey(id, 'runs'), enabled, queryFn: () => readStageRuns(id) });
  const run = runs.data ? stageStatus(runs.data, 'extract').current : null;
  const facts = useQuery({ queryKey: noticeKey(id, 'facts', run?.id), enabled: enabled && !!run, queryFn: () => readFacts(id, run!.id) });
  return run && facts.data ? headerMoney(facts.data, true) : null;
}

/** The notice's key facts and description: the first thing on the Decision tab, above the review workspace, on every width. */
export function NoticeFacts({ id, record, reviews, documents, workspace }: { id: string; record: any; reviews: any[]; documents: Parameters<typeof documentCounts>[0]; workspace: boolean }) {
  const data = record.data, award = record.kind === 'award', review = latestReview(reviews);
  // One deadline format (list rows use the same): "Closes Tue, Dec 1 · 4 days left" / "Closed Oct 2"; award dates as the awards table shows them.
  const closing = cardDeadline(data.closingAt ?? data.closingDate ?? data.closingDateRaw, 'opportunity', Date.now()), awarded = awardDateCell(data.awardDate);
  const contract = award ? awardMoney(data.contractValue, data.currency) : '—';
  const factMoney = useFactMoney(id, workspace && !award);
  // Extracted facts win over the legacy review: only buyer budget / estimated value may fill the budget line.
  const budget = award ? null : factMoney ? { label: factMoney.headline.length === 1 ? factMoney.headline[0].label : factMoney.headline.length ? 'Buyer budget / estimated value' : 'Budget', text: factMoney.headline.length ? factMoney.headline.map(line => factMoney.headline.length > 1 ? `${line.label}: ${line.text}` : line.text).join('; ') : factMoney.text, ai: true, others: factMoney.others.map(line => ({ label: line.label, text: line.text })) } : buyerValue(review);
  const [more, setMore] = useState(false);
  const description = String(data.sourceDescriptionText || data.descriptionText || data.opportunityDescription || '');
  const region = cleanRegionText(data.region ?? data.issuingLocation);
  const facts: [string, string, string?][] = [
    award ? ['Awarded', awarded.future ? `${awarded.text} · after today, check the source` : awarded.text === '—' ? 'Not provided' : awarded.text] : ['Deadline', closing.text, closing.tone || undefined],
    ...(budget ? [[budget.label, budget.text, budget.ai ? 'ai' : undefined] as [string, string, string?], ...budget.others.map(o => [o.label, o.text, 'ai'] as [string, string, string?])] : [['Contract value', contract === '—' ? 'Not disclosed' : contract] as [string, string]]),
    ['Buyer', String(data.issuedBy || data.issuingOrganization || 'Not provided')],
    ...(award ? [['Supplier', String(data.successfulSupplier || 'Not provided')] as [string, string]] : [['Status', (status => `${status.text}${typeof data.status === 'string' && data.status.trim() && data.status.trim().toLowerCase() !== status.text.toLowerCase() ? ` · source says “${data.status.trim()}”` : ''}`)(rowStatus(data.status, data.closingAt ?? data.closingDate ?? data.closingDateRaw, record.kind))] as [string, string]]),
    ...(award ? [] : [['Place', placeText(data.place) || 'Not identified'] as [string, string]]),
    // The source's own region (CanadaBuys delivery regions), unless it only repeats the place.
    ...(!award && region && !data.regionFromPlace && region !== data.place?.municipality && region !== data.place?.regionalDistrict ? [['Region', region] as [string, string]] : []),
    ['Type', String(data.type || data.opportunityType || 'Not provided')],
    ['Documents', listedDocumentsText(data, documents) ?? documentSummary(documentCounts(documents, data.attachments))],
  ];
  return <div className="pc-notice-section">
    <div className="pc-facts-wrap"><dl className="pc-facts">{facts.map(([label, text, tone]) => <div key={label} data-tone={tone}><dt>{label}{tone === 'ai' ? <span aria-hidden="true"> ✦</span> : null}</dt><dd><Hint content={label === 'Deadline' ? deadlineLabel(data.closingAt ?? data.closingDate ?? data.closingDateRaw) : label === 'Place' && data.place ? placeHow(data.place) : undefined}><span>{text}</span></Hint></dd></div>)}</dl></div>
    {description && <section className="pc-description"><p data-clamped={!more && description.length > 600 || undefined}>{description}</p>{description.length > 600 && <button type="button" className="pc-link-btn" onClick={() => setMore(!more)}>{more ? 'Show less' : 'Show more'}</button>}</section>}
  </div>;
}
