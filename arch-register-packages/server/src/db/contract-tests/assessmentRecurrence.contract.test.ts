import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import type { AuthenticatedEvent } from '../../middleware/auth';
import {
  updateAssessment,
  updateAssessmentStatus
} from '../../domain/project/assessmentOperations';
import { runContractSuiteAgainstBothDrivers } from './harness';
import type { DatabaseAdapter } from '../database';
import {
  createFixtureProject,
  createFixtureUser,
  createFixtureWorkspace,
  createFullFixtureSet
} from '../testSupport/fixtures';
import {
  ASSESSMENT_RECURRENCE_JOB_TYPE,
  ASSESSMENT_RECURRENCE_SYSTEM_IDENTITY,
  createAssessmentRecurrenceJobHandler
} from '../../domain/project/assessmentRecurrenceJob';

const mocks = vi.hoisted(() => ({ workspace: '', userId: '' }));

vi.mock('../../domain/auth/authorization', () => ({
  buildApiEntityAuthCtx: vi.fn(async () => ({ userId: mocks.userId })),
  canAccessProject: vi.fn(() => true),
  filterVisibleEntities: vi.fn((_context, entities) => entities),
  requireProjectAccess: vi.fn(),
  requireProjectAction: vi.fn()
}));

vi.mock('../../domain/workspace/resolveWorkspace', () => ({
  resolveWorkspace: vi.fn(async () => mocks.workspace)
}));

const event = { context: { user: { id: 'user-1' } } } as unknown as AuthenticatedEvent;

const now = new Date('2026-06-01T12:00:00.000Z');

const createPendingAssessment = async (
  db: DatabaseAdapter,
  options: { assignedTeamIds?: string[] } = {}
) => {
  const { workspace, project } = await createFullFixtureSet(db);
  const assessmentId = randomUUID();
  const pendingJobId = randomUUID();

  await db.jobs.enqueueOneOffRun({
    id: pendingJobId,
    workspace,
    job_type: ASSESSMENT_RECURRENCE_JOB_TYPE,
    system_identity: ASSESSMENT_RECURRENCE_SYSTEM_IDENTITY,
    payload: { assessmentId },
    priority: 5,
    planned_at: now,
    created_at: now,
    max_attempts: 1,
    dedupe_key: null
  });

  const assessment = await db.project.assessments.createAssessment({
    id: assessmentId,
    workspace,
    project_id: project,
    name: `Recurring assessment ${assessmentId}`,
    description: '',
    status: 'open',
    mode: 'confirm',
    scope: [],
    scope_conditions: [],
    fields: [],
    groups: [],
    assigned_team_ids: options.assignedTeamIds ?? [],
    due_at: now,
    recurrence: { type: 'weekly', intervalWeeks: 1 },
    response_window_days: 7,
    current_occurrence: 1,
    pending_occurrence_job_run_id: pendingJobId,
    next_occurrence_at: now,
    created_at: now,
    updated_at: now
  });

  return { workspace, project, assessment, pendingJobId };
};

const handlerContext = (workspace: string, assessmentId: string, jobId: string) => ({
  jobId,
  workspace,
  payload: { assessmentId },
  signal: new AbortController().signal
});

const listAssessmentRuns = async (db: DatabaseAdapter, workspace: string) =>
  (
    await db.jobs.listRuns(workspace, {
      jobType: ASSESSMENT_RECURRENCE_JOB_TYPE,
      limit: 100,
      offset: 0
    })
  ).items;

runContractSuiteAgainstBothDrivers('Assessment recurrence idempotency', getDb => {
  it('consumes only the matching pending job run ID', async () => {
    const db = getDb();
    const { workspace, assessment, pendingJobId } = await createPendingAssessment(db);

    expect(
      await db.project.assessments.consumePendingOccurrenceJobRun(
        workspace,
        assessment.id,
        randomUUID()
      )
    ).toBeNull();
    expect(
      (await db.project.assessments.getAssessmentById(workspace, assessment.id))!
        .pending_occurrence_job_run_id
    ).toBe(pendingJobId);

    const consumed = await db.project.assessments.consumePendingOccurrenceJobRun(
      workspace,
      assessment.id,
      pendingJobId
    );
    expect(consumed).not.toBeNull();
    expect(consumed!.pending_occurrence_job_run_id).toBeNull();
    expect(
      await db.project.assessments.consumePendingOccurrenceJobRun(
        workspace,
        assessment.id,
        pendingJobId
      )
    ).toBeNull();
  });

  it('advances once and creates one successor when the same run is replayed', async () => {
    const db = getDb();
    const { workspace, assessment, pendingJobId } = await createPendingAssessment(db);
    const handler = createAssessmentRecurrenceJobHandler(db);
    const context = handlerContext(workspace, assessment.id, pendingJobId);

    const first = await handler(context);
    const replay = await handler(context);

    expect(first).toMatchObject({ assessmentId: assessment.id, occurrence: 2 });
    expect(replay).toEqual({ skipped: true });

    const stored = (await db.project.assessments.getAssessmentById(workspace, assessment.id))!;
    const runs = await listAssessmentRuns(db, workspace);
    const auditLogs = (await db.audit.listAuditLogs(workspace)).filter(
      log => log.entity_type === 'assessment' && log.entity_id === assessment.id
    );
    const cases = await db.governance.listCases(workspace, { subjectId: assessment.id });

    expect(stored.current_occurrence).toBe(2);
    expect(stored.pending_occurrence_job_run_id).not.toBe(pendingJobId);
    expect(runs).toHaveLength(2);
    expect(auditLogs).toHaveLength(1);
    expect(cases).toHaveLength(0);
  });

  it('skips stale or replaced IDs without side effects', async () => {
    const db = getDb();
    const { workspace, assessment, pendingJobId } = await createPendingAssessment(db);
    const handler = createAssessmentRecurrenceJobHandler(db);

    const result = await handler(handlerContext(workspace, assessment.id, randomUUID()));

    expect(result).toEqual({ skipped: true });
    expect(await db.project.assessments.getAssessmentById(workspace, assessment.id)).toMatchObject({
      current_occurrence: 1,
      pending_occurrence_job_run_id: pendingJobId
    });
    expect(await listAssessmentRuns(db, workspace)).toHaveLength(1);
    expect(await db.audit.listAuditLogs(workspace)).toHaveLength(0);
    expect(await db.governance.listCases(workspace, { subjectId: assessment.id })).toHaveLength(0);
  });

  it('allows only one concurrent execution to apply the transition', async () => {
    const db = getDb();
    const teamId = randomUUID();
    const workspace = await createFixtureWorkspace(db);
    await db.workspace.replaceTeams(workspace, [
      {
        id: teamId,
        workspace,
        name: 'Review team',
        sort_order: 0,
        color: null,
        description: '',
        created_at: now
      }
    ]);
    const project = await createFixtureProject(db, workspace);
    const assessmentId = randomUUID();
    const pendingJobId = randomUUID();
    await db.jobs.enqueueOneOffRun({
      id: pendingJobId,
      workspace,
      job_type: ASSESSMENT_RECURRENCE_JOB_TYPE,
      system_identity: ASSESSMENT_RECURRENCE_SYSTEM_IDENTITY,
      payload: { assessmentId },
      priority: 5,
      planned_at: now,
      created_at: now,
      max_attempts: 1,
      dedupe_key: null
    });
    const assessment = await db.project.assessments.createAssessment({
      id: assessmentId,
      workspace,
      project_id: project.id,
      name: `Concurrent assessment ${assessmentId}`,
      description: '',
      status: 'open',
      mode: 'confirm',
      scope: [],
      scope_conditions: [],
      fields: [],
      groups: [],
      assigned_team_ids: [teamId],
      due_at: now,
      recurrence: { type: 'weekly', intervalWeeks: 1 },
      response_window_days: 7,
      current_occurrence: 1,
      pending_occurrence_job_run_id: pendingJobId,
      next_occurrence_at: now,
      created_at: now,
      updated_at: now
    });
    const handler = createAssessmentRecurrenceJobHandler(db);

    const results = await Promise.all([
      handler(handlerContext(workspace, assessment.id, pendingJobId)),
      handler(handlerContext(workspace, assessment.id, pendingJobId))
    ]);

    expect(results.filter(result => result && !('skipped' in result))).toHaveLength(1);
    expect(results.filter(result => result?.skipped === true)).toHaveLength(1);
    expect(
      (await db.project.assessments.getAssessmentById(workspace, assessment.id))!.current_occurrence
    ).toBe(2);
    expect(await listAssessmentRuns(db, workspace)).toHaveLength(2);
    expect(await db.audit.listAuditLogs(workspace)).toHaveLength(1);
    expect(await db.governance.listCases(workspace, { subjectId: assessment.id })).toHaveLength(1);
  });

  const teamRow = (workspace: string, id: string, sortOrder: number) => ({
    id,
    workspace,
    name: `Team ${sortOrder}`,
    sort_order: sortOrder,
    color: null,
    description: '',
    created_at: now
  });

  // Wraps db so that creating a governance assignment inside a transaction fails
  const withFailingAssignments = (db: DatabaseAdapter): DatabaseAdapter => {
    const bindFns = <T extends object>(target: T, overrides: Record<string, unknown>) =>
      new Proxy(target, {
        get: (t, prop) => {
          if (typeof prop === 'string' && prop in overrides) return overrides[prop];
          const value = Reflect.get(t, prop);
          return typeof value === 'function' ? value.bind(t) : value;
        }
      });
    const core = bindFns(db.core, {
      transaction: (cb: (tx: DatabaseAdapter) => Promise<unknown>) =>
        db.core.transaction(tx =>
          cb(
            bindFns(tx, {
              governance: bindFns(tx.governance, {
                createAssignment: async () => {
                  throw new Error('assignment failed');
                }
              })
            }) as DatabaseAdapter
          )
        )
    });
    return bindFns(db, { core }) as DatabaseAdapter;
  };

  it('skips removed teams and keeps acknowledgements for remaining teams on rollover', async () => {
    const db = getDb();
    const teamA = randomUUID();
    const teamB = randomUUID();
    const { workspace, assessment, pendingJobId } = await createPendingAssessment(db, {
      assignedTeamIds: []
    });
    await db.workspace.replaceTeams(workspace, [
      teamRow(workspace, teamA, 0),
      teamRow(workspace, teamB, 1)
    ]);
    const stored = await db.project.assessments.getAssessmentById(workspace, assessment.id);
    await db.project.assessments.updateAssessment(workspace, stored!.project_id, stored!.id, {
      ...stored!,
      assigned_team_ids: [teamA, teamB]
    });
    const handler = createAssessmentRecurrenceJobHandler(db);

    // Team B is removed before the rollover runs
    await db.workspace.replaceTeams(workspace, [teamRow(workspace, teamA, 0)]);
    await handler(handlerContext(workspace, assessment.id, pendingJobId));

    const after = await db.project.assessments.getAssessmentById(workspace, assessment.id);
    expect(after).toMatchObject({ current_occurrence: 2, assigned_team_ids: [teamA] });
    expect(await listAssessmentRuns(db, workspace)).toHaveLength(2);
    const cases = await db.governance.listCases(workspace, { subjectId: assessment.id });
    expect(cases).toHaveLength(1);
  });

  it('rolls over without a case when all assigned teams were removed', async () => {
    const db = getDb();
    const { workspace, assessment, pendingJobId } = await createPendingAssessment(db, {
      assignedTeamIds: [randomUUID()]
    });
    const handler = createAssessmentRecurrenceJobHandler(db);

    await handler(handlerContext(workspace, assessment.id, pendingJobId));

    expect(await db.project.assessments.getAssessmentById(workspace, assessment.id)).toMatchObject({
      current_occurrence: 2,
      assigned_team_ids: []
    });
    expect(await listAssessmentRuns(db, workspace)).toHaveLength(2);
    expect(await db.governance.listCases(workspace, { subjectId: assessment.id })).toHaveLength(0);
  });

  it('rolls back the claim and all recurrence side effects when governance fails', async () => {
    const db = getDb();
    const teamId = randomUUID();
    const { workspace, assessment, pendingJobId } = await createPendingAssessment(db, {
      assignedTeamIds: []
    });
    await db.workspace.replaceTeams(workspace, [teamRow(workspace, teamId, 0)]);
    const stored = await db.project.assessments.getAssessmentById(workspace, assessment.id);
    await db.project.assessments.updateAssessment(workspace, stored!.project_id, stored!.id, {
      ...stored!,
      assigned_team_ids: [teamId]
    });
    const handler = createAssessmentRecurrenceJobHandler(withFailingAssignments(db));

    await expect(handler(handlerContext(workspace, assessment.id, pendingJobId))).rejects.toThrow();

    expect(await db.project.assessments.getAssessmentById(workspace, assessment.id)).toMatchObject({
      current_occurrence: 1,
      pending_occurrence_job_run_id: pendingJobId
    });
    expect(await listAssessmentRuns(db, workspace)).toHaveLength(1);
    expect(await db.audit.listAuditLogs(workspace)).toHaveLength(0);
    expect(await db.governance.listCases(workspace, { subjectId: assessment.id })).toHaveLength(0);
  });

  // Runs the recurrence job to completion right after the edit's first (pre-transaction) read
  const rolloverAfterFirstRead = (
    db: DatabaseAdapter,
    workspace: string,
    assessmentId: string,
    jobId: string
  ) => {
    const original = db.project.assessments.getAssessmentById.bind(db.project.assessments);
    let triggered = false;
    db.project.assessments.getAssessmentById = async (ws, id, options) => {
      const result = await original(ws, id, options);
      if (!triggered) {
        triggered = true;
        await createAssessmentRecurrenceJobHandler(db)(
          handlerContext(workspace, assessmentId, jobId)
        );
      }
      return result;
    };
  };

  const expectRolloverKept = async (
    db: DatabaseAdapter,
    workspace: string,
    assessmentId: string,
    originalJobId: string
  ) => {
    const stored = (await db.project.assessments.getAssessmentById(workspace, assessmentId))!;
    expect(stored.current_occurrence).toBe(2);
    expect(stored.pending_occurrence_job_run_id).not.toBeNull();
    expect(stored.pending_occurrence_job_run_id).not.toBe(originalJobId);
    expect(stored.due_at!.getTime()).toBeGreaterThan(now.getTime());

    const successor = await createAssessmentRecurrenceJobHandler(db)(
      handlerContext(workspace, assessmentId, stored.pending_occurrence_job_run_id!)
    );
    expect(successor).toMatchObject({ assessmentId, occurrence: 3 });
  };

  it('keeps a rollover that commits between an edit read and its write', async () => {
    const db = getDb();
    const { workspace, project, assessment, pendingJobId } = await createPendingAssessment(db);
    mocks.workspace = workspace;
    mocks.userId = (await createFixtureUser(db)).id;
    rolloverAfterFirstRead(db, workspace, assessment.id, pendingJobId);

    await updateAssessment(
      db,
      workspace,
      assessment.id,
      { project_id: project, name: 'Renamed', mode: 'confirm' } as never,
      event
    );

    expect((await db.project.assessments.getAssessmentById(workspace, assessment.id))!.name).toBe(
      'Renamed'
    );
    await expectRolloverKept(db, workspace, assessment.id, pendingJobId);
  });

  it('keeps a rollover that commits between a status update read and its write', async () => {
    const db = getDb();
    const { workspace, assessment, pendingJobId } = await createPendingAssessment(db);
    mocks.workspace = workspace;
    mocks.userId = (await createFixtureUser(db)).id;
    rolloverAfterFirstRead(db, workspace, assessment.id, pendingJobId);

    // Re-opening an already open assessment is a lifecycle write that must not revert the rollover
    await updateAssessmentStatus(db, workspace, assessment.id, { status: 'open' }, event);

    await expectRolloverKept(db, workspace, assessment.id, pendingJobId);
  });
});
