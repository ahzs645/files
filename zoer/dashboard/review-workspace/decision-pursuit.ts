import { ACTIVE_PURSUIT_STAGES, type PursuitStage } from '../procurement/state-contract';
import { withClosedReason } from '../procurement/pursuit-tasks';

/** The pursuit as the decision form sees it; null when the notice is not in Pursuits. */
export type DecisionPursuit = { stage: PursuitStage; version: number; notes: string } | null;
/** Stage a notice joins Pursuits at when someone records Pursue: the first stage where the team works on it. */
export const PURSUE_STAGE: PursuitStage = 'Reviewing';

/**
 * What recording a decision may also do to the notice's pursuit (pure, for tests). Pursue offers to add the notice
 * (or move it on from Watching); No bid on an active pursuit offers to close it or move it back to Watching.
 * Anything else leaves Pursuits alone.
 */
export type PursuitOffer =
  | { kind: 'add'; stage: PursuitStage }
  | { kind: 'advance'; from: PursuitStage; stage: PursuitStage }
  | { kind: 'stop'; from: PursuitStage };
export function pursuitOffer(decision: string, pursuit: DecisionPursuit): PursuitOffer | null {
  if (decision === 'pursue') {
    if (!pursuit) return { kind: 'add', stage: PURSUE_STAGE };
    if (pursuit.stage === 'Watching') return { kind: 'advance', from: pursuit.stage, stage: PURSUE_STAGE };
    return null;
  }
  if (decision === 'no_bid' && pursuit && ACTIVE_PURSUIT_STAGES.includes(pursuit.stage)) return { kind: 'stop', from: pursuit.stage };
  return null;
}

/** For a `stop` offer: close the pursuit with the No bid reason, move it back to Watching, or leave it. */
export type StopChoice = 'close' | 'watch' | 'keep';

/** The `pursuit.upsert` fields to save for an accepted offer, or null when nothing should change. */
export function pursuitChange(offer: PursuitOffer | null, accepted: boolean, stop: StopChoice, pursuit: DecisionPursuit): { stage: PursuitStage; notes: string; expectedVersion: number } | null {
  if (!offer) return null;
  const notes = pursuit?.notes ?? '', expectedVersion = pursuit?.version ?? 0;
  if (offer.kind === 'stop') {
    if (stop === 'close') return { stage: 'Closed', notes: withClosedReason(notes, 'no-bid'), expectedVersion };
    if (stop === 'watch' && offer.from !== 'Watching') return { stage: 'Watching', notes, expectedVersion };
    return null;
  }
  return accepted ? { stage: offer.stage, notes, expectedVersion } : null;
}

/** What the decision form says it will do, and then did. */
export function pursuitOfferText(offer: PursuitOffer): string {
  switch (offer.kind) {
    case 'add': return `Also add to Pursuits (${offer.stage})`;
    case 'advance': return `Also move the pursuit from ${offer.from} to ${offer.stage}`;
    case 'stop': return `This notice is in Pursuits (${offer.from}).`;
  }
}
export function pursuitDoneText(change: { stage: PursuitStage }, offer: PursuitOffer): string {
  if (offer.kind === 'add') return `Decision recorded and added to Pursuits (${change.stage}). Nothing was submitted.`;
  if (change.stage === 'Closed') return 'Decision recorded and the pursuit closed as No bid. Nothing was submitted.';
  return `Decision recorded and the pursuit moved to ${change.stage}. Nothing was submitted.`;
}
