import { useEffect, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Btn } from '@zoer/plugin-ui/controls';
import { Columns3 } from 'lucide-react';
import { EmptyState } from '../host-ui';
import { count, plural } from '../format';
import { navigatePlugin } from '../navigation';
import { useCapabilities } from '../capabilities';
import { sourceName, sql } from '../procurement/display';
import { REVIEW_KEY } from './actions';
import { toneOf } from './DimensionChips';
import { DeadlineCell, EvidenceScopeCell } from './OpportunityColumns';
import { budgetText, readCompareExtras, readRowReview, type CompareExtras, type RowReview } from './opportunity-queries';
import { label, placeholders, type AssessmentRow } from './queries';
import { recordColumns } from './queue';
import { readNoticeFieldValues } from './fields-queries';
import { KEY_FACTS, keyFacts, type KeyFact } from './key-facts';
import { ProfilePicker } from './ProfilePicker';
import { BASIC_SQL } from './selection';
import { ComparePicker } from './ComparePicker';
import './review.css';

import { COMPARE_MAX, COMPARE_MIN, compareReady } from './compare-rule';
export { COMPARE_MAX, COMPARE_MIN, compareReady };

/** The one empty state for Compare without a usable selection: choose here, or make the selection in Browse. */
export function CompareEmpty({ selected }: { selected: number }) {
  return <div className="rw-cp-empty">
    <EmptyState icon={<Columns3 aria-hidden="true" />} title={`Choose ${COMPARE_MIN}–${COMPARE_MAX} opportunities to compare`}
      description={`Add them below, or select them in Browse and choose Compare.${selected ? ` ${plural(selected, 'opportunity', 'opportunities')} selected so far.` : ''}`}
      action={<Btn variant="secondary" onClick={() => navigatePlugin('/procurement')}>Open Browse</Btn>} />
    <ComparePicker />
  </div>;
}
const NOT_ASSESSED = 'Not assessed for this profile';

type Row = { basics: any; review?: RowReview; extras?: CompareExtras; more?: { type: string | null; place: string | null }; facts?: KeyFact[] | null };
const c = recordColumns();
/** Type and place, read beside BASIC_SQL: the place a notice is tagged with, else the source's region text. */
const MORE_SQL = (count: number) => `SELECT id, coalesce(${c.field('type')}, ${c.field('opportunityType')}) AS type, coalesce(${c.field('place.municipality')}, ${c.field('place.regionalDistrict')}, ${c.field('region')}, ${c.field('issuingLocation')}) AS place FROM records WHERE id IN (${placeholders(count)})`;
async function readCompare(ids: string[], profileVersionId: string | null, workspace: boolean) {
  const [basics, more, review, extras, facts] = await Promise.all([
    sql(BASIC_SQL(ids.length), ids), sql(MORE_SQL(ids.length), ids), readRowReview(ids, profileVersionId, workspace),
    workspace ? readCompareExtras(ids, profileVersionId) : Promise.resolve(new Map<string, CompareExtras>()),
    // Key terms come from each notice's extracted fields (at most four notices, one read each).
    workspace ? Promise.all(ids.map(id => readNoticeFieldValues(id).then(values => values ? keyFacts(values) : null))) : Promise.resolve(ids.map(() => null)),
  ]);
  const byId = new Map(basics.map(row => [row.id, row])), moreById = new Map(more.map(row => [row.id, row]));
  return ids.filter(id => byId.has(id)).map(id => ({ basics: byId.get(id), review: review.get(id), extras: extras.get(id), more: moreById.get(id), facts: facts[ids.indexOf(id)] }) as Row);
}

/**
 * 2–4 notices side by side against one profile version. Row labels are stable dimensions, never model field names.
 * Every assessment shown must belong to the same profile version; otherwise the comparison is refused.
 */
export function Compare({ ids, profileVersionId, profileText, workspace, onOpen, onEvidence }: { ids: string[]; profileVersionId: string | null; profileText: string; workspace: boolean; onOpen: (id: string) => void; onEvidence: (ids: string[]) => void }) {
  const valid = compareReady(ids), [editing, setEditing] = useState(false);
  // Choosing "Compare" in the picker changes the ids; the picker closes with the new comparison.
  const key = ids.join(','); useEffect(() => setEditing(false), [key]);
  const data = useQuery({ queryKey: [...REVIEW_KEY, 'compare', ids, profileVersionId, workspace], enabled: valid, queryFn: () => readCompare(ids, profileVersionId, workspace) });
  const { writes } = useCapabilities();
  const asOf = Date.now();
  if (!valid) return <CompareEmpty selected={ids.length} />;
  if (data.isPending) return <p role="status" className="rw-o-muted">Loading comparison…</p>;
  if (data.isError) return <p role="alert" className="rw-error">Could not load the comparison: {data.error.message} <button type="button" onClick={() => void data.refetch()}>Retry</button></p>;
  const rows = data.data;
  const mixed = rows.some(row => row.review?.assessment && (row.review.assessment.profileVersionId ?? null) !== profileVersionId);
  if (mixed) return <p role="alert" className="rw-error">These assessments come from different company profiles, so they cannot be compared as one. Choose one profile and reload.</p>;
  const a = (row: Row) => row.review?.assessment ?? null;
  const dim = (key: keyof AssessmentRow) => (row: Row) => { const value = a(row)?.[key]; return a(row) ? <span className="rw-chip" data-tone={toneOf(value)}><b>{label(value)}</b></span> : <span className="rw-o-muted">{workspace ? NOT_ASSESSED : 'Needs the review workspace'}</span>; };
  const lines = (list: string[]) => <span className="rw-o-stack">{list.map((text, i) => <span key={i}>{text}</span>)}</span>;
  const muted = (text: string) => <span className="rw-o-muted">{text}</span>;
  // Key terms: a row for each one any notice states; "not found" only means the extracted documents don't say.
  const factRow = (name: string): [string, (row: Row) => ReactNode] => [name, row => {
    if (!workspace) return muted('Needs the review workspace');
    if (!row.extras?.extracted) return muted('Not extracted yet');
    const fact = row.facts?.find(item => item.label === name);
    return fact ? lines([fact.text, ...(fact.conflicting ? ['Sources disagree; check the notice'] : []), ...(fact.lots > 1 ? [`${fact.lots} lots; this is the first`] : [])]) : muted('Not found in the extracted documents');
  }];
  const factNames = KEY_FACTS.map(entry => entry.label).filter(name => rows.some(row => row.facts?.some(item => item.label === name)));
  const documents = (row: Row) => { const e = row.review?.evidence; if (!e) return muted('Not checked'); return e.downloaded ? lines([`${count(e.downloaded)} saved`, `${count(e.usable)} with readable text${e.pending ? ` · ${count(e.pending)} pending` : ''}`]) : muted('None saved'); };
  // Six "Not assessed" rows say less than one: without any assessment, one row says so and how to get one.
  const assessed = rows.some(row => a(row));
  const assessment: [string, (row: Row) => ReactNode][] = assessed ? [
    ['Work fit', dim('relevance')], ['Eligibility', dim('eligibility')], ['Delivery', dim('delivery')], ['Response time', dim('response')], ['Commercial', dim('commercial')],
    ['Next action (AI suggestion)', row => a(row) ? lines([label(a(row)!.suggestedAction), ...(a(row)!.freshness === 'stale' ? ['Evidence changed; reconfirm'] : [])]) : muted(NOT_ASSESSED)],
  ] : [['Profile assessment', () => muted(workspace ? `${NOT_ASSESSED}. Run Triage or Extract requirements, or choose another profile above.` : 'Needs the review workspace')]];
  const dimensions: [string, (row: Row) => ReactNode][] = [
    ['Buyer', row => row.basics.buyer || 'Buyer not provided'],
    ['Opportunity type', row => row.more?.type || muted('Not stated')],
    ['Place', row => row.more?.place || muted('Not stated')],
    ['Source and source status', row => `${sourceName(row.basics.sourceId)} · ${row.basics.status || 'Status not provided'}`],
    ['Deadline state', row => <DeadlineCell raw={row.basics.deadline} kind={row.basics.kind} asOf={asOf} />],
    ['Saved documents', documents],
    ['Budget (buyer budget or estimate)', row => lines(workspace ? budgetText(row.extras) : ['Needs the review workspace'])],
    ...factNames.map(factRow),
    ['Mandatory requirements', row => !workspace ? 'Needs the review workspace' : !row.extras?.extracted ? 'Not extracted yet · not proof there are none' : lines([`${count(row.extras.mandatory)} extracted`, row.extras.unresolved === null ? `Unresolved: ${NOT_ASSESSED.toLowerCase()}` : `${count(row.extras.unresolved)} not yet supported for this profile`])],
    ...assessment,
    ['Evidence scope', row => <EvidenceScopeCell review={row.review} />],
    ['Human decision', row => !workspace ? 'Needs the review workspace' : row.review?.decision ? lines([label(row.review.decision.decision), row.review.decision.createdAt.slice(0, 10), ...(row.review.decision.needsReconfirmation ? ['Evidence changed; reconfirm'] : [])]) : 'No decision recorded'],
  ];
  return <section className="rw-panel" aria-labelledby="rw-cmp-title">
    <header>
      <h2 id="rw-cmp-title">Compare {plural(rows.length, 'opportunity', 'opportunities')}</h2>
      <p>Assessments use {profileText}. Unknowns stay unknown.</p>
      <div className="procurement-actions rw-cmp-actions">
        {workspace && <ProfilePicker />}
        <Btn size="sm" variant="secondary" aria-expanded={editing} onClick={() => setEditing(!editing)}>{editing ? 'Done editing' : 'Edit selection'}</Btn>
        {writes && <Btn size="sm" variant="secondary" disabled={rows.length > 3} tooltip={rows.length > 3 ? 'Ask AI compares up to 3 notices' : 'An AI comparison of these notices from their saved text and documents'} onClick={() => onEvidence(rows.map(row => row.basics.id))}>Ask AI to compare</Btn>}
      </div>
    </header>
    {editing && <ComparePicker />}
    {rows.length < ids.length && <p className="rw-warn">{ids.length - rows.length} selected notice(s) are no longer in the catalog.</p>}
    <div className="rw-o-scroll" tabIndex={0} role="region" aria-label="Notice comparison">
      <table className="rw-cmp">
        <thead><tr><th scope="col">Dimension</th>{rows.map(row => <th scope="col" key={row.basics.id}><button type="button" className="pc-row-title" onClick={() => onOpen(row.basics.id)}>{row.basics.title || 'Untitled notice'}</button></th>)}</tr></thead>
        <tbody>{dimensions.map(([name, render]) => <tr key={name}><th scope="row">{name}</th>{rows.map(row => <td key={row.basics.id}>{render(row)}</td>)}</tr>)}</tbody>
      </table>
    </div>
  </section>;
}
