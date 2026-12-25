import type { RequirementFilters } from './notice-queries';

/** Cross-tab request from the suggestion card's "Match requirements" action: consumed once by RequirementMatrix. */
const requirementFilterPresets = new Map<string, Partial<RequirementFilters>>();
export function presetRequirementFilter(recordId: string, preset: Partial<RequirementFilters>) { requirementFilterPresets.set(recordId, preset); }
export function consumeRequirementFilterPreset(recordId: string): Partial<RequirementFilters> | null {
  const preset = requirementFilterPresets.get(recordId) ?? null;
  requirementFilterPresets.delete(recordId);
  return preset;
}
