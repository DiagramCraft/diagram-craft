import type { AssessmentDbResult, AssessmentResponseDbResult } from './db/projectDatabase';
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

export const toApiAssessmentResponse = (
  row: AssessmentResponseDbResult,
  assessment: AssessmentDbResult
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
  assessment: AssessmentDbResult
): number =>
  responses.filter(
    r => computeAssessmentStatus(assessment.fields, r.values, assessment.mode) === 'complete'
  ).length;

const CSV_COLUMNS_STATIC_HEAD = ['Entity', 'Owner', 'Schema Type'];
const CSV_COLUMNS_STATIC_TAIL = ['Status'];

export const isEntityInAssessmentScope = (
  entity: EntityDbResult,
  assessment: AssessmentDbResult,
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
  assessment: AssessmentDbResult,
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

  const rows = entities
    .filter(entity => isEntityInAssessmentScope(entity, assessment, scopeOptions))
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
