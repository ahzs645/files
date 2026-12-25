import { useState } from 'react';
import { Btn } from '@zoer/plugin-ui/controls';
import { host } from '../bridge';
import { useCapabilities } from '../capabilities';
import { when as formatWhen } from '../format';
import type { NoticeTabId } from '../review-workspace/notice-queries';
import { AskAiVerdict } from './AskAiVerdict';
import { LabelChips } from './AiResult';
import { ago, coverageText, latestEvidence, latestReview } from './ai';
import { NoticeContacts, PossibleDuplicates, noticeSummary } from './NoticeEnrichment';

/** AI summary, bid/no-bid, contacts, possible duplicates and tags, below the decision workspace. */
export function NoticeOverview({ id, record, reviews, tags, onTab, onSaved }: { id: string; record: any; reviews: any[]; tags: string[]; onTab(tab: NoticeTabId): void; onSaved(): void }) {
  const data = record.data, award = record.kind === 'award';
  const review = latestReview(reviews), verdict = latestEvidence(reviews, 'bid-no-bid');
  const [editing, setEditing] = useState(false), [draft, setDraft] = useState(tags.join(', ')), [saving, setSaving] = useState(false), [error, setError] = useState('');
  const { writes, ai } = useCapabilities();
  const saveTags = async (next = draft.split(',')) => {
    setSaving(true); setError('');
    try { await host('catalog.tags', { id, tags: [...new Set(next.map(t => t.trim()).filter(Boolean))] }); setEditing(false); onSaved(); }
    catch (e) { setError((e as Error).message); } finally { setSaving(false); }
  };
  return <div className="pc-notice-section">
    {review ? <section className="pc-card" aria-label="AI summary">
      <header><h3>AI summary</h3><span className="pc-card-links">{writes && (review.result.labels ?? []).some((label: string) => !tags.includes(label)) && <button type="button" className="pc-link-btn" disabled={saving} onClick={() => void saveTags([...tags, ...(review.result.labels ?? [])])}>Save as tags</button>}{ai && <button type="button" className="pc-link-btn" onClick={() => onTab('ai')}>Details</button>}</span></header>
      <p>{review.result.summary}</p><LabelChips labels={review.result.labels ?? []} />
      <p className="pc-card-meta">{[review.model, ago(review.created_at), coverageText(review)].filter(Boolean).join(' · ')}</p>
    </section> : writes && ai && <p className="pc-card-meta pc-ai-pointer">No AI summary yet. <button type="button" className="pc-link-btn" onClick={() => onTab('ai')}>Ask AI</button> can summarize and tag this notice.</p>}
    {verdict && <AskAiVerdict id={id} verdict={verdict} onOpen={ai ? () => onTab('ai') : undefined} />}
    <NoticeContacts contacts={data.contacts} />
    {!award && <PossibleDuplicates notice={noticeSummary(id, record)} />}
    <section className="pc-tags" aria-label="Tags"><h3>Tags</h3>
      {writes && editing ? <div className="pc-tag-editor"><input aria-label="Tags, comma-separated" value={draft} onChange={e => setDraft(e.target.value)} placeholder="e.g. shortlist-q4, partner: Dominion" /><Btn size="sm" disabled={saving} onClick={() => void saveTags()}>{saving ? 'Saving…' : 'Save'}</Btn><Btn size="sm" variant="ghost" onClick={() => { setEditing(false); setDraft(tags.join(', ')); }}>Cancel</Btn></div>
        : <div className="pc-tag-list">{tags.map(tag => <span key={tag} className="pc-tag">{tag}</span>)}{writes ? <button type="button" className="pc-link-btn" onClick={() => setEditing(true)}>{tags.length ? 'Edit' : 'Add tags'}</button> : !tags.length && <span className="pc-card-meta">No tags.</span>}</div>}
      {error && <p role="alert">{error}</p>}
</section>
    {(data.sourceFileName || data.importedAt) && <p className="procurement-coverage">Imported {formatWhen(data.importedAt, Date.now(), 'at an unrecorded time')}{data.sourceFileName ? ` from ${data.sourceFileName}` : ''}</p>}
  </div>;
}
