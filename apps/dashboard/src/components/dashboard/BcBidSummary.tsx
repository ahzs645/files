import { useQuery } from "convex/react";
import { api } from "@convex/_generated/api";
import { StatCard } from "./StatCard";

/**
 * One compact row of BC Bid's own numbers (the summary counts BC Bid opportunities only, once per notice):
 * saved, open by the saved records, closing within 7 days (Vancouver days, today through day 7), and issuing
 * organisations. "Open" is what the saved records say, not a live look at BC Bid, so the date of the latest saved
 * change sits under the row; BC Bid records carry no collection time of their own.
 */
export function BcBidSummary() {
  const summary = useQuery(api.dashboard.summary, {}) as { total?: number; open?: number; closingSoon?: number; organizations?: number; lastChangedAt?: string | null } | undefined;
  const value = (n: number | undefined) => (summary ? n ?? 0 : "…");
  const changed = summary?.lastChangedAt ? new Date(summary.lastChangedAt) : null;
  return (
    <section aria-label="BC Bid opportunities" className="space-y-1.5">
      <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
        <StatCard label="BC Bid opportunities saved" value={value(summary?.total)} />
        <StatCard label="Open in saved BC Bid records" value={value(summary?.open)} />
        <StatCard label="Closing within 7 days" value={value(summary?.closingSoon)} />
        <StatCard label="BC Bid issuing organisations" value={value(summary?.organizations)} />
      </div>
      {changed && !Number.isNaN(changed.getTime()) && <p className="text-[12px] text-text-secondary">From saved records; the latest BC Bid record change was saved {changed.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}. Run a collection to refresh them.</p>}
    </section>
  );
}
