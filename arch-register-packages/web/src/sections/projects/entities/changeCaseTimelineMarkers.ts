import type { Milestone } from '@arch-register/api-types/milestoneContract';
import type { AsOfMarker } from '../../../components/timeline/TimelineStrip';
import {
  getSnapshotEffectiveDate,
  type ChangeCaseMemberEntry
} from '../../entities/components/snapshotDisplay';

/**
 * Counts planned and applied change-case members per date, for the "browse as of date" strip.
 * Applied cases sit on the day they were applied, planned cases on their effective date. Changes
 * with neither have no position on the strip and are skipped.
 */
export const buildTimelineMarkers = (
  entries: ChangeCaseMemberEntry[],
  milestonesById: Map<string, Milestone>
): AsOfMarker[] => {
  const markers = new Map<string, AsOfMarker>();
  for (const entry of entries) {
    const date =
      entry.changeCase.applied_at?.slice(0, 10) ??
      getSnapshotEffectiveDate(entry.changeCase, milestonesById);
    if (!date) continue;
    const type = entry.changeCase.status === 'applied' ? 'applied' : 'future_update';
    const key = `${date}|${type}`;
    const marker = markers.get(key);
    if (marker) marker.count += 1;
    else markers.set(key, { date, type, count: 1 });
  }
  return [...markers.values()];
};
