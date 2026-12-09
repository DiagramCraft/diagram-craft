import type { EntityRecord } from '@arch-register/api-types/entityContract';
import type { FieldOption } from './entityFieldSources';
import {
  getDateValue as sharedGetDateValue,
  getRawDateValue as sharedGetRawDateValue
} from './entityFieldSources';

export type TimelineConfig = {
  startFieldId: string | null;
  endFieldId: string | null;
  groupBy: 'owner' | 'type' | 'snapshot' | 'project' | 'containment' | 'capability';
  zoom: 'month' | 'quarter' | 'year';
  showProjectLanes: boolean;
  showMilestones: boolean;
  showAutosaves: boolean;
  showHorizonBands: boolean;
  includeUndated: boolean;
};

export type TimelineHorizonId = 'historical' | 'now' | 'next' | 'later';

export type TimelineHorizonBand = {
  id: TimelineHorizonId;
  label: string;
  start: Date;
  end: Date;
  left: number;
  width: number;
};

export const TL_LABEL_W = 252;
export const TL_COL_W = { month: 76, quarter: 106, year: 142 } as const;

export const METADATA_DATE_FIELDS: FieldOption[] = [
  { id: '_targetLifecycleDate', label: 'Target Lifecycle Date' }
];

export const getTimelineConfigDefaults = (dateFields: FieldOption[]): TimelineConfig => ({
  startFieldId: dateFields[0]?.id ?? null,
  endFieldId: dateFields[1]?.id ?? dateFields[0]?.id ?? null,
  groupBy: 'snapshot',
  zoom: 'quarter',
  showProjectLanes: true,
  showMilestones: true,
  showAutosaves: true,
  showHorizonBands: true,
  includeUndated: true
});

/**
 * Resolves the date mapping to render without touching the saved config. A saved field that is
 * not among the current date field options (e.g. its schema is filtered out of the results) is
 * temporarily replaced by a fallback, and used again as soon as it becomes available.
 */
export const resolveTimelineDateMapping = (
  saved: TimelineConfig,
  dateFields: FieldOption[],
  schemasLoaded: boolean
): TimelineConfig => {
  if (!schemasLoaded) return saved;
  const ids = new Set(dateFields.map(f => f.id));
  const startValid = saved.startFieldId == null || ids.has(saved.startFieldId);
  const endValid = saved.endFieldId == null || ids.has(saved.endFieldId);
  if (startValid && endValid) return saved;
  return {
    ...saved,
    startFieldId: startValid ? saved.startFieldId : (dateFields[0]?.id ?? null),
    endFieldId: endValid ? saved.endFieldId : (dateFields[1]?.id ?? dateFields[0]?.id ?? null)
  };
};

export const getDateValue = (entity: EntityRecord, fieldId: string | null): Date | null =>
  fieldId ? sharedGetDateValue(entity, fieldId) : null;

export const getRawDateValue = (entity: EntityRecord, fieldId: string | null): unknown =>
  fieldId ? sharedGetRawDateValue(entity, fieldId) : null;
