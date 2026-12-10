import type { AssessmentField, AssessmentGroup } from '@arch-register/api-types/assessmentContract';
import type { FilterCondition } from '@arch-register/api-types/viewContract';
import type { DatabaseRow } from '../../../db/rowMappers';
import { databaseDate, parseDatabaseJson } from '../../../db/rowMappers';

/**
 * The definition of an assessment cycle as it was in effect when the cycle ended.
 */
export type AssessmentCycleDbResult = {
  workspace: string;
  assessment_id: string;
  occurrence: number;
  mode: 'fields' | 'confirm';
  scope: string[];
  scope_conditions: FilterCondition[];
  fields: AssessmentField[];
  groups: AssessmentGroup[];
  entity_ids: string[];
  closed_at: Date;
};

export const assessmentCycleMapper = (row: DatabaseRow): AssessmentCycleDbResult => ({
  workspace: String(row['workspace']),
  assessment_id: String(row['assessment_id']),
  occurrence: Number(row['occurrence']),
  mode: (row['mode'] as AssessmentCycleDbResult['mode']) ?? 'fields',
  scope: parseDatabaseJson(row['scope'], [], 'assessment_cycle.scope'),
  scope_conditions: parseDatabaseJson(
    row['scope_conditions'],
    [],
    'assessment_cycle.scope_conditions'
  ),
  fields: parseDatabaseJson(row['fields'], [], 'assessment_cycle.fields'),
  groups: parseDatabaseJson(row['groups'], [], 'assessment_cycle.groups'),
  entity_ids: parseDatabaseJson(row['entity_ids'], [], 'assessment_cycle.entity_ids'),
  closed_at: databaseDate(row['closed_at'])
});

export type AssessmentCycleDatabase = {
  getAssessmentCycle(
    ws: string,
    assessmentId: string,
    occurrence: number
  ): Promise<AssessmentCycleDbResult | null>;
  /** Records the cycle definition; an already recorded cycle is left untouched */
  insertAssessmentCycleIfAbsent(input: AssessmentCycleDbResult): Promise<void>;
};
