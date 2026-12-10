import { randomUUID } from 'node:crypto';
import { HTTPError } from 'h3';
import { beforeEach, expect, it, vi } from 'vitest';
import { buildAuthorizationContext, type EntitySchema } from '@arch-register/permissions';
import type { AuthenticatedEvent } from '../../middleware/auth';
import {
  exportAssessmentResponsesCsv,
  listAssessmentResponses
} from '../../domain/project/assessmentResponseOperations';
import { runContractSuiteAgainstBothDrivers } from './harness';
import type { DatabaseAdapter } from '../database';
import {
  buildFixtureEntityGrant,
  createFixtureEntity,
  createFixtureProject,
  createFixtureSchema,
  createFixtureUser,
  createFixtureWorkspace
} from '../testSupport/fixtures';

const mocks = vi.hoisted(() => ({
  workspace: '',
  buildCtx: undefined as undefined | (() => unknown),
  projectAccess: true
}));

// Real filterVisibleEntities and entity permission scope: a passthrough mock would hide visibility bugs.
vi.mock('../../domain/auth/authorization', async importOriginal => ({
  ...(await importOriginal<typeof import('../../domain/auth/authorization')>()),
  buildApiEntityAuthCtx: vi.fn(async () => mocks.buildCtx!()),
  requireProjectAccess: vi.fn(() => {
    if (!mocks.projectAccess) {
      throw new HTTPError({ status: 403, message: 'Forbidden' });
    }
  })
}));

vi.mock('../../domain/workspace/resolveWorkspace', () => ({
  resolveWorkspace: vi.fn(async () => mocks.workspace)
}));

const event = { context: { user: { id: 'user-1' } } } as unknown as AuthenticatedEvent;
const now = new Date('2026-06-01T12:00:00.000Z');

const setup = async (db: DatabaseAdapter, assessmentOverrides: Record<string, unknown> = {}) => {
  const workspace = await createFixtureWorkspace(db);
  mocks.workspace = workspace;
  const user = await createFixtureUser(db);
  const schemaId = await createFixtureSchema(db, workspace);
  const visible = await createFixtureEntity(db, workspace, schemaId, { name: 'Visible Entity' });
  const restricted = await createFixtureEntity(db, workspace, schemaId, {
    name: 'Restricted Entity'
  });
  const project = await createFixtureProject(db, workspace);
  const grants = await db.catalog.replaceEntityGrants(workspace, visible.id, [
    buildFixtureEntityGrant(workspace, visible.id, 'user', user.id)
  ]);
  const schemas = [(await db.catalog.getSchema(workspace, schemaId))!] as EntitySchema[];

  const assessment = await db.project.assessments.createAssessment({
    id: randomUUID(),
    workspace,
    project_id: project.id,
    name: 'Visibility assessment',
    description: '',
    status: 'open',
    mode: 'fields',
    scope: [schemaId],
    scope_conditions: [],
    fields: [{ id: 'f1', label: 'Rating', type: 'rating', requirementLevel: 'required' }],
    groups: [],
    assigned_team_ids: [],
    due_at: null,
    recurrence: { type: 'none' },
    response_window_days: null,
    current_occurrence: 2,
    pending_occurrence_job_run_id: null,
    next_occurrence_at: null,
    created_at: now,
    updated_at: now,
    ...assessmentOverrides
  });

  for (const occurrence of [1, 2]) {
    for (const entity of [visible, restricted]) {
      await db.project.assessmentResponses.upsertAssessmentResponse({
        workspace,
        assessment_id: assessment.id,
        entity_id: entity.id,
        occurrence,
        values: { f1: 3 },
        updated_by: null
      });
    }
  }

  const ctxFor = (workspaceRole: 'editor' | null) => () =>
    buildAuthorizationContext({
      userId: user.id,
      globalRoles: [],
      workspaceRole,
      teamAssignments: [],
      schemas,
      entities: [visible, restricted],
      grants
    });

  return { assessment, visible, restricted, ctxFor };
};

runContractSuiteAgainstBothDrivers('Assessment response entity visibility', getDb => {
  beforeEach(() => {
    mocks.projectAccess = true;
  });

  it.each([undefined, 1, 2])(
    'lists only responses for entities the caller can view (cycle %s)',
    async cycle => {
      const db = getDb();
      const { assessment, visible, ctxFor } = await setup(db);
      mocks.buildCtx = ctxFor(null);

      const result = await listAssessmentResponses(
        db,
        mocks.workspace,
        assessment.id,
        event,
        cycle
      );
      expect(result.map(r => r.entity_id)).toEqual([visible.id]);
    }
  );

  it.each([undefined, 1, 2])(
    'exports only entities the caller can view (cycle %s)',
    async cycle => {
      const db = getDb();
      const { assessment, ctxFor } = await setup(db);
      mocks.buildCtx = ctxFor(null);

      const csv = await (
        await exportAssessmentResponsesCsv(db, mocks.workspace, assessment.id, event, cycle)
      ).body.text();
      expect(csv).toContain('Visible Entity');
      expect(csv).not.toContain('Restricted Entity');
    }
  );

  it('shows everything to a caller with workspace-wide view access', async () => {
    const db = getDb();
    const { assessment, ctxFor } = await setup(db);
    mocks.buildCtx = ctxFor('editor');

    expect(
      await listAssessmentResponses(db, mocks.workspace, assessment.id, event, 1)
    ).toHaveLength(2);
    const csv = await (
      await exportAssessmentResponsesCsv(db, mocks.workspace, assessment.id, event, 1)
    ).body.text();
    expect(csv).toContain('Visible Entity');
    expect(csv).toContain('Restricted Entity');
  });

  it('still enforces project access', async () => {
    const db = getDb();
    const { assessment, ctxFor } = await setup(db);
    mocks.buildCtx = ctxFor('editor');
    mocks.projectAccess = false;

    await expect(
      listAssessmentResponses(db, mocks.workspace, assessment.id, event, 1)
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      exportAssessmentResponsesCsv(db, mocks.workspace, assessment.id, event, 1)
    ).rejects.toMatchObject({ status: 403 });
  });

  it('still applies scope conditions to the export', async () => {
    const db = getDb();
    const { assessment, ctxFor } = await setup(db, {
      scope_conditions: [{ fieldId: 'name', op: 'equals', value: 'Nothing matches this' }]
    });
    mocks.buildCtx = ctxFor('editor');

    const csv = await (
      await exportAssessmentResponsesCsv(db, mocks.workspace, assessment.id, event, 1)
    ).body.text();
    expect(csv).not.toContain('Visible Entity');
    expect(csv).not.toContain('Restricted Entity');
  });
});
