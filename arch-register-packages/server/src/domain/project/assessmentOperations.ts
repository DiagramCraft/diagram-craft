import type { DatabaseAdapter } from '../../db/database';
import type { AuthenticatedEvent } from '../../middleware/auth';
import type { AuthorizationContext } from '@arch-register/permissions';
import {
  canAccessProject,
  filterVisibleEntities,
  requireProjectAccess,
  requireProjectAction
} from '../auth/authorization';
import { logAudit, extractEntityFields, computeChanges } from '../audit/db/auditLogging';
import { httpAssert } from '../../utils/httpAssert';
import { runAuthorizedOperation } from '../operation';
import {
  buildCreateAssessmentInput,
  buildUpdateAssessmentInput,
  derivedFieldsChanged,
  toApiAssessment,
  toAssessmentUpdateInput,
  type AssessmentTeamAcknowledgeStatus
} from './assessmentHelpers';
import { countCompletedEntities, isEntityInAssessmentScope } from './assessmentResponseHelpers';
import type { AssessmentDbResult } from './db/projectDatabase';
import type { EntityDbResult, SchemaDbResult } from '../catalog/db/catalogDatabase';
import { listAllCatalogEntities } from '../catalog/entityLoader';
import {
  Assessment,
  AssessmentRecurrence,
  CreateAssessmentRequest,
  getAssessmentRecurrenceError,
  UpdateAssessmentRequest,
  UpdateAssessmentStatusRequest
} from '@arch-register/api-types/assessmentContract';
import { computeCycleDueAt, isSameAssessmentRecurrence } from './assessmentRecurrence';
import {
  scheduleNextAssessmentOccurrence,
  cancelPendingAssessmentOccurrence,
  getAssessmentRecurrenceStatus,
  resumeAssessmentRecurrence
} from './assessmentRecurrenceJob';
import {
  ASSESSMENT_RESPONSE_CASE_KIND,
  createAssessmentGovernanceRegistry,
  openAssessmentGovernanceCase,
  closeAssessmentGovernanceCase
} from './assessmentGovernance';
import { materializeDerivedFields } from '../derived/derivedFields';
import { loadDerivedEnumValues } from '../derived/derivedRecalculation';
import {
  assessmentScopeHasRestrictedConditions,
  assertAssessmentScopeConditionsAuthorized,
  mergeVisibleAssessmentScopeConditions,
  visibleAssessmentScopeConditions
} from './assessmentScopeAccess';

export {
  ASSESSMENT_RESPONSE_CASE_KIND,
  createAssessmentGovernanceRegistry,
  openAssessmentGovernanceCase,
  closeAssessmentGovernanceCase
};

const getTeamAcknowledgeStatus = async (
  db: DatabaseAdapter,
  ws: string,
  row: AssessmentDbResult
): Promise<AssessmentTeamAcknowledgeStatus[]> => {
  if (row.assigned_team_ids.length === 0) return [];

  const [cases, teams] = await Promise.all([
    db.governance.listCases(ws, {
      caseKind: ASSESSMENT_RESPONSE_CASE_KIND,
      subjectType: 'assessment',
      subjectId: row.id
    }),
    db.workspace.listTeams(ws)
  ]);
  if (cases.length === 0) return [];

  const latestCase = cases.reduce((latest, current) =>
    current.created_at > latest.created_at ? current : latest
  );
  const assignments = await db.governance.listAssignmentsForCase(latestCase.id);
  const teamNames = new Map(teams.map(team => [team.id, team.name]));

  return assignments
    .filter(assignment => assignment.target_type === 'team' && assignment.target_team_id != null)
    .map(assignment => ({
      team_id: assignment.target_team_id!,
      team_name: teamNames.get(assignment.target_team_id!) ?? assignment.target_team_id!,
      status: assignment.status,
      resolved_at: assignment.resolved_at ? assignment.resolved_at.toISOString() : null
    }));
};

const getAssessmentStats = async (
  db: DatabaseAdapter,
  ws: string,
  row: AssessmentDbResult,
  authCtx: AuthorizationContext,
  schemas: Awaited<ReturnType<DatabaseAdapter['catalog']['listSchemas']>>,
  entities?: EntityDbResult[]
) => {
  const [responses, scopedEntities, team_acknowledge_status, recurrence_status] = await Promise.all(
    [
      db.project.assessmentResponses.listAssessmentResponses(ws, row.id, row.current_occurrence),
      entities ? Promise.resolve(entities) : listAllCatalogEntities(db, ws),
      getTeamAcknowledgeStatus(db, ws, row),
      getAssessmentRecurrenceStatus(db, row)
    ]
  );
  const hasRestrictedConditions = assessmentScopeHasRestrictedConditions(row, schemas, authCtx);
  const visibleEntities = filterVisibleEntities(authCtx, scopedEntities);
  const visibleEntityIds = new Set(visibleEntities.map(entity => entity.id));
  const visibleResponses = responses.filter(response => visibleEntityIds.has(response.entity_id));
  const scopedEntityIds = new Set(
    visibleEntities
      .filter(entity =>
        isEntityInAssessmentScope(entity, row, { authCtx, schemas, hasRestrictedConditions })
      )
      .map(entity => entity.id)
  );
  const scopedResponses = visibleResponses.filter(response =>
    scopedEntityIds.has(response.entity_id)
  );
  return {
    response_count: hasRestrictedConditions ? 0 : visibleResponses.length,
    completed_entity_count: countCompletedEntities(scopedResponses, row),
    team_acknowledge_status,
    recurrence_status
  };
};

const getProjectOrThrow = async (db: DatabaseAdapter, ws: string, projectId: string) => {
  const project = await db.project.projects.getProject(ws, projectId);
  httpAssert.present(project, { status: 404, message: `Project '${projectId}' not found` });
  return project;
};

const assertAssessmentType = async (
  db: DatabaseAdapter,
  workspace: string,
  typeId: string | null | undefined
) => {
  if (!typeId) return;
  const type = (await db.workspace.listAssessmentTypes(workspace)).find(item => item.id === typeId);
  httpAssert.true(type != null, {
    status: 400,
    message: `Assessment type '${typeId}' does not exist in this workspace`
  });
};

// The contract only validates the request body; a partial update is checked against the merged rule
const assertEffectiveRecurrenceValid = (
  recurrence: AssessmentRecurrence,
  responseWindowDays: number | null
) => {
  const error = getAssessmentRecurrenceError(recurrence, responseWindowDays);
  httpAssert.true(error === null, { status: 400, message: error?.message ?? '' });
};

const listVisibleAssessments = async (
  db: DatabaseAdapter,
  ws: string,
  authCtx: AuthorizationContext,
  schemas: SchemaDbResult[],
  entities: EntityDbResult[],
  include: (row: AssessmentDbResult) => boolean = () => true
): Promise<Assessment[]> => {
  const [rows, projects] = await Promise.all([
    db.project.assessments.listAssessments(ws),
    db.project.projects.listProjects(ws)
  ]);
  const visibleProjects = new Map(
    projects
      .filter(project => canAccessProject(authCtx, project.owner))
      .map(project => [project.id, project])
  );
  return await Promise.all(
    rows
      .filter(row => visibleProjects.has(row.project_id) && include(row))
      .map(async row =>
        toApiAssessment(
          row,
          await getAssessmentStats(db, ws, row, authCtx, schemas, entities),
          row.project_id,
          authCtx,
          schemas
        )
      )
  );
};

export const listAssessments = async (
  db: DatabaseAdapter,
  workspace: string,
  event: AuthenticatedEvent
): Promise<Assessment[]> => {
  return runAuthorizedOperation({
    db: db,
    event: event,
    scope: { kind: 'entity', workspace: workspace },
    fallback: 'Failed to retrieve assessments',
    dbErrorMessages: {
      unique: 'An assessment with that name already exists in this project'
    },
    operation: async ({ ws, authCtx }) => {
      const [entities, schemas] = await Promise.all([
        listAllCatalogEntities(db, ws),
        db.catalog.listSchemas(ws)
      ]);
      return listVisibleAssessments(db, ws, authCtx, schemas, entities);
    }
  });
};

/**
 * Open and closed assessments whose scope (schemas and conditions) includes the entity.
 * Uses the same eligibility rule as the response upsert and the assessment grid.
 */
export const listAssessmentsForEntity = async (
  db: DatabaseAdapter,
  workspace: string,
  entityId: string,
  event: AuthenticatedEvent
): Promise<Assessment[]> => {
  return runAuthorizedOperation({
    db: db,
    event: event,
    scope: { kind: 'entity', workspace: workspace },
    fallback: 'Failed to retrieve assessments for entity',
    operation: async ({ ws, authCtx }) => {
      const [entities, schemas] = await Promise.all([
        listAllCatalogEntities(db, ws),
        db.catalog.listSchemas(ws)
      ]);
      const entity = filterVisibleEntities(authCtx, entities).find(
        candidate => candidate.id === entityId
      );
      httpAssert.present(entity, { status: 404, message: `Entity '${entityId}' not found` });
      return listVisibleAssessments(
        db,
        ws,
        authCtx,
        schemas,
        entities,
        row =>
          (row.status === 'open' || row.status === 'closed') &&
          isEntityInAssessmentScope(entity, row, { authCtx, schemas })
      );
    }
  });
};

export const getAssessment = async (
  db: DatabaseAdapter,
  workspace: string,
  id: string,
  event: AuthenticatedEvent
): Promise<Assessment> => {
  return runAuthorizedOperation({
    db: db,
    event: event,
    scope: { kind: 'entity', workspace: workspace },
    fallback: 'Failed to retrieve assessment',
    dbErrorMessages: {
      unique: 'An assessment with that name already exists in this project'
    },
    operation: async ({ ws, authCtx }) => {
      const row = await db.project.assessments.getAssessmentById(ws, id);
      httpAssert.present(row, { status: 404, message: `Assessment '${id}' not found` });
      const project = await getProjectOrThrow(db, ws, row.project_id);
      requireProjectAccess(authCtx, project.owner);
      const schemas = await db.catalog.listSchemas(ws);
      return toApiAssessment(
        row,
        await getAssessmentStats(db, ws, row, authCtx, schemas),
        project.id,
        authCtx,
        schemas
      );
    }
  });
};

export const createAssessment = async (
  db: DatabaseAdapter,
  workspace: string,
  body: CreateAssessmentRequest,
  event: AuthenticatedEvent
): Promise<Assessment> => {
  return runAuthorizedOperation({
    db: db,
    event: event,
    scope: { kind: 'workspace', workspace: workspace },
    fallback: 'Failed to create assessment',
    dbErrorMessages: {
      unique: 'An assessment with that name already exists in this project'
    },
    operation: async ({ ws, authCtx }) => {
      const project = await getProjectOrThrow(db, ws, body.project_id);
      requireProjectAction(
        authCtx,
        project.owner,
        'edit_project',
        'You do not have permission to create assessments in this project'
      );

      const schemas = await db.catalog.listSchemas(ws);
      const scope = Array.isArray(body.scope) ? body.scope : [];
      const scopeConditions = Array.isArray(body.scope_conditions) ? body.scope_conditions : [];
      assertAssessmentScopeConditionsAuthorized(scope, scopeConditions, schemas, authCtx);
      await assertAssessmentType(db, ws, body.assessment_type_id);

      const timestamp = new Date();
      const input = buildCreateAssessmentInput(ws, { ...body, project_id: project.id }, timestamp);
      assertEffectiveRecurrenceValid(input.recurrence, input.response_window_days);
      const row = await db.project.assessments.createAssessment(input);

      await logAudit(db, {
        userId: authCtx.userId,
        workspace: ws,
        operation: 'create',
        entityType: 'assessment',
        entityId: row.id,
        entityName: row.name,
        changes: { new: extractEntityFields(row) }
      });

      return toApiAssessment(
        row,
        { response_count: 0, completed_entity_count: 0 },
        project.id,
        authCtx,
        schemas
      );
    }
  });
};

export const updateAssessment = async (
  db: DatabaseAdapter,
  workspace: string,
  id: string,
  body: UpdateAssessmentRequest,
  event: AuthenticatedEvent
): Promise<Assessment> => {
  return runAuthorizedOperation({
    db: db,
    event: event,
    scope: { kind: 'entity', workspace: workspace },
    fallback: 'Failed to update assessment',
    dbErrorMessages: {
      unique: 'An assessment with that name already exists in this project'
    },
    operation: async ({ ws, authCtx }) => {
      const existing = await db.project.assessments.getAssessmentById(ws, id);
      httpAssert.present(existing, { status: 404, message: `Assessment '${id}' not found` });
      const project = await getProjectOrThrow(db, ws, existing.project_id);
      const requestedProject = await getProjectOrThrow(db, ws, body.project_id);
      httpAssert.true(requestedProject.id === project.id, {
        status: 400,
        message: 'Assessment project ownership cannot be changed'
      });
      requireProjectAction(
        authCtx,
        project.owner,
        'edit_project',
        'You do not have permission to edit assessments in this project'
      );

      const schemas = await db.catalog.listSchemas(ws);
      const requestedScope = Array.isArray(body.scope) ? body.scope : existing.scope;
      if (Array.isArray(body.scope_conditions)) {
        assertAssessmentScopeConditionsAuthorized(
          requestedScope,
          body.scope_conditions,
          schemas,
          authCtx
        );
      } else if (Array.isArray(body.scope)) {
        // A scope change must not leave retained conditions invalid for the new scope
        assertAssessmentScopeConditionsAuthorized(
          requestedScope,
          visibleAssessmentScopeConditions(existing, schemas, authCtx),
          schemas,
          authCtx
        );
      }
      await assertAssessmentType(db, ws, body.assessment_type_id);
      const scopeConditions = Array.isArray(body.scope_conditions)
        ? mergeVisibleAssessmentScopeConditions(existing, body.scope_conditions, schemas, authCtx)
        : undefined;

      const row = await db.core.transaction(async tx => {
        // Re-read under lock so lifecycle fields reflect any recurrence rollover that committed
        // after the authorization read above
        const current = await tx.project.assessments.getAssessmentById(ws, id, {
          forUpdate: true
        });
        if (!current) return null;
        const now = new Date();
        const input = buildUpdateAssessmentInput(
          scopeConditions === undefined ? body : { ...body, scope_conditions: scopeConditions },
          current,
          now
        );
        assertEffectiveRecurrenceValid(input.recurrence, input.response_window_days);

        // Reconcile the pending reopen run atomically with the rule change, so an open assessment
        // never keeps a schedule (or next date) that belongs to its previous recurrence rule
        const recurrenceChanged =
          current.status === 'open' &&
          !isSameAssessmentRecurrence(current.recurrence, input.recurrence);
        if (
          recurrenceChanged &&
          current.recurrence.type === 'none' &&
          input.recurrence.type !== 'none' &&
          input.due_at === null
        ) {
          input.due_at = computeCycleDueAt(now, input.response_window_days);
        }

        let updated = await tx.project.assessments.updateAssessment(ws, project.id, id, input);
        if (updated && recurrenceChanged) {
          updated = await cancelPendingAssessmentOccurrence(tx, ws, updated, now);
          updated = await scheduleNextAssessmentOccurrence(tx, ws, updated, now);
        }
        // Completed cycles keep the values recorded under their original definition, so only the
        // current occurrence is recalculated, and only when derived fields may be affected
        if (updated && derivedFieldsChanged(current.fields, updated.fields)) {
          const responses = await tx.project.assessmentResponses.listAssessmentResponses(
            ws,
            id,
            current.current_occurrence
          );
          const previousDerivedIds = new Set(
            current.fields.filter(field => field.type === 'derived').map(field => field.id)
          );
          const enumValues = await loadDerivedEnumValues(tx, ws);
          for (const response of responses) {
            const responseValues = { ...response.values };
            previousDerivedIds.forEach(fieldId => delete responseValues[fieldId]);
            await tx.project.assessmentResponses.updateAssessmentResponseDerivedFields(
              ws,
              id,
              response.entity_id,
              response.occurrence,
              materializeDerivedFields(
                updated.fields,
                responseValues,
                { objectType: 'assessment', objectId: response.id },
                undefined,
                undefined,
                undefined,
                undefined,
                enumValues
              ) as Record<string, string | number | boolean>
            );
          }
        }
        return updated;
      });
      httpAssert.present(row, { status: 404, message: `Assessment '${id}' not found` });

      const changes = computeChanges(extractEntityFields(existing), extractEntityFields(row));
      await logAudit(db, {
        userId: authCtx.userId,
        workspace: ws,
        operation: 'update',
        entityType: 'assessment',
        entityId: row.id,
        entityName: row.name,
        changes
      });

      return toApiAssessment(
        row,
        await getAssessmentStats(db, ws, row, authCtx, schemas),
        project.id,
        authCtx,
        schemas
      );
    }
  });
};

export const updateAssessmentStatus = async (
  db: DatabaseAdapter,
  workspace: string,
  id: string,
  body: UpdateAssessmentStatusRequest,
  event: AuthenticatedEvent
): Promise<Assessment> => {
  return runAuthorizedOperation({
    db: db,
    event: event,
    scope: { kind: 'entity', workspace: workspace },
    fallback: 'Failed to update assessment status',
    dbErrorMessages: {
      unique: 'An assessment with that name already exists in this project'
    },
    operation: async ({ ws, authCtx }) => {
      const oldRow = await db.project.assessments.getAssessmentById(ws, id);
      httpAssert.present(oldRow, { status: 404, message: `Assessment '${id}' not found` });
      const project = await getProjectOrThrow(db, ws, oldRow.project_id);
      requireProjectAction(
        authCtx,
        project.owner,
        'edit_project',
        'You do not have permission to change assessment status in this project'
      );

      const schemas = await db.catalog.listSchemas(ws);

      const row = await db.core.transaction(async tx => {
        // Re-read under lock so a recurrence rollover committed since the read above is kept
        const current = await tx.project.assessments.getAssessmentById(ws, id, {
          forUpdate: true
        });
        if (!current) return null;
        const now = new Date();
        let updated = await tx.project.assessments.updateAssessment(
          ws,
          project.id,
          id,
          toAssessmentUpdateInput(current, {
            status: body.status,
            due_at:
              current.status !== 'open' &&
              body.status === 'open' &&
              current.due_at === null &&
              current.recurrence.type !== 'none'
                ? computeCycleDueAt(now, current.response_window_days)
                : current.due_at,
            updated_at: now
          })
        );
        if (updated) {
          if (current.status !== 'open' && body.status === 'open') {
            await openAssessmentGovernanceCase(tx, ws, authCtx.userId, updated);
            updated = await scheduleNextAssessmentOccurrence(tx, ws, updated, now);
          } else if (current.status === 'open' && body.status !== 'open') {
            await closeAssessmentGovernanceCase(tx, ws, updated.id);
            updated = await cancelPendingAssessmentOccurrence(tx, ws, updated, now);
          }
        }
        return updated;
      });
      httpAssert.present(row, { status: 404, message: `Assessment '${id}' not found` });

      await logAudit(db, {
        userId: authCtx.userId,
        workspace: ws,
        operation: 'update',
        entityType: 'assessment',
        entityId: row.id,
        entityName: row.name,
        changes: computeChanges(extractEntityFields(oldRow), extractEntityFields(row))
      });

      return toApiAssessment(
        row,
        await getAssessmentStats(db, ws, row, authCtx, schemas),
        project.id,
        authCtx,
        schemas
      );
    }
  });
};

export const resumeAssessmentRecurrenceOperation = async (
  db: DatabaseAdapter,
  workspace: string,
  id: string,
  event: AuthenticatedEvent
): Promise<Assessment> => {
  return runAuthorizedOperation({
    db: db,
    event: event,
    scope: { kind: 'entity', workspace: workspace },
    fallback: 'Failed to resume assessment recurrence',
    operation: async ({ ws, authCtx }) => {
      const oldRow = await db.project.assessments.getAssessmentById(ws, id);
      httpAssert.present(oldRow, { status: 404, message: `Assessment '${id}' not found` });
      const project = await getProjectOrThrow(db, ws, oldRow.project_id);
      requireProjectAction(
        authCtx,
        project.owner,
        'edit_project',
        'You do not have permission to resume recurrence in this project'
      );

      const schemas = await db.catalog.listSchemas(ws);

      const row = await db.core.transaction(async tx => {
        // The row lock serialises resume attempts: a second caller sees the run created by the
        // first and is rejected, so only a single successor is ever enqueued
        const current = await tx.project.assessments.getAssessmentById(ws, id, {
          forUpdate: true
        });
        if (!current) return null;
        const resumed = await resumeAssessmentRecurrence(tx, ws, current, new Date());
        httpAssert.present(resumed, {
          status: 409,
          message: 'Recurrence is not stalled for this assessment'
        });
        return resumed;
      });
      httpAssert.present(row, { status: 404, message: `Assessment '${id}' not found` });

      await logAudit(db, {
        userId: authCtx.userId,
        workspace: ws,
        operation: 'update',
        entityType: 'assessment',
        entityId: row.id,
        entityName: row.name,
        changes: computeChanges(extractEntityFields(oldRow), extractEntityFields(row))
      });

      return toApiAssessment(
        row,
        await getAssessmentStats(db, ws, row, authCtx, schemas),
        project.id,
        authCtx,
        schemas
      );
    }
  });
};

export const deleteAssessment = async (
  db: DatabaseAdapter,
  workspace: string,
  id: string,
  event: AuthenticatedEvent
): Promise<{ success: boolean; message: string }> => {
  return runAuthorizedOperation({
    db: db,
    event: event,
    scope: { kind: 'workspace', workspace: workspace },
    fallback: 'Failed to delete assessment',
    dbErrorMessages: {
      unique: 'An assessment with that name already exists in this project'
    },
    operation: async ({ ws, authCtx }) => {
      const row = await db.project.assessments.getAssessmentById(ws, id);
      httpAssert.present(row, { status: 404, message: `Assessment '${id}' not found` });
      const project = await getProjectOrThrow(db, ws, row.project_id);
      requireProjectAction(
        authCtx,
        project.owner,
        'edit_project',
        'You do not have permission to delete assessments in this project'
      );

      await db.core.transaction(async tx => {
        // Lock the assessment first so a concurrent first response cannot commit between the
        // count and the delete and be erased by the cascade.
        const locked = await tx.project.assessments.getAssessmentById(ws, id, { forUpdate: true });
        httpAssert.present(locked, { status: 404, message: `Assessment '${id}' not found` });
        // Count responses across all cycles; cascade would otherwise erase earlier cycles
        const responseCount = await tx.project.assessmentResponses.countAssessmentResponses(ws, id);
        httpAssert.true(responseCount === 0, {
          status: 409,
          message: `Assessment has ${responseCount} recorded response${responseCount !== 1 ? 's' : ''} and cannot be deleted`
        });
        await tx.project.assessments.deleteAssessment(ws, project.id, id);
      });

      await logAudit(db, {
        userId: authCtx.userId,
        workspace: ws,
        operation: 'delete',
        entityType: 'assessment',
        entityId: row.id,
        entityName: row.name,
        changes: { old: extractEntityFields(row) }
      });

      return { success: true, message: `Assessment '${id}' deleted` };
    }
  });
};
