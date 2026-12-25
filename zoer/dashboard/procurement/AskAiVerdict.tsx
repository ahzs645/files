import { useQuery } from '@tanstack/react-query';
import { useReviewWorkspace } from '../review-workspace/actions';
import { noticeKey } from '../review-workspace/notice-queries';
import { useActiveProfile } from '../review-workspace/profile-context';
import { label, readCurrentAssessments } from '../review-workspace/queries';
import { ago, coverageText, verdictText, verdictTone } from './ai';

/** Why an "Ask AI" bid answer no longer speaks for the notice, or empty while nothing newer exists. */
export function supersededText(verdictAt: string, assessment: { suggestedAction: string; createdAt: string } | null): string {
  if (!assessment) return '';
  const newer = Date.parse(assessment.createdAt) > Date.parse(verdictAt);
  return newer ? `A newer AI suggestion above says “${label(assessment.suggestedAction)}”. Go by that one; it uses your company profile and reviewed requirements.`
    : `The AI suggestion above (“${label(assessment.suggestedAction)}”) uses your company profile and reviewed requirements; this answer doesn’t.`;
}

/**
 * The last one-click "Bid / no-bid" answer from Ask AI. It is a separate, simpler answer than the AI suggestion, so it
 * says so, names its model and what it read, and loses its colour once an assessment exists.
 */
export function AskAiVerdict({ id, verdict, onOpen }: { id: string; verdict: any; onOpen?: () => void }) {
  const workspace = useReviewWorkspace(), available = !!workspace.data?.available, { profileVersionId, loading } = useActiveProfile();
  const assessment = useQuery({ queryKey: noticeKey(id, 'assessment', profileVersionId), enabled: available && !loading, queryFn: async () => (await readCurrentAssessments([id], profileVersionId)).get(id) ?? null });
  const answer = verdict.result.fields?.recommendation, note = supersededText(verdict.created_at, assessment.data ?? null), unmatched = Number(verdict.result.unverifiedEvidenceCount) || 0;
  return <section className="pc-card" aria-label="Earlier Ask AI answer">
    <header><h3>Earlier Ask AI answer: bid or no-bid</h3>{onOpen && <button type="button" className="pc-link-btn" onClick={onOpen}>Details</button>}</header>
    <p className="pc-verdict" data-verdict={note || unmatched ? 'neutral' : verdictTone(answer)}>{verdictText(answer)}</p>
    <p>{verdict.result.summary}</p>
    {note && <p className="rw-note">{note}</p>}
    {unmatched > 0 && <p className="rw-warn">{unmatched} of its quotes couldn’t be found in the source text.</p>}
    <p className="pc-card-meta">{[verdict.model, ago(verdict.created_at), coverageText(verdict)].filter(Boolean).join(' · ')}</p>
  </section>;
}
