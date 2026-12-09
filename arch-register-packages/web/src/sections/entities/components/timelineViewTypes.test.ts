import { describe, expect, it } from 'vitest';
import {
  getTimelineConfigDefaults,
  resolveTimelineDateMapping,
  type TimelineConfig
} from './timelineViewTypes';

describe('timeline view configuration defaults', () => {
  it('maps the first two date fields to the start and end axes', () => {
    expect(
      getTimelineConfigDefaults([
        { id: 'start', label: 'Start' },
        { id: 'end', label: 'End' }
      ])
    ).toEqual({
      startFieldId: 'start',
      endFieldId: 'end',
      groupBy: 'snapshot',
      zoom: 'quarter',
      showProjectLanes: true,
      showMilestones: true,
      showAutosaves: true,
      showHorizonBands: true,
      includeUndated: true
    });
  });

  it('uses the only available date field for both axes', () => {
    const defaults = getTimelineConfigDefaults([{ id: 'date', label: 'Date' }]);
    expect(defaults.startFieldId).toBe('date');
    expect(defaults.endFieldId).toBe('date');
  });
});

describe('timeline date mapping resolution', () => {
  const metadataField = { id: '_targetLifecycleDate', label: 'Target Lifecycle Date' };
  const applicationFields = [
    { id: 'go_live', label: 'Go live' },
    { id: 'retire', label: 'Retire' },
    metadataField
  ];
  const capabilityFields = [{ id: 'planned', label: 'Planned' }, metadataField];

  const saved: TimelineConfig = {
    ...getTimelineConfigDefaults(applicationFields),
    startFieldId: 'go_live',
    endFieldId: 'retire'
  };

  it('restores the saved mapping when a type filter is applied and cleared', () => {
    const savedSnapshot = structuredClone(saved);

    // Unfiltered: the saved mapping is used as-is
    expect(resolveTimelineDateMapping(saved, applicationFields, true)).toBe(saved);

    // Filtered to another type: the saved fields are unavailable, so a fallback is rendered
    const filtered = resolveTimelineDateMapping(saved, capabilityFields, true);
    expect(filtered.startFieldId).toBe('planned');
    expect(filtered.endFieldId).toBe('_targetLifecycleDate');
    expect(saved).toEqual(savedSnapshot);

    // Filter cleared: the original mapping comes back
    const cleared = resolveTimelineDateMapping(saved, applicationFields, true);
    expect(cleared.startFieldId).toBe('go_live');
    expect(cleared.endFieldId).toBe('retire');
  });

  it('only replaces the axis whose field is unavailable', () => {
    const mixed = { ...saved, endFieldId: '_targetLifecycleDate' };
    const resolved = resolveTimelineDateMapping(mixed, capabilityFields, true);
    expect(resolved.startFieldId).toBe('planned');
    expect(resolved.endFieldId).toBe('_targetLifecycleDate');
  });

  it('keeps the saved mapping until the result schemas are known', () => {
    expect(resolveTimelineDateMapping(saved, [metadataField], false)).toBe(saved);
  });

  it('keeps an explicitly unmapped axis', () => {
    const unmapped = { ...saved, startFieldId: null, endFieldId: null };
    expect(resolveTimelineDateMapping(unmapped, capabilityFields, true)).toBe(unmapped);
  });
});
