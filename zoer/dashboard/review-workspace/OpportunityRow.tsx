import { Hint } from '../host-ui';
import { sourceName } from '../procurement/display';
import { deadlineBlock } from './deadline-text';
import { RouteLink } from '../ui/RouteLink';

/** The fields Home's opportunity rows read. */
export interface OpportunityRowData { id: string; title?: string | null; buyer?: string | null; closing?: unknown; sourceId?: string | null; type?: string | null; /** Amendments the source counts on the notice (BC Bid); shown so two postings of one opportunity can be told apart. */ amendments?: unknown; pursued?: boolean; shortlisted?: boolean }

/** "2 days", "9 days" under a date; today and tomorrow are named by the day itself. */
const daysText = (days: number) => days === 1 ? '1 day' : `${days} days`;

/**
 * One opportunity on Home: a leading block that says when it closes, the title, who issued it and what kind of
 * notice it is, then its source and whether it is pursued or shortlisted. The whole row opens the opportunity.
 * `lead="time"` is for lists already grouped by day (the agenda): the block shows the closing time instead of the date;
 * `lead="none"` leaves the block out, for a day on which no source gave a time.
 * `source="meta"` puts the source in the text line instead of a chip, for narrow columns.
 */
export function OpportunityRow({ row, asOf, lead = 'date', source = 'chip', to }: { row: OpportunityRowData; asOf: number; lead?: 'date' | 'time' | 'none'; source?: 'chip' | 'meta' | 'none'; to?: string }) {
  const when = deadlineBlock(row.closing, asOf), name = row.sourceId ? sourceName(row.sourceId) : '';
  // A date-only deadline has no verified closing time: the block says so instead of implying the whole day.
  const top = !when.known ? 'No date' : lead === 'time' ? (when.time || 'Date only') : when.day;
  const bottom = !when.known || lead === 'time' ? '' : when.days !== null && when.days >= 2 ? daysText(when.days) : when.time;
  const amended = typeof row.amendments === 'number' && row.amendments > 0 ? `Amendment ${row.amendments}` : '';
  const tag = row.pursued ? 'Pursuing' : row.shortlisted ? 'Shortlisted' : '';
  const meta = [row.buyer, row.type, amended, source === 'meta' ? name : ''].filter(Boolean).join(' · ');
  const spoken = [row.title || row.id, !when.known ? 'no closing date' : `closes ${when.day}${when.time ? `, ${when.time}` : ''}`, tag].filter(Boolean).join(', ');
  return <li className="rw-opp" data-tone={when.tone || undefined}>
    <RouteLink to={to ?? `/procurement?notice=${encodeURIComponent(row.id)}`} className={lead === 'none' ? 'rw-opp-link rw-opp-nolead' : 'rw-opp-link'} label={spoken}>
      {lead !== 'none' && <Hint content={when.detail || undefined}><span className="rw-opp-when" data-lead={lead} data-known={(when.known && (lead === 'date' || !!when.time)) || undefined}><b>{top}</b>{bottom && <small>{bottom}</small>}</span></Hint>}
      <span className="rw-opp-body">
        <span className="rw-opp-title">{row.title || row.id}</span>
        {meta && <span className="rw-opp-meta">{meta}</span>}
      </span>
      {(tag || (source === 'chip' && name)) && <span className="rw-opp-side">
        {tag && <b className="rw-opp-tag" data-kind={row.pursued ? 'pursued' : 'shortlisted'}>{tag}</b>}
        {source === 'chip' && name && <span className="pc-tag rw-opp-source" data-source={row.sourceId || undefined}>{name}</span>}
      </span>}
    </RouteLink>
  </li>;
}
