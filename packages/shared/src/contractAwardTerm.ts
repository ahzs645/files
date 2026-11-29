/**
 * Contract term of a saved award: start and end as the source publishes them, and a status derived from today's date.
 *
 * - `contractEnd` is a published end date (CanadaBuys). `contractEndEstimate` is award date + "Duration in months"
 *   (bids&tenders publishes a duration, never an end date); the status says when it rests on that estimate.
 * - `contractCancelled` (the award was cancelled) and `contractTerminated` (the latest amendment is a termination) are
 *   the source's own statements. A record with neither an end nor an estimate is `unknown`, never "active".
 * - Nothing is stored from this: the status changes with the date, so readers derive it.
 */
export type ContractTermStatus = 'active' | 'expiring-soon' | 'ended' | 'cancelled' | 'unknown';
export const CONTRACT_EXPIRING_DAYS = 90;

export interface ContractTermFields {
  contractStart?: unknown; contractEnd?: unknown; contractEndEstimate?: unknown;
  contractCancelled?: unknown; contractTerminated?: unknown;
}
export interface ContractTerm {
  status: ContractTermStatus;
  start: string | null;
  end: string | null;
  /** True when `end` is award date + duration, not a published end date. */
  estimated: boolean;
  /** Whole days from `today` to `end` (negative once ended); null without an end. */
  daysLeft: number | null;
}

/** A real calendar date written `YYYY-MM-DD` (time ignored), else null. */
export function calendarDay(value: unknown): string | null {
  const match = typeof value === 'string' ? /^(\d{4})-(\d{2})-(\d{2})/.exec(value.trim()) : null;
  if (!match) return null;
  const day = `${match[1]}-${match[2]}-${match[3]}`, date = new Date(`${day}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === day ? day : null;
}

const dayNumber = (day: string) => Date.parse(`${day}T00:00:00Z`) / 86_400_000;

/** `day` plus whole months, clamped to the month's last day (Jan 31 + 1 month = Feb 28/29). */
export function addMonths(day: string, months: number): string | null {
  const start = calendarDay(day);
  if (!start || !Number.isInteger(months) || months < 0 || months > 1200) return null;
  const [year, month, date] = start.split('-').map(Number);
  const target = new Date(Date.UTC(year, month - 1 + months, 1));
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(date, last));
  return target.toISOString().slice(0, 10);
}

export function contractTerm(record: ContractTermFields, today: string, expiringDays = CONTRACT_EXPIRING_DAYS): ContractTerm {
  const start = calendarDay(record.contractStart), published = calendarDay(record.contractEnd), estimate = calendarDay(record.contractEndEstimate);
  const end = published ?? estimate, estimated = !published && !!estimate;
  const now = calendarDay(today);
  const daysLeft = end && now ? Math.round(dayNumber(end) - dayNumber(now)) : null;
  const status: ContractTermStatus = record.contractCancelled === true ? 'cancelled'
    : record.contractTerminated === true ? 'ended'
    : daysLeft === null ? 'unknown'
    : daysLeft < 0 ? 'ended'
    : daysLeft <= expiringDays ? 'expiring-soon' : 'active';
  return { status, start, end, estimated, daysLeft };
}

export const CONTRACT_TERM_LABELS: Record<ContractTermStatus, string> = {
  active: 'Active', 'expiring-soon': 'Expiring soon', ended: 'Ended', cancelled: 'Cancelled', unknown: 'Term unknown',
};
