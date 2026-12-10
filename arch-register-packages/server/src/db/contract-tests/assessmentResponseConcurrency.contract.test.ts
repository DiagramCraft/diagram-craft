import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import type { AuthenticatedEvent } from '../../middleware/auth';
import { deleteAssessment } from '../../domain/project/assessmentOperations';
import { upsertAssessmentResponse } from '../../domain/project/assessmentResponseOperations';
import { runContractSuiteAgainstBothDrivers } from './harness';
import type { DatabaseAdapter } from '../database';
import { createFixtureUser, createFullFixtureSet } from '../testSupport/fixtures';

const mocks = vi.hoisted(() => ({ workspace: '', userId: '' }));

vi.mock('../../domain/auth/authorization', () => ({
  buildApiAuthCtx: vi.fn(async () => ({ userId: mocks.userId })),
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
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

const setup = async (db: DatabaseAdapter) => {
  const { workspace, project, schema, entity } = await createFullFixtureSet(db);
  mocks.workspace = workspace;
  mocks.userId = (await createFixtureUser(db)).id;
  const assessment = await db.project.assessments.createAssessment({
    id: randomUUID(),
    workspace,
    project_id: project,
    name: 'Concurrency assessment',
    description: '',
    status: 'open',
    mode: 'confirm',
    scope: [schema],
    scope_conditions: [],
    fields: [],
    groups: [],
    assigned_team_ids: [],
    due_at: now,
    recurrence: { type: 'none' },
    response_window_days: 7,
    current_occurrence: 1,
    pending_occurrence_job_run_id: null,
    next_occurrence_at: null,
    created_at: now,
    updated_at: now
  } as never);
  return { workspace, project, entity, assessment };
};

const saveResponse = (db: DatabaseAdapter, ws: string, assessmentId: string, entityId: string) =>
  upsertAssessmentResponse(
    db,
    ws,
    assessmentId,
    entityId,
    { expected_occurrence: 1, values: {} },
    event
  );

// Resolves to 'pending' when the promise has not settled within the grace period
const settledWithin = async (promise: Promise<unknown>, ms: number) => {
  let settled = false;
  const tracked = promise.then(
    () => (settled = true),
    () => (settled = true)
  );
  await Promise.race([tracked, sleep(ms)]);
  return settled;
};

runContractSuiteAgainstBothDrivers('Assessment response write serialization', getDb => {
  it('rejects a save that races with a rollover instead of writing to the completed cycle', async () => {
    const db = getDb();
    const { workspace, project, entity, assessment } = await setup(db);

    let save: Promise<unknown> | undefined;
    let saveSettledEarly = true;
    await db.core.transaction(async tx => {
      // Hold the assessment row lock, like an in-flight rollover
      const locked = (await tx.project.assessments.getAssessmentById(workspace, assessment.id, {
        forUpdate: true
      }))!;
      save = saveResponse(db, workspace, assessment.id, entity);
      save.catch(() => {});
      saveSettledEarly = await settledWithin(save, 300);

      const { id: _id, workspace: _ws, project_id: _p, created_at: _c, ...rest } = locked;
      await tx.project.assessments.updateAssessment(workspace, project, assessment.id, {
        ...rest,
        current_occurrence: 2
      });
    });

    await expect(save).rejects.toMatchObject({ status: 409 });
    // The save must have waited for the lock; on SQLite writers are serialized anyway
    if (db.core.driver === 'postgres') expect(saveSettledEarly).toBe(false);
    expect(
      await db.project.assessmentResponses.listAssessmentResponses(workspace, assessment.id, 1)
    ).toEqual([]);
  });

  it('does not let a first response be erased by a concurrent deletion', async () => {
    const db = getDb();
    const { workspace, entity, assessment } = await setup(db);

    let save: Promise<unknown> | undefined;
    let deleted = false;
    await db.core.transaction(async tx => {
      await tx.project.assessments.getAssessmentById(workspace, assessment.id, {
        forUpdate: true
      });
      save = saveResponse(db, workspace, assessment.id, entity);
      save.catch(() => {});
      await settledWithin(save, 300);
      await tx.project.assessments.deleteAssessment(
        workspace,
        assessment.project_id,
        assessment.id
      );
      deleted = true;
    });

    expect(deleted).toBe(true);
    // The save re-reads the assessment under the lock after the delete committed
    await expect(save).rejects.toMatchObject({ status: 404 });
  });

  it('keeps a committed response and refuses the deletion', async () => {
    const db = getDb();
    const { workspace, entity, assessment } = await setup(db);

    await saveResponse(db, workspace, assessment.id, entity);

    await expect(deleteAssessment(db, workspace, assessment.id, event)).rejects.toMatchObject({
      status: 409
    });
    expect(
      await db.project.assessmentResponses.countAssessmentResponses(workspace, assessment.id)
    ).toBe(1);
  });
});
