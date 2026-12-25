import { useQuery } from '@tanstack/react-query';
import { plural, count } from '../format';
import { sql } from '../procurement/display';

/** Characters of saved text in the chosen notices' files, and how many files have any. */
const SIZE_SQL = (n: number) => `SELECT count(*) AS files, coalesce(sum(length(text)),0) AS characters FROM documents WHERE status='downloaded' AND length(text)>0 AND record_id IN (${Array.from({ length: n }, () => '?').join(',')})`;

export function estimateText(notices: number, files: number, characters: number, documents: boolean): string {
  if (!notices) return '';
  const pages = Math.round(characters / 3000);
  return `Reads ${plural(notices, 'notice')}${!documents ? ' without files' : files ? ` and ${plural(files, 'file')} (about ${count(Math.max(1, pages))} ${pages <= 1 ? 'page' : 'pages'} of text)` : '; none has a file with readable text'}. Unchanged notices reuse their last result unless you re-run them.`;
}
/** How much a prompt review is about to read, so a large selection is no surprise. */
export function useReviewEstimate(ids: string[], documents: boolean): string {
  const size = useQuery({ queryKey: ['procurement', 'review-size', ids], enabled: ids.length > 0 && documents, staleTime: 60_000, queryFn: async () => (await sql(SIZE_SQL(ids.length), ids))[0] ?? null });
  if (!ids.length || (documents && !size.data)) return '';
  return estimateText(ids.length, Number(size.data?.files) || 0, Number(size.data?.characters) || 0, documents);
}
