import type { DatabaseAdapter } from '../../db/database';
import type { AuthenticatedEvent } from '../../middleware/auth';
import {
  filterVisibleEntities,
  requireProjectAccess,
  requireProjectAction
} from '../auth/authorization';
import { buildEntityViewPermissionScope } from '../catalog/db/entityPermissionScope';
import { logAudit, extractEntityFields, computeChanges } from '../audit/db/auditLogging';
import { httpAssert } from '../../utils/httpAssert';
import { runAuthorizedOperation } from '../operation';
import {
  toApiAssessmentResponse,
  buildAssessmentResultsCsvData,
  isEntityInAssessmentScope,
  toCycleDefinition
} from './assessmentResponseHelpers';
import {
  ASSESSMENT_OCCURRENCE_CONFLICT,
  AssessmentCycle,
  AssessmentResponse,
  UpsertAssessmentResponseRequest
} from '@arch-register/api-types/assessmentResponseContract';
import { HTTPError } from 'h3';
import type { AssessmentDbResult } from './db/projectDatabase';
import { listAllCatalogEntities } from '../catalog/entityLoader';
import { generateCsv } from '../../utils/csv';
import { assertNoDerivedFieldWrites, materializeDerivedFields } from '../derived/derivedFields';
import { loadDerivedEnumValues } from '../derived/derivedRecalculation';
import { assessmentScopeHasRestrictedConditions } from './assessmentScopeAccess';

// Entities the caller may view; response rows and CSV rows for any other entity must not be exposed.
const listVisibleEntities = async (
  db: DatabaseAdapter,
  ws: string,
  authCtx: Parameters<typeof filterVisibleEntities>[0]
) =>
  filterVisibleEntities(
    authCtx,
    await listAllCatalogEntities(db, ws, {
      permissionScope: buildEntityViewPermissionScope(authCtx)
    })
  );

const getProjectOrThrow = async (db: DatabaseAdapter, ws: string, projectId: string) => {
  const project = await db.project.projects.getProject(ws, projectId);
  httpAssert.present(project, { status: 404, message: `Project '${projectId}' not found` });
  return project;
};

const getAssessmentOrThrow = async (
  db: DatabaseAdapter,
  ws: string,
  assessmentId: string,
  options?: { forUpdate?: boolean }
) => {
  const assessment = await db.project.assessments.getAssessmentById(ws, assessmentId, options);
  httpAssert.present(assessment, {
    status: 404,
    message: `Assessment '${assessmentId}' not found`
  });
  return assessment;
};

// Responses from earlier cycles are kept after rollover; readers may pick any cycle up to the current one.
const resolveRequestedOccurrence = (assessment: AssessmentDbResult, occurrence?: number) => {
  if (occurrence === undefined) return assessment.current_occurrence;
  httpAssert.true(occurrence >= 1 && occurrence <= assessment.current_occurrence, {
    status: 404,
    message: `Assessment cycle ${occurrence} not found`
  });
  return occurrence;
};

const resolveCycleDefinition = async (
  db: DatabaseAdapter,
  ws: string,
  assessment: AssessmentDbResult,
  occurrence: number
) =>
  toCycleDefinition(
    assessment,
    occurrence < assessment.current_occurrence
      ? await db.project.assessmentCycles.getAssessmentCycle(ws, assessment.id, occurrence)
      : null,
    occurrence
  );

export const listAssessmentResponses = async (
  db: DatabaseAdapter,
  workspace: string,
  assessmentId: string,
  event: AuthenticatedEvent,
  occurrence?: number
): Promise<AssessmentResponse[]> => {
  return runAuthorizedOperation({
    db: db,
    event: event,
    scope: { kind: 'entity', workspace: workspace },
    fallback: 'Failed to retrieve assessment responses',
    operation: async ({ ws, authCtx }) => {
      const assessment = await getAssessmentOrThrow(db, ws, assessmentId);
      const project = await getProjectOrThrow(db, ws, assessment.project_id);
      requireProjectAccess(authCtx, project.owner);
      const requestedOccurrence = resolveRequestedOccurrence(assessment, occurrence);
      const definition = await resolveCycleDefinition(db, ws, assessment, requestedOccurrence);
      const schemas = await db.catalog.listSchemas(ws);
      if (assessmentScopeHasRestrictedConditions(definition, schemas, authCtx)) return [];
      const [rows, visibleEntities] = await Promise.all([
        db.project.assessmentResponses.listAssessmentResponses(
          ws,
          assessmentId,
          requestedOccurrence
        ),
        listVisibleEntities(db, ws, authCtx)
      ]);
      const visibleEntityIds = new Set(visibleEntities.map(entity => entity.id));
      return rows
        .filter(row => visibleEntityIds.has(row.entity_id))
        .map(row => toApiAssessmentResponse(row, definition));
    }
  });
};

export const getAssessmentCycle = async (
  db: DatabaseAdapter,
  workspace: string,
  assessmentId: string,
  event: AuthenticatedEvent,
  occurrence?: number
): Promise<AssessmentCycle> => {
  return runAuthorizedOperation({
    db: db,
    event: event,
    scope: { kind: 'entity', workspace: workspace },
    fallback: 'Failed to retrieve assessment cycle',
    operation: async ({ ws, authCtx }) => {
      const assessment = await getAssessmentOrThrow(db, ws, assessmentId);
      const project = await getProjectOrThrow(db, ws, assessment.project_id);
      requireProjectAccess(authCtx, project.owner);
      const requestedOccurrence = resolveRequestedOccurrence(assessment, occurrence);
      const definition = await resolveCycleDefinition(db, ws, assessment, requestedOccurrence);
      const schemas = await db.catalog.listSchemas(ws);
      const restricted = assessmentScopeHasRestrictedConditions(definition, schemas, authCtx);
      let entityIds: string[] | null = null;
      if (definition.entity_ids) {
        const visible = new Set((await listVisibleEntities(db, ws, authCtx)).map(e => e.id));
        entityIds = restricted ? [] : definition.entity_ids.filter(id => visible.has(id));
      }
      return {
        occurrence: requestedOccurrence,
        mode: definition.mode,
        fields: definition.fields,
        groups: definition.groups,
        scope: definition.scope,
        entity_ids: entityIds,
        recorded: definition.entity_ids !== undefined
      };
    }
  });
};

const validateResponseBody = (
  assessment: AssessmentDbResult,
  body: UpsertAssessmentResponseRequest
) => {
  httpAssert.true(assessment.mode !== 'confirm' || Object.keys(body.values).length === 0, {
    status: 400,
    message: 'Confirm-only assessments do not accept field values'
  });
  try {
    assertNoDerivedFieldWrites(assessment.fields, body.values);
  } catch (error) {
    httpAssert.true(false, {
      status: 400,
      message: error instanceof Error ? error.message : String(error)
    });
  }
};

const occurrenceConflict = (currentOccurrence: number) =>
  new HTTPError({
    status: 409,
    message: 'The assessment moved to a different cycle since it was loaded.',
    data: {
      reason: ASSESSMENT_OCCURRENCE_CONFLICT,
      expected: true,
      current_occurrence: currentOccurrence
    }
  });

export const upsertAssessmentResponse = async (
  db: DatabaseAdapter,
  workspace: string,
  assessmentId: string,
  entityId: string,
  body: UpsertAssessmentResponseRequest,
  event: AuthenticatedEvent
): Promise<AssessmentResponse> => {
  return runAuthorizedOperation({
    db: db,
    event: event,
    scope: { kind: 'workspace', workspace: workspace },
    fallback: 'Failed to record assessment response',
    operation: async ({ ws, authCtx }) => {
      const assessment = await getAssessmentOrThrow(db, ws, assessmentId);
      const project = await getProjectOrThrow(db, ws, assessment.project_id);
      requireProjectAction(
        authCtx,
        project.owner,
        'edit_project',
        'You do not have permission to record assessment responses in this project'
      );

      httpAssert.true(assessment.status === 'open', {
        status: 409,
        message: 'Cannot record responses: assessment is not open'
      });
      if (body.expected_occurrence !== assessment.current_occurrence) {
        throw occurrenceConflict(assessment.current_occurrence);
      }
      validateResponseBody(assessment, body);

      // Lock the assessment row and re-validate against it inside the write transaction, so a
      // rollover or deletion cannot commit between the checks above and the write.
      const { existing, row } = await db.core.transaction(async tx => {
        const fresh = await getAssessmentOrThrow(tx, ws, assessmentId, { forUpdate: true });
        if (fresh.status !== 'open' || fresh.current_occurrence !== body.expected_occurrence) {
          throw occurrenceConflict(fresh.current_occurrence);
        }
        validateResponseBody(fresh, body);

        const entity = await tx.catalog.getEntityById(ws, entityId);
        httpAssert.present(entity, { status: 404, message: `Entity '${entityId}' not found` });
        const schemas = await tx.catalog.listSchemas(ws);
        httpAssert.true(isEntityInAssessmentScope(entity, fresh, { authCtx, schemas }), {
          status: 400,
          message: `Entity '${entityId}' is not in the scope of this assessment`
        });

        const existing = await tx.project.assessmentResponses.getAssessmentResponse(
          ws,
          assessmentId,
          entityId,
          body.expected_occurrence
        );
        const existingValues = existing?.values ?? {};

        const values: Record<string, string | number | boolean> = { ...existingValues };
        for (const [fieldId, value] of Object.entries(body.values)) {
          if (value === null) delete values[fieldId];
          else values[fieldId] = value;
        }

        const materializedValues = materializeDerivedFields(
          fresh.fields,
          values,
          { objectType: 'assessment', objectId: entityId },
          undefined,
          undefined,
          undefined,
          undefined,
          await loadDerivedEnumValues(tx, ws)
        ) as Record<string, string | number | boolean>;

        const row = await tx.project.assessmentResponses.upsertAssessmentResponse({
          workspace: ws,
          assessment_id: assessmentId,
          entity_id: entityId,
          occurrence: body.expected_occurrence,
          values: materializedValues,
          updated_by: authCtx.userId
        });

        if (fresh.mode === 'confirm') {
          await tx.catalog.touchEntityAttestation(ws, entityId, new Date());
        }

        return { existing, row };
      });

      await logAudit(db, {
        userId: authCtx.userId,
        workspace: ws,
        operation: existing ? 'update' : 'create',
        entityType: 'assessment_response',
        entityId: row.id,
        entityName: `${assessment.name} / ${entityId}`,
        metadata: { subject_entity_id: entityId },
        changes: existing
          ? computeChanges(extractEntityFields(existing), extractEntityFields(row))
          : { new: extractEntityFields(row) }
      });

      return toApiAssessmentResponse(row, assessment);
    }
  });
};

export const exportAssessmentResponsesCsv = async (
  db: DatabaseAdapter,
  workspace: string,
  assessmentId: string,
  event: AuthenticatedEvent,
  occurrence?: number
): Promise<{ headers: Record<string, string>; body: Blob }> => {
  return runAuthorizedOperation({
    db: db,
    event: event,
    scope: { kind: 'entity', workspace: workspace },
    fallback: 'Failed to export assessment results',
    operation: async ({ ws, authCtx }) => {
      const assessment = await getAssessmentOrThrow(db, ws, assessmentId);
      const project = await getProjectOrThrow(db, ws, assessment.project_id);
      requireProjectAccess(authCtx, project.owner);
      const requestedOccurrence = resolveRequestedOccurrence(assessment, occurrence);
      const definition = await resolveCycleDefinition(db, ws, assessment, requestedOccurrence);
      const [allEntities, responses, enums, schemas] = await Promise.all([
        listVisibleEntities(db, ws, authCtx),
        db.project.assessmentResponses.listAssessmentResponses(
          ws,
          assessmentId,
          requestedOccurrence
        ),
        db.catalog.listEnums(ws),
        db.catalog.listSchemas(ws)
      ]);

      const { columns, rows } = buildAssessmentResultsCsvData(
        allEntities,
        responses,
        definition,
        enums,
        { authCtx, schemas }
      );
      const csvContent = generateCsv(rows, columns, ';');
      const timestamp = new Date().toISOString().split('T')[0];
      const cycleSuffix = assessment.current_occurrence > 1 ? `-cycle-${requestedOccurrence}` : '';
      const filename = `${assessment.name.toLowerCase().replace(/\s+/g, '-')}-results${cycleSuffix}-${timestamp}.csv`;

      return {
        headers: {
          'content-type': 'text/csv; charset=utf-8',
          'content-disposition': `attachment; filename="${filename}"`
        },
        body: new Blob([csvContent], { type: 'text/csv; charset=utf-8' })
      };
    }
  });
};
