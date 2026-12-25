import { useQuery } from '@tanstack/react-query';
import { host } from '../bridge';
import { runProcurementAction } from '../procurement/state-client';
import { sql } from '../procurement/display';
import { plural } from '../format';
import { REVIEW_KEY } from './actions';
import { placeholders } from './queries';

/** What people recorded on a notice's current extraction, which a new extraction replaces with new rows. */
export interface ReviewedWork { notices: number; reviews: number; matches: number }
export const REVIEWED_WORK_SQL = (count: number) => `SELECT s.record_id AS id, (SELECT count(*) FROM procurement_review_state v WHERE v.target_id IN (SELECT q.id FROM procurement_requirements q WHERE q.stage_run_id=s.id) OR v.target_id IN (SELECT f.id FROM procurement_facts f WHERE f.stage_run_id=s.id)) AS reviews, (SELECT count(*) FROM procurement_matches m WHERE m.requirement_id IN (SELECT q.id FROM procurement_requirements q WHERE q.stage_run_id=s.id)) AS matches FROM procurement_stage_runs s WHERE s.stage='extract' AND s.is_current=1 AND s.record_id IN (${placeholders(count)})`;

export async function readReviewedWork(ids: string[], read: typeof sql = sql): Promise<ReviewedWork> {
  const work = { notices: 0, reviews: 0, matches: 0 };
  for (let i = 0; i < ids.length; i += 150) {
    const chunk = ids.slice(i, i + 150);
    for (const row of await read(REVIEWED_WORK_SQL(chunk.length), chunk)) {
      const reviews = Number(row.reviews) || 0, matches = Number(row.matches) || 0;
      if (reviews || matches) { work.notices++; work.reviews += reviews; work.matches += matches; }
    }
  }
  return work;
}

/** Whether this Zoer moves reviews and matches to a new extraction. Asked only when there is something to lose. */
async function readCarriesReviews(): Promise<boolean> {
  const run = await runProcurementAction('procurement.workspace', {});
  const output = run?.output ?? (await host('state')).runs?.find((item: any) => item.id === run?.id)?.output;
  return output?.capabilities?.carriesReviews === true;
}

export const workText = (work: ReviewedWork) => [work.reviews && plural(work.reviews, 'review'), work.matches && plural(work.matches, 'company match', 'company matches')].filter(Boolean).join(' and ');
/** The line beside "Extract requirements": what a new extraction does to work already recorded. Empty when there is none. */
export function rerunText(work: ReviewedWork | undefined, carries: boolean | undefined): { text: string; warn: boolean } | null {
  if (!work || (!work.reviews && !work.matches)) return null;
  const what = `${workText(work)}${work.notices > 1 ? ` on ${plural(work.notices, 'notice')}` : ''}`;
  if (carries === undefined) return { text: `${what} recorded on the current extraction. Checking whether Zoer can carry them over…`, warn: false };
  return carries ? { text: `A new extraction keeps your ${what}. Anything the AI now words differently comes back for you to confirm.`, warn: false }
    : { text: `A new extraction would leave your ${what} behind on the earlier run. Update Zoer first: newer versions carry them over.`, warn: true };
}

export function useRerunNote(ids: string[], enabled = true) {
  const work = useQuery({ queryKey: [...REVIEW_KEY, 'reviewed-work', ...ids.slice(0, 3), ids.length], enabled: enabled && ids.length > 0, queryFn: () => readReviewedWork(ids) });
  const carries = useQuery({ queryKey: ['procurement-carries-reviews'], enabled: enabled && !!(work.data?.reviews || work.data?.matches), staleTime: Infinity, retry: false, queryFn: () => readCarriesReviews().catch(() => false) });
  return rerunText(work.data, carries.data);
}

/** The "Earlier reviews: 3 kept, 1 to confirm." sentence Zoer adds to an extraction's summary. */
export const carriedSentence = (summary: string | null | undefined) => /Earlier reviews: [^\n]*?\.(?=\s|$)/.exec(summary ?? '')?.[0] ?? '';
