import type {
  AssessmentCycleDbResult,
  AssessmentDbResult,
  AssessmentResponseDbResult
} from './db/projectDatabase';
import type { EntityDbResult } from '../catalog/db/catalogDatabase';
import type { WorkspaceEnumDbResult } from '../catalog/db/catalogDatabase';
import { matchesFilterCondition } from '../catalog/dataHelpers';
import { computeAssessmentStatus } from '@arch-register/api-types/assessmentStatus';
import { AssessmentResponse } from '@arch-register/api-types/assessmentResponseContract';
import { getInlineAssessmentEnumOptions } from '@arch-register/api-types/assessmentFieldOptions';
import type { WorkspaceAuthorizationContext } from '@arch-register/permissions';
import type { SchemaDbResult } from '../catalog/db/catalogDatabase';
import { assessmentScopeHasRestrictedConditions } from './assessmentScopeAccess';
import { computeEntityCompleteness } from '../../utils/completeness';

/**
 * The part of an assessment that defines how a cycle is answered, scoped and interpreted. The
 * live assessment satisfies this for the current cycle; ended cycles use the recorded snapshot.
 */
export type AssessmentCycleDefinition = Pick<
  AssessmentDbResult,
  'mode' | 'scope' | 'scope_conditions' | 'fields' | 'groups'
> & {
  // Entities that were in scope when the cycle ended; undefined when no snapshot exists
  entity_ids?: string[];
};

export const toCycleDefinition = (
  assessment: AssessmentDbResult,
  snapshot: AssessmentCycleDbResult | null | undefined,
  occurrence: number
): AssessmentCycleDefinition =>
  snapshot && occurrence < assessment.current_occurrence ? snapshot : assessment;

export const toApiAssessmentResponse = (
  row: AssessmentResponseDbResult,
  assessment: AssessmentCycleDefinition
): AssessmentResponse => ({
  id: row.id,
  entity_id: row.entity_id,
  occurrence: row.occurrence,
  values: row.values,
  status: computeAssessmentStatus(assessment.fields, row.values, assessment.mode),
  updated_at: row.updated_at.toISOString(),
  updated_by: row.updated_by,
  updated_by_name: row.updated_by_name
});

export const countCompletedEntities = (
  responses: AssessmentResponseDbResult[],
  assessment: AssessmentCycleDefinition
): number =>
  responses.filter(
    r => computeAssessmentStatus(assessment.fields, r.values, assessment.mode) === 'complete'
  ).length;

const CSV_COLUMNS_STATIC_HEAD = ['Entity', 'Owner', 'Schema Type'];
const CSV_COLUMNS_STATIC_TAIL = ['Status'];

export const isEntityInAssessmentScope = (
  entity: EntityDbResult,
  assessment: Pick<AssessmentDbResult, 'scope' | 'scope_conditions'>,
  options: {
    authCtx?: WorkspaceAuthorizationContext | null;
    schemas?: SchemaDbResult[];
    // Precomputed result of assessmentScopeHasRestrictedConditions, to avoid per-entity checks
    hasRestrictedConditions?: boolean;
  } = {}
): boolean => {
  if (!assessment.scope.includes(entity.schema_id)) return false;
  if (options.authCtx) {
    const restricted =
      options.hasRestrictedConditions ??
      (options.schemas
        ? assessmentScopeHasRestrictedConditions(assessment, options.schemas, options.authCtx)
        : false);
    if (restricted) return false;
  }
  if (assessment.scope_conditions.length === 0) return true;

  const schema = options.schemas?.find(s => s.id === entity.schema_id);
  const completeness =
    options.authCtx && schema
      ? computeEntityCompleteness(entity, schema, options.authCtx)
      : entity.completeness;
  return assessment.scope_conditions.every(condition =>
    matchesFilterCondition(entity, condition, completeness)
  );
};

export const buildAssessmentResultsCsvData = (
  entities: EntityDbResult[],
  responses: AssessmentResponseDbResult[],
  assessment: AssessmentCycleDefinition,
  enums: WorkspaceEnumDbResult[],
  options: {
    authCtx?: WorkspaceAuthorizationContext | null;
    schemas?: SchemaDbResult[];
  } = {}
): { columns: string[]; rows: Record<string, unknown>[] } => {
  const responseByEntity = new Map(responses.map(r => [r.entity_id, r]));
  const enumOptionLabel = (
    field: Extract<AssessmentDbResult['fields'][number], { type: 'enum' }>,
    value: string
  ) =>
    (
      getInlineAssessmentEnumOptions(field) ??
      ('enumId' in field ? enums.find(e => e.id === field.enumId)?.options : undefined)
    )?.find(o => o.value === value)?.label ?? value;

  const columns = [
    ...CSV_COLUMNS_STATIC_HEAD,
    ...assessment.fields.map(f => f.label),
    ...CSV_COLUMNS_STATIC_TAIL
  ];

  const hasRestrictedConditions =
    options.authCtx && options.schemas
      ? assessmentScopeHasRestrictedConditions(assessment, options.schemas, options.authCtx)
      : undefined;
  const scopeOptions = { ...options, hasRestrictedConditions };

  // With a recorded cycle, rows come from the entities that were in scope then plus every
  // entity that has a recorded answer. Without one, the live scope is the best available.
  const recordedEntityIds =
    assessment.entity_ids === undefined
      ? undefined
      : new Set([...assessment.entity_ids, ...responses.map(r => r.entity_id)]);

  const rows = (hasRestrictedConditions ? [] : entities)
    .filter(entity =>
      recordedEntityIds
        ? recordedEntityIds.has(entity.id) || responseByEntity.has(entity.id)
        : responseByEntity.has(entity.id) ||
          isEntityInAssessmentScope(entity, assessment, scopeOptions)
    )
    .sort((a, b) => a.name.localeCompare(b.name))
    .map(entity => {
      const response = responseByEntity.get(entity.id);
      const values = response?.values ?? {};
      const row: Record<string, unknown> = {
        'Entity': entity.name ?? entity.slug,
        'Owner': entity.owner_name ?? '',
        'Schema Type': entity.schema_name,
        'Status': response ? toApiAssessmentResponse(response, assessment).status : 'not_started'
      };
      for (const field of assessment.fields) {
        const value = values[field.id];
        if (value === undefined) {
          row[field.label] = '';
        } else if (field.type === 'enum') {
          row[field.label] = enumOptionLabel(field, String(value));
        } else {
          row[field.label] = value;
        }
      }
      return row;
    });

  return { columns, rows };
};
