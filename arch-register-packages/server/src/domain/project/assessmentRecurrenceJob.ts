import type { DatabaseAdapter } from '../../db/database';
import { enqueueOneOffJobRun } from '../jobs/jobOperations';
import { RetryableJobError } from '../jobs/jobRetry';
import { logAudit, extractEntityFields, computeChanges } from '../audit/db/auditLogging';
import { getSystemUserId } from '../auth/systemUsers';
import { computeCycleDueAt, computeNextOccurrenceAt } from './assessmentRecurrence';
import {
  openAssessmentGovernanceCase,
  closeAssessmentGovernanceCase,
  filterExistingTeamIds
} from './assessmentGovernance';
import type { AssessmentDbResult } from './db/projectDatabase';
import { toAssessmentUpdateInput } from './assessmentHelpers';
import { listAllCatalogEntities } from '../catalog/entityLoader';
import { isEntityInAssessmentScope } from './assessmentResponseHelpers';

export const ASSESSMENT_RECURRENCE_JOB_TYPE = 'assessment.recurrence';
export const ASSESSMENT_RECURRENCE_MAX_ATTEMPTS = 4;
export const ASSESSMENT_RECURRENCE_SYSTEM_IDENTITY = 'assessment-recurrence';
// See domain/auth/systemUsers.ts for the registry.
export const ASSESSMENT_RECURRENCE_SYSTEM_USER_ID = getSystemUserId('assessment-recurrence-job');

export const scheduleNextAssessmentOccurrence = async (
  tx: DatabaseAdapter,
  workspace: string,
  row: AssessmentDbResult,
  now: Date
): Promise<AssessmentDbResult> => {
  if (row.recurrence.type === 'none') return row;

  const nextOccurrenceAt = computeNextOccurrenceAt(row.recurrence, now);
  const run = await enqueueOneOffJobRun(
    tx,
    {
      workspace,
      jobType: ASSESSMENT_RECURRENCE_JOB_TYPE,
      systemIdentity: ASSESSMENT_RECURRENCE_SYSTEM_IDENTITY,
      payload: { assessmentId: row.id },
      maxAttempts: ASSESSMENT_RECURRENCE_MAX_ATTEMPTS
    },
    nextOccurrenceAt
  );

  const updated = await tx.project.assessments.updateAssessment(
    workspace,
    row.project_id,
    row.id,
    toAssessmentUpdateInput(row, {
      pending_occurrence_job_run_id: run.id,
      next_occurrence_at: nextOccurrenceAt
    })
  );
  return updated ?? row;
};

export const cancelPendingAssessmentOccurrence = async (
  tx: DatabaseAdapter,
  workspace: string,
  row: AssessmentDbResult,
  now: Date
): Promise<AssessmentDbResult> => {
  if (!row.pending_occurrence_job_run_id) return row;

  await tx.jobs.cancelQueuedRun(workspace, row.pending_occurrence_job_run_id, now);

  const updated = await tx.project.assessments.updateAssessment(
    workspace,
    row.project_id,
    row.id,
    toAssessmentUpdateInput(row, { pending_occurrence_job_run_id: null, next_occurrence_at: null })
  );
  return updated ?? row;
};

export type AssessmentRecurrenceStatus = 'none' | 'active' | 'stalled';

// An open recurring assessment is "stalled" when nothing will reopen it: no pending run, or the
// pending run ended up failed/cancelled/missing (#4012).
export const getAssessmentRecurrenceStatus = async (
  tx: DatabaseAdapter,
  row: AssessmentDbResult
): Promise<AssessmentRecurrenceStatus> => {
  if (row.status !== 'open' || row.recurrence.type === 'none') return 'none';
  if (!row.pending_occurrence_job_run_id) return 'stalled';
  const run = await tx.jobs.getRun(row.pending_occurrence_job_run_id);
  return run?.status === 'queued' || run?.status === 'running' ? 'active' : 'stalled';
};

// Re-creates the successor run for a stalled assessment. An overdue next date runs immediately.
export const resumeAssessmentRecurrence = async (
  tx: DatabaseAdapter,
  workspace: string,
  row: AssessmentDbResult,
  now: Date
): Promise<AssessmentDbResult | null> => {
  if ((await getAssessmentRecurrenceStatus(tx, row)) !== 'stalled') return null;

  const nextOccurrenceAt = computeNextOccurrenceAt(row.recurrence, now);
  const planned =
    row.next_occurrence_at && row.next_occurrence_at.getTime() < nextOccurrenceAt.getTime()
      ? new Date(Math.max(row.next_occurrence_at.getTime(), now.getTime()))
      : nextOccurrenceAt;
  const run = await enqueueOneOffJobRun(
    tx,
    {
      workspace,
      jobType: ASSESSMENT_RECURRENCE_JOB_TYPE,
      systemIdentity: ASSESSMENT_RECURRENCE_SYSTEM_IDENTITY,
      payload: { assessmentId: row.id },
      maxAttempts: ASSESSMENT_RECURRENCE_MAX_ATTEMPTS
    },
    planned
  );
  const updated = await tx.project.assessments.updateAssessment(
    workspace,
    row.project_id,
    row.id,
    toAssessmentUpdateInput(row, {
      pending_occurrence_job_run_id: run.id,
      next_occurrence_at: planned
    })
  );
  return updated ?? row;
};

const isAssessmentRecurrencePayload = (
  value: Record<string, unknown>
): value is { assessmentId: string } => typeof value['assessmentId'] === 'string';

export const createAssessmentRecurrenceJobHandler =
  (db: DatabaseAdapter) =>
  async (context: {
    jobId: string;
    workspace: string;
    payload: Record<string, unknown>;
    signal: AbortSignal;
  }) => {
    if (!isAssessmentRecurrencePayload(context.payload)) {
      throw new Error('Assessment recurrence job has an invalid payload');
    }
    const { assessmentId } = context.payload;

    try {
      return await rollover(db, context, assessmentId);
    } catch (error) {
      throw error instanceof RetryableJobError
        ? error
        : new RetryableJobError(error instanceof Error ? error.message : String(error));
    }
  };

// Records the definition the ending cycle was answered under, so earlier cycles can still be
// displayed and exported after scope or fields change.
const recordEndedCycle = async (
  tx: DatabaseAdapter,
  workspace: string,
  assessment: AssessmentDbResult,
  now: Date
) => {
  const entities = await listAllCatalogEntities(tx, workspace);
  await tx.project.assessmentCycles.insertAssessmentCycleIfAbsent({
    workspace,
    assessment_id: assessment.id,
    occurrence: assessment.current_occurrence,
    mode: assessment.mode,
    scope: assessment.scope,
    scope_conditions: assessment.scope_conditions,
    fields: assessment.fields,
    groups: assessment.groups,
    entity_ids: entities
      .filter(entity => isEntityInAssessmentScope(entity, assessment))
      .map(entity => entity.id),
    closed_at: now
  });
};

const rollover = (
  db: DatabaseAdapter,
  context: { jobId: string; workspace: string },
  assessmentId: string
) =>
  db.core.transaction(async tx => {
    const row = await tx.project.assessments.getAssessmentById(context.workspace, assessmentId, {
      forUpdate: true
    });
    if (row?.status !== 'open' || row.recurrence.type === 'none') {
      return { skipped: true };
    }

    const consumed = await tx.project.assessments.consumePendingOccurrenceJobRun(
      context.workspace,
      row.id,
      context.jobId
    );
    if (!consumed) return { skipped: true };

    const now = new Date();
    await recordEndedCycle(tx, context.workspace, consumed, now);
    await closeAssessmentGovernanceCase(tx, context.workspace, consumed.id);

    const assignedTeamIds = await filterExistingTeamIds(
      tx,
      context.workspace,
      consumed.assigned_team_ids
    );
    const reopened = await tx.project.assessments.updateAssessment(
      context.workspace,
      consumed.project_id,
      consumed.id,
      toAssessmentUpdateInput(consumed, {
        assigned_team_ids: assignedTeamIds,
        current_occurrence: consumed.current_occurrence + 1,
        due_at: computeCycleDueAt(now, consumed.response_window_days),
        updated_at: now
      })
    );
    if (!reopened) return { skipped: true };

    await openAssessmentGovernanceCase(
      tx,
      context.workspace,
      ASSESSMENT_RECURRENCE_SYSTEM_USER_ID,
      reopened
    );

    await logAudit(tx, {
      userId: ASSESSMENT_RECURRENCE_SYSTEM_USER_ID,
      workspace: context.workspace,
      operation: 'update',
      entityType: 'assessment',
      entityId: reopened.id,
      entityName: reopened.name,
      changes: computeChanges(extractEntityFields(consumed), extractEntityFields(reopened))
    });

    const scheduled = await scheduleNextAssessmentOccurrence(tx, context.workspace, reopened, now);

    return {
      assessmentId: scheduled.id,
      occurrence: scheduled.current_occurrence,
      nextOccurrenceAt: scheduled.next_occurrence_at?.toISOString() ?? null
    };
  });
