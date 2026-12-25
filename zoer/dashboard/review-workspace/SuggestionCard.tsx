import { Hint } from '../host-ui';
import { Btn } from '@zoer/plugin-ui/controls';
import { useCapabilities } from '../capabilities';
import { Chip, ExpandableList, TONE_MAP } from './decision-parts';
import { DimensionList, toneOf } from './DimensionChips';
import { when, type NoticeTabId } from './notice-queries';
import type { useActiveProfile } from './profile-context';
import type { AssessmentRow } from './queries';
import { presetRequirementFilter } from './requirement-preset';
import { useReviewAction } from './review-action';

// Critical unknowns of the shape "Company evidence unknown for: <requirement>" repeat once per requirement and
// swamp the card; grouped into one line with a link to Requirements. Other unknown kinds stay individually listed.
const COMPANY_UNKNOWN_RE = /^Company evidence unknown for:/;

/** The active profile's assessment: suggested action, dimensions, reasons and unknowns, with the next step each calls for. */
export function SuggestionCard({ recordId, assessment: a, pending, error, profile, onTab, onDecide, onNextStep }: { recordId: string; assessment: AssessmentRow | null; pending: boolean; error: Error | null; profile: ReturnType<typeof useActiveProfile>; onTab(tab: NoticeTabId): void; onDecide(): void; onNextStep(kind: string, title: string): void }) {
  const action = useReviewAction(), { writes } = useCapabilities(), { profileVersionId, active, loading } = profile;
  const suggestion = a?.suggestedAction;
  const companyUnknowns = (a?.criticalUnknowns ?? []).filter(item => COMPANY_UNKNOWN_RE.test(item));
  const otherUnknowns = (a?.criticalUnknowns ?? []).filter(item => !COMPANY_UNKNOWN_RE.test(item));
  const matchRequirements = () => { presetRequirementFilter(recordId, { match: 'none' }); onTab('requirements'); };
  return <section className="rw-panel rw-nd-suggest" data-tone={TONE_MAP[a ? toneOf(a.suggestedAction) : 'neutral']} id={`rw-suggestion-${recordId}`} tabIndex={-1} aria-labelledby={`rw-suggest-${recordId}`}>
    <div className="rw-panel-head"><h3 id={`rw-suggest-${recordId}`} className="rw-nd-eyebrow">AI suggestion · not a decision</h3>{active && <span className="rw-note">for {active.name} · v{active.version}</span>}</div>
    {pending ? <p className="rw-muted" role="status">Loading assessment…</p> : error ? <p className="rw-error" role="alert">Could not load the assessment: {error.message}</p> : a ? <>
      <p className="rw-nd-action"><Chip value={a.suggestedAction} /></p>
      <DimensionList assessment={a} />
      <ExpandableList items={a.reasons} label={n => `Show all ${n} reasons`} />
      {(companyUnknowns.length > 0 || otherUnknowns.length > 0) && <>
        <h4 className="rw-subhead">Critical unknowns</h4>
        {companyUnknowns.length > 0 && <p className="rw-nd-unknown-group">{companyUnknowns.length} requirement{companyUnknowns.length === 1 ? '' : 's'} {companyUnknowns.length === 1 ? 'has' : 'have'} no linked company evidence. <Btn size="sm" variant="ghost" onClick={matchRequirements}>Match requirements</Btn></p>}
        <ExpandableList items={otherUnknowns} label={n => `Show all ${n} unknowns`} />
      </>}
      <Hint content={`Assessed ${when(a.createdAt)} for ${active ? `${active.name} v${active.version}` : 'no company profile'} · policy ${a.policyVersion}`}><p className="rw-nd-meta">Assessed {when(a.createdAt)}{a.freshness === 'stale' ? ' · evidence changed since' : ''}</p></Hint>
    </> : <>
      <p className="rw-nd-action"><span className="rw-chip" data-tone="neutral"><b>Not assessed for this profile</b></span></p>
      <p className="rw-note">{active ? `No current assessment exists for ${active.name} v${active.version}. Another profile’s assessment is never shown in its place.` : 'Choose a profile in “Assess as” to assess eligibility.'}</p>
    </>}
    <div className="rw-actions">
      {writes && <><Btn size="sm" variant="secondary" disabled={!!action.busy || loading} loading={action.busy === 'assess'} onClick={() => void action.run('assess', { op: 'assess', recordId, profileVersionId }, 'Assessment updated from the current evidence.')}>{a ? 'Re-assess' : 'Assess for this profile'}</Btn>
      {(suggestion === 'needs_information' || !a) && <Btn size="sm" variant="ghost" onClick={() => onNextStep('acquire_evidence', 'Acquire missing evidence')}>Create evidence task</Btn>}
      {(suggestion === 'investigate' || suggestion === 'consider_partner') && <Btn size="sm" variant="ghost" onClick={() => onNextStep('resolve_gap', suggestion === 'consider_partner' ? 'Confirm a partner for the remediable gaps' : 'Resolve open requirement gaps')}>Create gap task</Btn>}
      {(suggestion === 'ready_for_human_decision' || suggestion === 'decline' || suggestion === 'archive_or_monitor') && <Btn size="sm" variant="ghost" onClick={onDecide}>Record your decision</Btn>}</>}
      <Btn size="sm" variant="ghost" onClick={() => onTab('requirements')}>Inspect requirements</Btn>
    </div>
    {action.error && <p role="alert" className="rw-error">{action.error}</p>}{action.done && <p role="status" className="rw-note">{action.done}</p>}
  </section>;
}
