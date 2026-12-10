import { describe, expect, it, vi } from 'vitest';
import type { DatabaseAdapter } from '../../db/database';
import type { AuthenticatedEvent } from '../../middleware/auth';
import type { AssessmentDbResult } from './db/projectDatabase';
import {
  ASSESSMENT_RESPONSE_CASE_KIND,
  createAssessmentGovernanceRegistry,
  deleteAssessment,
  getAssessment,
  listAssessments,
  listAssessmentsForEntity,
  resumeAssessmentRecurrenceOperation,
  updateAssessment,
  updateAssessmentStatus
} from './assessmentOperations';
import type { UpdateAssessmentRequest } from '@arch-register/api-types/assessmentContract';
import type { GovernanceCaseDbResult } from '../governance/db/governanceDatabase';
import { listAllCatalogEntities } from '../catalog/entityLoader';
import { filterVisibleEntities } from '../auth/authorization';

vi.mock('../auth/authorization', () => ({
  buildApiAuthCtx: vi.fn(async () => ({ userId: 'user-1' })),
  buildApiEntityAuthCtx: vi.fn(async () => ({ userId: 'user-1' })),
  canAccessProject: vi.fn((_context, owner) => owner === 'allowed'),
  filterVisibleEntities: vi.fn((_context, entities) => entities),
  requireProjectAccess: vi.fn(),
  requireProjectAction: vi.fn()
}));

vi.mock('../workspace/resolveWorkspace', () => ({
  resolveWorkspace: vi.fn(async () => 'ws-1')
}));

vi.mock('../catalog/entityLoader', () => ({
  listAllCatalogEntities: vi.fn(async () => [])
}));

vi.mock('../audit/db/auditLogging', () => ({
  logAudit: vi.fn(async () => {}),
  extractEntityFields: (o: Record<string, unknown>) => o,
  computeChanges: () => ({})
}));

vi.mock('../governance/governanceNotifications', () => ({
  createGovernanceInAppNotifications: vi.fn(async () => {})
}));

const now = new Date('2026-06-01T12:00:00.000Z');

const assessment = (id: string, projectId: string): AssessmentDbResult => ({
  id,
  workspace: 'ws-1',
  project_id: projectId,
  name: id,
  description: '',
  status: 'open',
  mode: 'fields',
  scope: [],
  scope_conditions: [],
  groups: [],
  assigned_team_ids: [],
  due_at: null,
  recurrence: { type: 'none' },
  response_window_days: null,
  current_occurrence: 1,
  pending_occurrence_job_run_id: null,
  next_occurrence_at: null,
  fields: [],
  created_at: now,
  updated_at: now
});

const event = { context: { user: { id: 'user-1' } } } as unknown as AuthenticatedEvent;

describe('createAssessmentGovernanceRegistry', () => {
  it('marks approval and escalation as unsupported while exposing reminder settings', () => {
    expect(
      createAssessmentGovernanceRegistry().get(ASSESSMENT_RESPONSE_CASE_KIND)?.workflowConfig
    ).toEqual({
      supportsApprovals: false,
      supportsReminders: true,
      supportsEscalation: false,
      supportsInitiationFields: false
    });
  });
});

describe('listAssessments', () => {
  it('only returns assessments owned by projects the caller can access', async () => {
    const db = {
      project: {
        assessments: {
          listAssessments: vi.fn(async () => [
            assessment('visible-assessment', 'project-visible'),
            assessment('hidden-assessment', 'project-hidden')
          ])
        },
        projects: {
          listProjects: vi.fn(async () => [
            { id: 'project-visible', name: 'Visible project', owner: 'allowed' },
            { id: 'project-hidden', name: 'Hidden project', owner: 'denied' }
          ])
        },
        assessmentResponses: {
          listAssessmentResponses: vi.fn(async () => [])
        }
      },
      catalog: { listSchemas: vi.fn(async () => []) }
    } as unknown as DatabaseAdapter;

    const result = await listAssessments(db, 'ws-1', event);

    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      id: 'visible-assessment',
      project_id: 'project-visible'
    });
  });
});

describe('listAssessmentsForEntity', () => {
  const entity = {
    id: 'entity-1',
    schema_id: 'schema-service',
    owner: 'owner-1',
    lifecycle: null,
    tags: [],
    data: {},
    completeness: 0
  };

  const run = async (rows: AssessmentDbResult[], entityId = 'entity-1') => {
    vi.mocked(listAllCatalogEntities).mockResolvedValueOnce([entity] as never);
    const db = {
      project: {
        assessments: { listAssessments: vi.fn(async () => rows) },
        projects: {
          listProjects: vi.fn(async () => [{ id: 'project-1', name: 'P', owner: 'allowed' }])
        },
        assessmentResponses: { listAssessmentResponses: vi.fn(async () => []) }
      },
      catalog: { listSchemas: vi.fn(async () => []) }
    } as unknown as DatabaseAdapter;
    return listAssessmentsForEntity(db, 'ws-1', entityId, event);
  };

  const scoped = (id: string, overrides: Partial<AssessmentDbResult> = {}) => ({
    ...assessment(id, 'project-1'),
    scope: ['schema-service'],
    ...overrides
  });

  it('excludes an assessment of the right schema whose scope condition the entity fails', async () => {
    const result = await run([
      scoped('matching'),
      scoped('wrong-owner', {
        scope_conditions: [{ fieldId: '_owner', op: 'equals', value: 'owner-2' }]
      } as Partial<AssessmentDbResult>)
    ]);

    expect(result.map(a => a.id)).toEqual(['matching']);
  });

  it('excludes other schemas and draft/archived assessments', async () => {
    const result = await run([
      scoped('other-schema', { scope: ['schema-other'] }),
      scoped('draft', { status: 'draft' }),
      scoped('archived', { status: 'archived' }),
      scoped('closed', { status: 'closed' })
    ]);

    expect(result.map(a => a.id)).toEqual(['closed']);
  });

  it('rejects an unknown entity with a 404', async () => {
    await expect(run([scoped('a')], 'missing')).rejects.toMatchObject({ status: 404 });
  });

  it('rejects an entity the caller cannot view with a 404', async () => {
    vi.mocked(filterVisibleEntities).mockReturnValueOnce([]);

    await expect(run([scoped('a')])).rejects.toMatchObject({ status: 404 });
  });
});

describe('updateAssessmentStatus', () => {
  const project = { id: 'project-1', owner: 'allowed' };

  const makeDb = (overrides: Partial<AssessmentDbResult> = {}) => {
    const row = { ...assessment('assessment-1', project.id), status: 'draft', ...overrides };
    const updated = { ...row, status: 'draft' as AssessmentDbResult['status'] };
    const governance = {
      createCase: vi.fn(async (input: Record<string, unknown>) => ({
        ...input,
        status: 'open'
      })) as unknown as (input: unknown) => Promise<GovernanceCaseDbResult>,
      createAssignment: vi.fn(async (input: unknown) => input),
      appendEvent: vi.fn(async (input: unknown) => input),
      listCases: vi.fn(async () => [] as GovernanceCaseDbResult[]),
      completeCaseIfOpen: vi.fn(async (id: string) => ({
        id,
        status: 'completed'
      })) as unknown as (
        id: string,
        outcome: string | null,
        at: Date
      ) => Promise<GovernanceCaseDbResult | null>,
      supersedeAllOpenAssignmentsForCase: vi.fn(async () => [] as string[]),
      listAssignmentsForCase: vi.fn(async () => [])
    };
    const db = {
      project: {
        assessments: {
          getAssessmentById: vi.fn(async () => row),
          updateAssessment: vi.fn(
            async (_ws: string, _pid: string, _id: string, patch: unknown) => ({
              ...updated,
              ...(patch as Record<string, unknown>)
            })
          )
        },
        projects: {
          getProject: vi.fn(async () => project)
        },
        assessmentResponses: {
          listAssessmentResponses: vi.fn(async () => [])
        }
      },
      catalog: { listSchemas: vi.fn(async () => []) },
      workspace: {
        listTeams: vi.fn(async () => [
          { id: 'team-a', name: 'Team A' },
          { id: 'team-b', name: 'Team B' }
        ])
      },
      governance: governance,
      jobs: {
        enqueueOneOffRun: vi.fn(async (input: Record<string, unknown>) => ({
          ...input,
          id: 'run-1'
        })),
        cancelQueuedRun: vi.fn(async () => null),
        getRun: vi.fn(async () => null)
      },
      notification: {
        markReadByAssignmentIds: vi.fn(async () => {}),
        markReadByCaseIds: vi.fn(async () => {})
      },
      governanceCaseConfig: {
        listCaseConfigForKind: vi.fn(async () => [])
      },
      webhook: {
        listWebhooks: vi.fn(async () => [])
      },
      core: {
        transaction: vi.fn((fn: (tx: DatabaseAdapter) => Promise<unknown>) =>
          fn(db as unknown as DatabaseAdapter)
        )
      }
    };
    return { db: db as unknown as DatabaseAdapter, governance, row };
  };

  it('creates a governance case with one acknowledge assignment per assigned team when opened', async () => {
    const { db, governance } = makeDb({ assigned_team_ids: ['team-a', 'team-b'], due_at: null });

    await updateAssessmentStatus(db, 'ws-1', 'assessment-1', { status: 'open' }, event);

    expect(governance.createCase).toHaveBeenCalledWith(
      expect.objectContaining({
        case_kind: ASSESSMENT_RESPONSE_CASE_KIND,
        subject_id: 'assessment-1'
      })
    );
    expect(governance.createAssignment).toHaveBeenCalledTimes(2);
    expect(governance.createAssignment).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'acknowledge',
        target_type: 'team',
        target_team_id: 'team-a'
      })
    );
  });

  it('does not create a governance case when no teams are assigned', async () => {
    const { db, governance } = makeDb({ assigned_team_ids: [] });

    await updateAssessmentStatus(db, 'ws-1', 'assessment-1', { status: 'open' }, event);

    expect(governance.createCase).not.toHaveBeenCalled();
  });

  it('defaults the first cycle due date from the response window when recurring', async () => {
    const { db } = makeDb({
      due_at: null,
      recurrence: { type: 'weekly', intervalWeeks: 2 },
      response_window_days: 10
    });

    const before = Date.now();
    await updateAssessmentStatus(db, 'ws-1', 'assessment-1', { status: 'open' }, event);

    const calls = vi.mocked(db.project.assessments.updateAssessment).mock.calls;
    const dueAt = (calls[0]![3] as { due_at: Date | null }).due_at;
    const dayMs = 24 * 60 * 60 * 1000;
    expect(dueAt!.getTime()).toBeGreaterThanOrEqual(before + 10 * dayMs);
    expect(dueAt!.getTime()).toBeLessThanOrEqual(Date.now() + 10 * dayMs);
  });

  it('keeps an explicit due date when opening a recurring assessment', async () => {
    const explicit = new Date('2030-01-01T00:00:00.000Z');
    const { db } = makeDb({
      due_at: explicit,
      recurrence: { type: 'weekly', intervalWeeks: 2 },
      response_window_days: 10
    });

    await updateAssessmentStatus(db, 'ws-1', 'assessment-1', { status: 'open' }, event);

    const calls = vi.mocked(db.project.assessments.updateAssessment).mock.calls;
    expect((calls[0]![3] as { due_at: Date | null }).due_at).toEqual(explicit);
  });

  it('leaves a one-off assessment without a due date', async () => {
    const { db } = makeDb({
      due_at: null,
      recurrence: { type: 'none' },
      response_window_days: null
    });

    await updateAssessmentStatus(db, 'ws-1', 'assessment-1', { status: 'open' }, event);

    const calls = vi.mocked(db.project.assessments.updateAssessment).mock.calls;
    expect((calls[0]![3] as { due_at: Date | null }).due_at).toBeNull();
  });

  it('preserves groups on a status-only update', async () => {
    const { db } = makeDb({ groups: [{ id: 'g1', name: 'Basics' }] });

    await updateAssessmentStatus(db, 'ws-1', 'assessment-1', { status: 'open' }, event);

    expect(db.project.assessments.updateAssessment).toHaveBeenCalledWith(
      'ws-1',
      'project-1',
      'assessment-1',
      expect.objectContaining({ groups: [{ id: 'g1', name: 'Basics' }] })
    );
  });

  it.each([
    ['draft', 'open'],
    ['open', 'closed']
  ] as const)('preserves the assessment type when moving from %s to %s', async (from, to) => {
    const { db } = makeDb({ status: from, assessment_type_id: 'type-1' });

    await updateAssessmentStatus(db, 'ws-1', 'assessment-1', { status: to }, event);

    for (const call of vi.mocked(db.project.assessments.updateAssessment).mock.calls) {
      expect(call[3]).toEqual(expect.objectContaining({ assessment_type_id: 'type-1' }));
    }
  });

  it('closes the open governance case when the assessment leaves open status', async () => {
    const openCase: GovernanceCaseDbResult = {
      id: 'case-1',
      workspace: 'ws-1',
      caseKind: ASSESSMENT_RESPONSE_CASE_KIND,
      status: 'open'
    } as unknown as GovernanceCaseDbResult;
    const { db, governance } = makeDb({ status: 'open', assigned_team_ids: ['team-a'] });
    governance.listCases.mockResolvedValue([openCase]);

    await updateAssessmentStatus(db, 'ws-1', 'assessment-1', { status: 'closed' }, event);

    expect(governance.completeCaseIfOpen).toHaveBeenCalledWith(
      'case-1',
      'closed',
      expect.any(Date)
    );
    expect(governance.supersedeAllOpenAssignmentsForCase).toHaveBeenCalledWith(
      'case-1',
      expect.any(Date)
    );
  });
});

describe('updateAssessment recurrence', () => {
  const project = { id: 'project-1', owner: 'allowed' };
  const dayMs = 24 * 60 * 60 * 1000;

  const makeDb = (overrides: Partial<AssessmentDbResult> = {}) => {
    let stored: AssessmentDbResult = { ...assessment('assessment-1', project.id), ...overrides };
    const jobs = {
      enqueueOneOffRun: vi.fn(async (input: Record<string, unknown>) => ({
        ...input,
        id: 'run-new'
      })),
      cancelQueuedRun: vi.fn(async () => null),
      getRun: vi.fn(async () => null)
    };
    const db = {
      project: {
        assessments: {
          getAssessmentById: vi.fn(async () => stored),
          updateAssessment: vi.fn(
            async (_ws: string, _pid: string, _id: string, patch: unknown) => {
              stored = { ...stored, ...(patch as Partial<AssessmentDbResult>) };
              return stored;
            }
          )
        },
        projects: { getProject: vi.fn(async () => project) },
        assessmentResponses: { listAssessmentResponses: vi.fn(async () => []) }
      },
      catalog: { listSchemas: vi.fn(async () => []) },
      workspace: { listTeams: vi.fn(async () => []) },
      governance: { listCases: vi.fn(async () => []) },
      jobs,
      core: {
        transaction: vi.fn((fn: (tx: DatabaseAdapter) => Promise<unknown>) =>
          fn(db as unknown as DatabaseAdapter)
        )
      }
    };
    return { db: db as unknown as DatabaseAdapter, jobs, current: () => stored };
  };

  const body = (extra: Partial<UpdateAssessmentRequest> = {}): UpdateAssessmentRequest => ({
    project_id: project.id,
    name: 'assessment-1',
    mode: 'fields',
    ...extra
  });

  const weeklyOpen = {
    status: 'open' as const,
    recurrence: { type: 'weekly' as const, intervalWeeks: 1 },
    response_window_days: 5,
    pending_occurrence_job_run_id: 'run-old',
    next_occurrence_at: new Date('2026-06-08T12:00:00.000Z')
  };

  it('schedules a run and a due date when an open one-off becomes recurring', async () => {
    const { db, jobs, current } = makeDb({ status: 'open' });

    const before = Date.now();
    await updateAssessment(
      db,
      'ws-1',
      'assessment-1',
      body({ recurrence: { type: 'weekly', intervalWeeks: 2 }, response_window_days: 3 }),
      event
    );

    expect(jobs.cancelQueuedRun).not.toHaveBeenCalled();
    expect(jobs.enqueueOneOffRun).toHaveBeenCalledTimes(1);
    const row = current();
    expect(row.pending_occurrence_job_run_id).toBe('run-new');
    expect(row.next_occurrence_at!.getTime()).toBeGreaterThanOrEqual(before + 14 * dayMs);
    expect(row.due_at!.getTime()).toBeGreaterThanOrEqual(before + 3 * dayMs);
  });

  it('replaces the pending run and next date when the cadence changes', async () => {
    const { db, jobs, current } = makeDb(weeklyOpen);

    const before = Date.now();
    await updateAssessment(
      db,
      'ws-1',
      'assessment-1',
      body({ recurrence: { type: 'monthly', intervalMonths: 1 }, response_window_days: 5 }),
      event
    );

    expect(jobs.cancelQueuedRun).toHaveBeenCalledWith('ws-1', 'run-old', expect.any(Date));
    expect(jobs.enqueueOneOffRun).toHaveBeenCalledTimes(1);
    const row = current();
    expect(row.pending_occurrence_job_run_id).toBe('run-new');
    expect(row.next_occurrence_at!.getTime()).toBeGreaterThanOrEqual(before + 28 * dayMs);
  });

  it('cancels the pending run and clears the next date when recurrence is disabled', async () => {
    const { db, jobs, current } = makeDb(weeklyOpen);

    await updateAssessment(
      db,
      'ws-1',
      'assessment-1',
      body({ recurrence: { type: 'none' }, response_window_days: null }),
      event
    );

    expect(jobs.cancelQueuedRun).toHaveBeenCalledWith('ws-1', 'run-old', expect.any(Date));
    expect(jobs.enqueueOneOffRun).not.toHaveBeenCalled();
    expect(current().pending_occurrence_job_run_id).toBeNull();
    expect(current().next_occurrence_at).toBeNull();
  });

  it('keeps the existing rule and pending run when recurrence is omitted', async () => {
    const { db, jobs, current } = makeDb(weeklyOpen);

    await updateAssessment(db, 'ws-1', 'assessment-1', body({ description: 'edited' }), event);

    expect(jobs.cancelQueuedRun).not.toHaveBeenCalled();
    expect(jobs.enqueueOneOffRun).not.toHaveBeenCalled();
    expect(current().recurrence).toEqual({ type: 'weekly', intervalWeeks: 1 });
    expect(current().pending_occurrence_job_run_id).toBe('run-old');
  });

  it('does not schedule anything for a draft assessment', async () => {
    const { db, jobs } = makeDb({ status: 'draft' });

    await updateAssessment(
      db,
      'ws-1',
      'assessment-1',
      body({ recurrence: { type: 'weekly', intervalWeeks: 1 }, response_window_days: 3 }),
      event
    );

    expect(jobs.enqueueOneOffRun).not.toHaveBeenCalled();
  });

  it('rejects a response window longer than the retained recurrence interval', async () => {
    const { db, jobs } = makeDb(weeklyOpen);

    await expect(
      updateAssessment(db, 'ws-1', 'assessment-1', body({ response_window_days: 10 }), event)
    ).rejects.toMatchObject({ status: 400 });
    expect(jobs.enqueueOneOffRun).not.toHaveBeenCalled();
  });

  it('keeps the saved window when only the interval changes and the window still fits', async () => {
    const { db, current } = makeDb(weeklyOpen);

    await updateAssessment(
      db,
      'ws-1',
      'assessment-1',
      body({ recurrence: { type: 'weekly', intervalWeeks: 2 } }),
      event
    );

    expect(current().recurrence).toEqual({ type: 'weekly', intervalWeeks: 2 });
    expect(current().response_window_days).toBe(5);
  });

  it('rejects an interval-only change that leaves the saved window too long', async () => {
    const { db, jobs, current } = makeDb({ ...weeklyOpen, response_window_days: 10 });

    await expect(
      updateAssessment(
        db,
        'ws-1',
        'assessment-1',
        body({ recurrence: { type: 'weekly', intervalWeeks: 1 } }),
        event
      )
    ).rejects.toMatchObject({ status: 400 });
    expect(jobs.enqueueOneOffRun).not.toHaveBeenCalled();
    expect(current().response_window_days).toBe(10);
  });

  it('rejects explicitly clearing the window on a recurring assessment', async () => {
    const { db } = makeDb(weeklyOpen);

    await expect(
      updateAssessment(db, 'ws-1', 'assessment-1', body({ response_window_days: null }), event)
    ).rejects.toMatchObject({ status: 400 });
  });
});

describe('getAssessment team_acknowledge_status', () => {
  const project = { id: 'project-1', owner: 'allowed' };

  it('is empty when no teams are assigned', async () => {
    const row = assessment('assessment-1', project.id);
    const db = {
      project: {
        assessments: {
          getAssessmentById: vi.fn(async () => row)
        },
        projects: {
          getProject: vi.fn(async () => project)
        },
        assessmentResponses: {
          listAssessmentResponses: vi.fn(async () => [])
        }
      },
      catalog: { listSchemas: vi.fn(async () => []) },
      governance: { listCases: vi.fn(async () => []) },
      workspace: { listTeams: vi.fn(async () => []) }
    } as unknown as DatabaseAdapter;

    const result = await getAssessment(db, 'ws-1', 'assessment-1', event);

    expect(result.team_acknowledge_status).toEqual([]);
  });

  it('resolves per-team status and names from the latest governance case', async () => {
    const row = {
      ...assessment('assessment-1', project.id),
      assigned_team_ids: ['team-a', 'team-b']
    };
    const resolvedAt = new Date('2026-06-02T00:00:00.000Z');
    const db = {
      project: {
        assessments: {
          getAssessmentById: vi.fn(async () => row)
        },
        projects: {
          getProject: vi.fn(async () => project)
        },
        assessmentResponses: {
          listAssessmentResponses: vi.fn(async () => [])
        }
      },
      governance: {
        listCases: vi.fn(async () => [
          { id: 'case-1', created_at: new Date('2026-06-01T00:00:00.000Z') }
        ]),
        listAssignmentsForCase: vi.fn(async () => [
          {
            id: 'assign-a',
            target_type: 'team',
            target_team_id: 'team-a',
            status: 'open',
            resolved_at: null
          },
          {
            id: 'assign-b',
            target_type: 'team',
            target_team_id: 'team-b',
            status: 'completed',
            resolved_at: resolvedAt
          }
        ])
      },
      workspace: {
        listTeams: vi.fn(async () => [
          { id: 'team-a', name: 'Team A' },
          { id: 'team-b', name: 'Team B' }
        ])
      },
      catalog: { listSchemas: vi.fn(async () => []) }
    } as unknown as DatabaseAdapter;

    const result = await getAssessment(db, 'ws-1', 'assessment-1', event);

    expect(result.team_acknowledge_status).toEqual([
      { team_id: 'team-a', team_name: 'Team A', status: 'open', resolved_at: null },
      {
        team_id: 'team-b',
        team_name: 'Team B',
        status: 'completed',
        resolved_at: resolvedAt.toISOString()
      }
    ]);
  });

  it('fails closed for stale scope conditions in assessment statistics and API output', async () => {
    const row = {
      ...assessment('assessment-1', project.id),
      scope: ['schema-missing'],
      scope_conditions: [{ fieldId: 'removed-field', op: 'equals' as const, value: 'classified' }]
    };
    const db = {
      project: {
        assessments: {
          getAssessmentById: vi.fn(async () => row)
        },
        projects: {
          getProject: vi.fn(async () => project)
        },
        assessmentResponses: {
          listAssessmentResponses: vi.fn(async () => [
            {
              id: 'response-1',
              workspace: 'ws-1',
              assessment_id: row.id,
              entity_id: 'entity-1',
              occurrence: 1,
              values: {},
              created_at: now,
              updated_at: now,
              updated_by: null,
              updated_by_name: null
            }
          ])
        }
      },
      catalog: { listSchemas: vi.fn(async () => []) },
      governance: { listCases: vi.fn(async () => []) },
      workspace: { listTeams: vi.fn(async () => []) }
    } as unknown as DatabaseAdapter;
    vi.mocked(listAllCatalogEntities).mockResolvedValueOnce([
      {
        id: 'entity-1',
        schema_id: 'schema-missing',
        data: { 'removed-field': 'classified' }
      }
    ] as never);

    const result = await getAssessment(db, 'ws-1', row.id, event);

    expect(result.scope_conditions).toEqual([]);
    expect(result.response_count).toBe(0);
    expect(result.completed_entity_count).toBe(0);
  });

  it('only counts responses for entities the caller can view', async () => {
    const row = assessment('assessment-1', project.id);
    const response = (id: string, entityId: string) => ({
      id,
      workspace: 'ws-1',
      assessment_id: row.id,
      entity_id: entityId,
      occurrence: 1,
      values: {},
      created_at: now,
      updated_at: now,
      updated_by: null,
      updated_by_name: null
    });
    const db = {
      project: {
        assessments: {
          getAssessmentById: vi.fn(async () => row)
        },
        projects: {
          getProject: vi.fn(async () => project)
        },
        assessmentResponses: {
          listAssessmentResponses: vi.fn(async () => [
            response('response-visible', 'entity-visible'),
            response('response-hidden', 'entity-hidden')
          ])
        }
      },
      catalog: { listSchemas: vi.fn(async () => []) },
      governance: { listCases: vi.fn(async () => []) },
      workspace: { listTeams: vi.fn(async () => []) }
    } as unknown as DatabaseAdapter;
    vi.mocked(listAllCatalogEntities).mockResolvedValueOnce([
      { id: 'entity-visible', schema_id: 'schema-1', data: {} },
      { id: 'entity-hidden', schema_id: 'schema-1', data: {} }
    ] as never);
    vi.mocked(filterVisibleEntities).mockImplementationOnce((_context, entities) =>
      entities.filter(entity => entity.id !== 'entity-hidden')
    );

    const result = await getAssessment(db, 'ws-1', row.id, event);

    expect(result.response_count).toBe(1);
  });
});

describe('deleteAssessment', () => {
  const makeDb = (responseCount: number) => {
    const row = { ...assessment('assessment-1', 'project-1'), current_occurrence: 2 };
    const deleteRow = vi.fn(async () => row);
    const db = {
      project: {
        assessments: { getAssessmentById: vi.fn(async () => row), deleteAssessment: deleteRow },
        projects: { getProject: vi.fn(async () => ({ id: 'project-1', owner: 'allowed' })) },
        assessmentResponses: { countAssessmentResponses: vi.fn(async () => responseCount) }
      },
      core: {
        transaction: vi.fn((fn: (tx: DatabaseAdapter) => Promise<unknown>) =>
          fn(db as unknown as DatabaseAdapter)
        )
      }
    };
    return { db: db as unknown as DatabaseAdapter, deleteRow };
  };

  it('rejects deletion when responses exist only in an earlier cycle', async () => {
    const { db, deleteRow } = makeDb(3);

    await expect(deleteAssessment(db, 'ws-1', 'assessment-1', event)).rejects.toMatchObject({
      status: 409
    });
    expect(deleteRow).not.toHaveBeenCalled();
  });

  it('locks the assessment row before counting responses', async () => {
    const { db } = makeDb(0);

    await deleteAssessment(db, 'ws-1', 'assessment-1', event);

    const lockCall = vi
      .mocked(db.project.assessments.getAssessmentById)
      .mock.calls.findIndex(call => (call as unknown[])[2] !== undefined);
    expect(vi.mocked(db.project.assessments.getAssessmentById).mock.calls[lockCall]).toEqual([
      'ws-1',
      'assessment-1',
      { forUpdate: true }
    ]);
    expect(
      vi.mocked(db.project.assessments.getAssessmentById).mock.invocationCallOrder[lockCall]
    ).toBeLessThan(
      vi.mocked(db.project.assessmentResponses.countAssessmentResponses).mock
        .invocationCallOrder[0]!
    );
  });

  it('deletes an assessment without responses', async () => {
    const { db, deleteRow } = makeDb(0);

    await expect(deleteAssessment(db, 'ws-1', 'assessment-1', event)).resolves.toMatchObject({
      success: true
    });
    expect(deleteRow).toHaveBeenCalledOnce();
  });
});

describe('resumeAssessmentRecurrenceOperation', () => {
  const project = { id: 'project-1', owner: 'allowed' };

  const makeDb = (runStatus: string | null, overrides: Partial<AssessmentDbResult> = {}) => {
    let stored: AssessmentDbResult = {
      ...assessment('assessment-1', project.id),
      status: 'open',
      recurrence: { type: 'weekly', intervalWeeks: 1 },
      response_window_days: 5,
      pending_occurrence_job_run_id: 'run-old',
      next_occurrence_at: new Date('2026-06-08T12:00:00.000Z'),
      ...overrides
    };
    const jobs = {
      enqueueOneOffRun: vi.fn(async (input: Record<string, unknown>) => ({
        ...input,
        id: 'run-new'
      })),
      cancelQueuedRun: vi.fn(async () => null),
      getRun: vi.fn(async (id: string) =>
        id === 'run-new' ? { status: 'queued' } : runStatus ? { status: runStatus } : null
      )
    };
    const db = {
      project: {
        assessments: {
          getAssessmentById: vi.fn(async () => stored),
          updateAssessment: vi.fn(
            async (_ws: string, _pid: string, _id: string, patch: unknown) => {
              stored = { ...stored, ...(patch as Partial<AssessmentDbResult>) };
              return stored;
            }
          )
        },
        projects: { getProject: vi.fn(async () => project) },
        assessmentResponses: { listAssessmentResponses: vi.fn(async () => []) }
      },
      catalog: { listSchemas: vi.fn(async () => []) },
      workspace: { listTeams: vi.fn(async () => []) },
      governance: { listCases: vi.fn(async () => []) },
      jobs,
      core: {
        transaction: vi.fn((fn: (tx: DatabaseAdapter) => Promise<unknown>) =>
          fn(db as unknown as DatabaseAdapter)
        )
      }
    };
    return { db: db as unknown as DatabaseAdapter, jobs };
  };

  it.each(['cancelled', 'failed'])(
    'schedules a successor for a %s run and reports recurrence as active',
    async runStatus => {
      const { db, jobs } = makeDb(runStatus);

      const result = await resumeAssessmentRecurrenceOperation(db, 'ws-1', 'assessment-1', event);

      expect(jobs.enqueueOneOffRun).toHaveBeenCalledTimes(1);
      expect(result.recurrence_status).toBe('active');
    }
  );

  it('rejects with 409 and enqueues nothing when recurrence is not stalled', async () => {
    const { db, jobs } = makeDb('queued');

    await expect(
      resumeAssessmentRecurrenceOperation(db, 'ws-1', 'assessment-1', event)
    ).rejects.toMatchObject({ status: 409 });
    expect(jobs.enqueueOneOffRun).not.toHaveBeenCalled();
  });

  it('creates a single successor when resume is repeated', async () => {
    const { db, jobs } = makeDb('failed');

    await resumeAssessmentRecurrenceOperation(db, 'ws-1', 'assessment-1', event);
    await expect(
      resumeAssessmentRecurrenceOperation(db, 'ws-1', 'assessment-1', event)
    ).rejects.toMatchObject({ status: 409 });

    expect(jobs.enqueueOneOffRun).toHaveBeenCalledTimes(1);
  });

  it('reports stalled recurrence on a normal read', async () => {
    const { db } = makeDb('cancelled');

    const result = await getAssessment(db, 'ws-1', 'assessment-1', event);

    expect(result.recurrence_status).toBe('stalled');
  });
});
