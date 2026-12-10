import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DatabaseAdapter } from '../../db/database';
import type { AuthenticatedEvent } from '../../middleware/auth';
import type { AssessmentDbResult } from './db/projectDatabase';
import type { EntityDbResult } from '../catalog/db/catalogDatabase';
import {
  exportAssessmentResponsesCsv,
  listAssessmentResponses,
  upsertAssessmentResponse
} from './assessmentResponseOperations';
import { logAudit } from '../audit/db/auditLogging';
import { filterVisibleEntities, requireProjectAccess } from '../auth/authorization';
import { listAllCatalogEntities } from '../catalog/entityLoader';
import { HTTPError } from 'h3';

vi.mock('../auth/authorization', () => ({
  buildApiEntityAuthCtx: vi.fn(async () => ({
    userId: 'user-1',
    globalPermissions: new Set(['admin_platform']),
    workspaceRole: null,
    workspaceRoles: new Map(),
    teamRolesByTeam: new Map(),
    schemas: new Map(),
    entities: new Map(),
    grants: []
  })),
  buildApiAuthCtx: vi.fn(async () => ({
    userId: 'user-1',
    globalPermissions: new Set(['admin_platform']),
    workspaceRole: null,
    workspaceRoles: new Map(),
    teamRolesByTeam: new Map(),
    schemas: new Map(),
    entities: new Map(),
    grants: []
  })),
  requireProjectAction: vi.fn(),
  requireProjectAccess: vi.fn(),
  filterVisibleEntities: vi.fn((_ctx: unknown, entities: unknown[]) => entities)
}));

vi.mock('../catalog/db/entityPermissionScope', () => ({
  buildEntityViewPermissionScope: vi.fn(() => undefined)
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

const now = new Date('2026-06-01T12:00:00.000Z');

const makeAssessment = (
  status: AssessmentDbResult['status'],
  overrides: Partial<AssessmentDbResult> = {}
): AssessmentDbResult => ({
  id: 'asmnt-1',
  workspace: 'ws-1',
  project_id: 'proj-1',
  name: 'Security Readiness',
  description: '',
  status,
  mode: 'fields',
  scope: ['schema-service'],
  scope_conditions: [],
  fields: [{ id: 'f1', label: 'Rating', type: 'rating', requirementLevel: 'required' }],
  groups: [],
  assigned_team_ids: [],
  due_at: null,
  recurrence: { type: 'none' },
  response_window_days: null,
  current_occurrence: 1,
  pending_occurrence_job_run_id: null,
  next_occurrence_at: null,
  created_at: now,
  updated_at: now,
  ...overrides
});

const event = { context: { user: { id: 'user-1' } } } as unknown as AuthenticatedEvent;

const makeEntity = (overrides: Partial<EntityDbResult> = {}): EntityDbResult =>
  ({
    id: 'entity-1',
    workspace: 'ws-1',
    schema_id: 'schema-service',
    owner: 'owner-1',
    lifecycle: null,
    tags: [],
    data: {},
    completeness: 0,
    ...overrides
  }) as unknown as EntityDbResult;

const makeDb = (
  assessment: AssessmentDbResult,
  entity: EntityDbResult | null = makeEntity()
): DatabaseAdapter => {
  const db = {
    core: {
      transaction: vi.fn(async (cb: (tx: DatabaseAdapter) => Promise<unknown>) => cb(db))
    },
    project: {
      projects: {
        getProject: vi.fn(async () => ({ id: 'proj-1', owner: null }))
      },
      assessments: {
        getAssessmentById: vi.fn(async () => assessment)
      },
      assessmentCycles: {
        getAssessmentCycle: vi.fn(async () => null)
      },
      assessmentResponses: {
        getAssessmentResponse: vi.fn(async () => null),
        upsertAssessmentResponse: vi.fn(async () => ({
          id: 'resp-1',
          workspace: 'ws-1',
          assessment_id: 'asmnt-1',
          entity_id: 'entity-1',
          values: { f1: 5 },
          created_at: now,
          updated_at: now,
          updated_by: 'user-1',
          updated_by_name: 'User One'
        }))
      }
    },
    catalog: {
      getEntityById: vi.fn(async () => entity),
      listSchemas: vi.fn(async () => []),
      touchEntityAttestation: vi.fn(async () => {})
    }
  } as unknown as DatabaseAdapter;
  return db;
};

describe('upsertAssessmentResponse', () => {
  it.each(['draft', 'closed', 'archived'] as const)(
    'rejects with a 409 when the assessment is %s',
    async status => {
      const db = makeDb(makeAssessment(status));

      await expect(
        upsertAssessmentResponse(
          db,
          'ws-1',
          'asmnt-1',
          'entity-1',
          { expected_occurrence: 1, values: { f1: 5 } },
          event
        )
      ).rejects.toMatchObject({ status: 409 });

      expect(db.project.assessmentResponses.upsertAssessmentResponse).not.toHaveBeenCalled();
    }
  );

  describe('scope enforcement', () => {
    const conditioned: Partial<AssessmentDbResult> = {
      scope_conditions: [{ fieldId: '_owner', op: 'equals', value: 'owner-2' }]
    };

    it('rejects an accessible entity of the right schema that fails a scope condition', async () => {
      const db = makeDb(makeAssessment('open', conditioned));

      await expect(
        upsertAssessmentResponse(
          db,
          'ws-1',
          'asmnt-1',
          'entity-1',
          { expected_occurrence: 1, values: { f1: 5 } },
          event
        )
      ).rejects.toMatchObject({ status: 400 });

      expect(db.project.assessmentResponses.upsertAssessmentResponse).not.toHaveBeenCalled();
      expect(logAudit).not.toHaveBeenCalled();
    });

    it('does not record an attestation when a confirm fails a scope condition', async () => {
      const db = makeDb(
        makeAssessment('open', {
          ...conditioned,
          mode: 'confirm',
          fields: []
        })
      );

      await expect(
        upsertAssessmentResponse(
          db,
          'ws-1',
          'asmnt-1',
          'entity-1',
          { expected_occurrence: 1, values: {} },
          event
        )
      ).rejects.toMatchObject({ status: 400 });

      expect(db.catalog.touchEntityAttestation).not.toHaveBeenCalled();
    });

    it('accepts an entity that satisfies the scope condition', async () => {
      const db = makeDb(
        makeAssessment('open', {
          scope_conditions: [{ fieldId: '_owner', op: 'equals', value: 'owner-1' }]
        })
      );

      await upsertAssessmentResponse(
        db,
        'ws-1',
        'asmnt-1',
        'entity-1',
        { expected_occurrence: 1, values: { f1: 5 } },
        event
      );

      expect(db.project.assessmentResponses.upsertAssessmentResponse).toHaveBeenCalledTimes(1);
    });

    it('rejects an entity of a schema outside the assessment scope', async () => {
      const db = makeDb(makeAssessment('open'), makeEntity({ schema_id: 'schema-other' }));

      await expect(
        upsertAssessmentResponse(
          db,
          'ws-1',
          'asmnt-1',
          'entity-1',
          { expected_occurrence: 1, values: { f1: 5 } },
          event
        )
      ).rejects.toMatchObject({ status: 400 });
    });

    it('rejects an unknown entity with a 404', async () => {
      const db = makeDb(makeAssessment('open'), null);

      await expect(
        upsertAssessmentResponse(
          db,
          'ws-1',
          'asmnt-1',
          'entity-1',
          { expected_occurrence: 1, values: { f1: 5 } },
          event
        )
      ).rejects.toMatchObject({ status: 404 });
    });
  });

  it('rejects a stale expected occurrence without writing', async () => {
    const db = makeDb(makeAssessment('open', { current_occurrence: 2 }));

    await expect(
      upsertAssessmentResponse(
        db,
        'ws-1',
        'asmnt-1',
        'entity-1',
        { expected_occurrence: 1, values: { f1: 5 } },
        event
      )
    ).rejects.toMatchObject({
      status: 409,
      data: { reason: 'assessment_occurrence_conflict', expected: true, current_occurrence: 2 }
    });

    expect(db.project.assessmentResponses.upsertAssessmentResponse).not.toHaveBeenCalled();
  });

  it('rejects when rollover commits between the initial check and the write', async () => {
    const db = makeDb(makeAssessment('open'));
    // First read (pre-check) sees cycle 1, the in-transaction re-read sees cycle 2
    vi.mocked(db.project.assessments.getAssessmentById)
      .mockResolvedValueOnce(makeAssessment('open'))
      .mockResolvedValueOnce(makeAssessment('open', { current_occurrence: 2 }));

    await expect(
      upsertAssessmentResponse(
        db,
        'ws-1',
        'asmnt-1',
        'entity-1',
        { expected_occurrence: 1, values: { f1: 5 } },
        event
      )
    ).rejects.toMatchObject({ status: 409 });

    expect(db.project.assessmentResponses.upsertAssessmentResponse).not.toHaveBeenCalled();
  });

  it('locks the assessment row in the write transaction', async () => {
    const db = makeDb(makeAssessment('open'));

    await upsertAssessmentResponse(
      db,
      'ws-1',
      'asmnt-1',
      'entity-1',
      { expected_occurrence: 1, values: { f1: 5 } },
      event
    );

    expect(db.project.assessments.getAssessmentById).toHaveBeenLastCalledWith('ws-1', 'asmnt-1', {
      forUpdate: true
    });
  });

  it('writes to the occurrence the caller was editing', async () => {
    const db = makeDb(makeAssessment('open', { current_occurrence: 3 }));

    await upsertAssessmentResponse(
      db,
      'ws-1',
      'asmnt-1',
      'entity-1',
      { expected_occurrence: 3, values: { f1: 5 } },
      event
    );

    expect(db.project.assessmentResponses.upsertAssessmentResponse).toHaveBeenCalledWith(
      expect.objectContaining({ occurrence: 3 })
    );
  });

  it('succeeds when the assessment is open', async () => {
    const db = makeDb(makeAssessment('open'));

    const result = await upsertAssessmentResponse(
      db,
      'ws-1',
      'asmnt-1',
      'entity-1',
      { expected_occurrence: 1, values: { f1: 5 } },
      event
    );

    expect(result.entity_id).toBe('entity-1');
    expect(result.id).toBe('resp-1');
    expect(result.updated_by).toBe('user-1');
    expect(result.updated_by_name).toBe('User One');
    expect(db.project.assessmentResponses.upsertAssessmentResponse).toHaveBeenCalledTimes(1);
    expect(logAudit).toHaveBeenCalledWith(
      db,
      expect.objectContaining({
        entityName: 'Security Readiness / entity-1',
        metadata: { subject_entity_id: 'entity-1' }
      })
    );
    expect(db.catalog.touchEntityAttestation).not.toHaveBeenCalled();
  });

  it('materializes derived fields before storing a response', async () => {
    const db = makeDb(
      makeAssessment('open', {
        fields: [
          { id: 'f1', label: 'Rating', type: 'rating', requirementLevel: 'required' },
          {
            id: 'f2',
            label: 'Double rating',
            type: 'derived',
            requirementLevel: 'optional',
            expression: 'assessment.f1 + assessment.f1',
            resultType: 'number'
          }
        ]
      })
    );

    await upsertAssessmentResponse(
      db,
      'ws-1',
      'asmnt-1',
      'entity-1',
      { expected_occurrence: 1, values: { f1: 5 } },
      event
    );

    expect(db.project.assessmentResponses.upsertAssessmentResponse).toHaveBeenCalledWith(
      expect.objectContaining({ values: { f1: 5, f2: 10 } })
    );
  });

  it('rejects direct writes to derived fields', async () => {
    const db = makeDb(
      makeAssessment('open', {
        fields: [
          { id: 'f1', label: 'Rating', type: 'rating', requirementLevel: 'required' },
          {
            id: 'f2',
            label: 'Double rating',
            type: 'derived',
            requirementLevel: 'optional',
            expression: 'assessment.f1 + assessment.f1',
            resultType: 'number'
          }
        ]
      })
    );

    await expect(
      upsertAssessmentResponse(
        db,
        'ws-1',
        'asmnt-1',
        'entity-1',
        { expected_occurrence: 1, values: { f2: 10 } },
        event
      )
    ).rejects.toMatchObject({ status: 400 });
    expect(db.project.assessmentResponses.upsertAssessmentResponse).not.toHaveBeenCalled();
  });

  it('rejects field values for a confirm-only assessment', async () => {
    const db = makeDb(makeAssessment('open', { mode: 'confirm', fields: [] }));

    await expect(
      upsertAssessmentResponse(
        db,
        'ws-1',
        'asmnt-1',
        'entity-1',
        { expected_occurrence: 1, values: { f1: 5 } },
        event
      )
    ).rejects.toMatchObject({ status: 400 });

    expect(db.project.assessmentResponses.upsertAssessmentResponse).not.toHaveBeenCalled();
  });

  it('records a confirm action for a confirm-only assessment', async () => {
    const db = makeDb(makeAssessment('open', { mode: 'confirm', fields: [] }));

    const result = await upsertAssessmentResponse(
      db,
      'ws-1',
      'asmnt-1',
      'entity-1',
      { expected_occurrence: 1, values: {} },
      event
    );

    expect(result.entity_id).toBe('entity-1');
    expect(db.project.assessmentResponses.upsertAssessmentResponse).toHaveBeenCalledTimes(1);
    expect(db.catalog.touchEntityAttestation).toHaveBeenCalledWith(
      'ws-1',
      'entity-1',
      expect.any(Date)
    );
  });

  it('does not return responses when membership depends on an unavailable scope field', async () => {
    const assessment = makeAssessment('open', {
      scope: ['schema-missing'],
      scope_conditions: [{ fieldId: 'removed-field', op: 'equals' as const, value: 'classified' }]
    });
    const db = {
      project: {
        projects: {
          getProject: vi.fn(async () => ({ id: 'proj-1', owner: null }))
        },
        assessments: {
          getAssessmentById: vi.fn(async () => assessment)
        },
        assessmentResponses: {
          listAssessmentResponses: vi.fn(async () => [
            {
              id: 'resp-1',
              workspace: 'ws-1',
              assessment_id: 'asmnt-1',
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
      catalog: { listSchemas: vi.fn(async () => []) }
    } as unknown as DatabaseAdapter;

    await expect(listAssessmentResponses(db, 'ws-1', 'asmnt-1', event)).resolves.toEqual([]);
    expect(db.project.assessmentResponses.listAssessmentResponses).not.toHaveBeenCalled();
  });
});

describe('reading earlier assessment cycles', () => {
  const makeReadDb = (
    assessment: AssessmentDbResult,
    cycle: Record<string, unknown> | null = null
  ) =>
    ({
      project: {
        projects: {
          getProject: vi.fn(async () => ({ id: 'proj-1', owner: 'team-1' }))
        },
        assessments: {
          getAssessmentById: vi.fn(async () => assessment)
        },
        assessmentCycles: {
          getAssessmentCycle: vi.fn(async () => cycle)
        },
        assessmentResponses: {
          listAssessmentResponses: vi.fn(async (_ws: string, _id: string, occurrence: number) => [
            {
              id: `resp-${occurrence}`,
              workspace: 'ws-1',
              assessment_id: 'asmnt-1',
              entity_id: 'entity-1',
              occurrence,
              values: { f1: 3 },
              created_at: now,
              updated_at: now,
              updated_by: null,
              updated_by_name: null
            }
          ])
        }
      },
      catalog: {
        listSchemas: vi.fn(async () => []),
        listEnums: vi.fn(async () => [])
      }
    }) as unknown as DatabaseAdapter;

  const recurring = makeAssessment('open', { current_occurrence: 3 });

  beforeEach(() => {
    vi.mocked(listAllCatalogEntities).mockResolvedValue([makeEntity({ id: 'entity-1' })]);
    vi.mocked(filterVisibleEntities).mockImplementation(
      ((_ctx: unknown, list: unknown[]) => list) as never
    );
  });

  it('derives status of an earlier cycle from its recorded fields, not the live ones', async () => {
    const live = makeAssessment('open', {
      current_occurrence: 3,
      fields: [{ id: 'f9', label: 'New', type: 'text', requirementLevel: 'required' }]
    });
    const recorded = {
      workspace: 'ws-1',
      assessment_id: 'asmnt-1',
      occurrence: 1,
      mode: 'fields',
      scope: live.scope,
      scope_conditions: [],
      fields: [{ id: 'f1', label: 'Old', type: 'number', requirementLevel: 'required' }],
      groups: [],
      entity_ids: ['entity-1'],
      closed_at: now
    };

    const result = await listAssessmentResponses(
      makeReadDb(live, recorded),
      'ws-1',
      'asmnt-1',
      event,
      1
    );

    expect(result).toMatchObject([{ occurrence: 1, status: 'complete' }]);
  });

  it('defaults to the current cycle', async () => {
    const db = makeReadDb(recurring);
    const result = await listAssessmentResponses(db, 'ws-1', 'asmnt-1', event);
    expect(db.project.assessmentResponses.listAssessmentResponses).toHaveBeenCalledWith(
      'ws-1',
      'asmnt-1',
      3
    );
    expect(result).toMatchObject([{ id: 'resp-3', occurrence: 3 }]);
  });

  it('returns responses from a requested earlier cycle', async () => {
    const db = makeReadDb(recurring);
    const result = await listAssessmentResponses(db, 'ws-1', 'asmnt-1', event, 1);
    expect(db.project.assessmentResponses.listAssessmentResponses).toHaveBeenCalledWith(
      'ws-1',
      'asmnt-1',
      1
    );
    expect(result).toMatchObject([{ id: 'resp-1', occurrence: 1 }]);
    expect(requireProjectAccess).toHaveBeenCalledWith(expect.anything(), 'team-1');
  });

  it('rejects a cycle that has not started yet', async () => {
    const db = makeReadDb(recurring);
    await expect(listAssessmentResponses(db, 'ws-1', 'asmnt-1', event, 4)).rejects.toMatchObject({
      status: 404
    });
    expect(db.project.assessmentResponses.listAssessmentResponses).not.toHaveBeenCalled();
  });

  it('applies project access checks to earlier cycles', async () => {
    const db = makeReadDb(recurring);
    vi.mocked(requireProjectAccess).mockImplementationOnce(() => {
      throw new HTTPError({ status: 403, message: 'Forbidden' });
    });
    await expect(listAssessmentResponses(db, 'ws-1', 'asmnt-1', event, 1)).rejects.toMatchObject({
      status: 403
    });
    expect(db.project.assessmentResponses.listAssessmentResponses).not.toHaveBeenCalled();
  });

  it('hides earlier cycles when scope membership depends on an unavailable field', async () => {
    const db = makeReadDb({
      ...recurring,
      scope: ['schema-missing'],
      scope_conditions: [{ fieldId: 'removed-field', op: 'equals' as const, value: 'classified' }]
    });
    await expect(listAssessmentResponses(db, 'ws-1', 'asmnt-1', event, 1)).resolves.toEqual([]);
    expect(db.project.assessmentResponses.listAssessmentResponses).not.toHaveBeenCalled();
  });

  describe('entity visibility', () => {
    const responseFor = (entityId: string, occurrence: number) => ({
      id: `resp-${entityId}-${occurrence}`,
      workspace: 'ws-1',
      assessment_id: 'asmnt-1',
      entity_id: entityId,
      occurrence,
      values: { f1: 3 },
      created_at: now,
      updated_at: now,
      updated_by: null,
      updated_by_name: null
    });

    const setup = () => {
      const db = makeReadDb(recurring);
      vi.mocked(db.project.assessmentResponses.listAssessmentResponses).mockImplementation(
        async (_ws: string, _id: string, occurrence: number) => [
          responseFor('entity-1', occurrence),
          responseFor('entity-2', occurrence)
        ]
      );
      const entities = [
        makeEntity({ id: 'entity-1', name: 'Visible One' } as Partial<EntityDbResult>),
        makeEntity({ id: 'entity-2', name: 'Restricted Two' } as Partial<EntityDbResult>)
      ];
      vi.mocked(listAllCatalogEntities).mockResolvedValue(entities);
      vi.mocked(filterVisibleEntities).mockImplementation(((
        _ctx: unknown,
        list: EntityDbResult[]
      ) => list.filter(e => e.id === 'entity-1')) as never);
      return db;
    };

    it.each([undefined, 1, 3])(
      'omits responses for restricted entities (cycle %s)',
      async cycle => {
        const db = setup();
        const result = await listAssessmentResponses(db, 'ws-1', 'asmnt-1', event, cycle);
        expect(result.map(r => r.entity_id)).toEqual(['entity-1']);
      }
    );

    it.each([undefined, 1, 3])('omits restricted entities from the CSV (cycle %s)', async cycle => {
      const db = setup();
      const result = await exportAssessmentResponsesCsv(db, 'ws-1', 'asmnt-1', event, cycle);
      const csv = await result.body.text();
      expect(csv).toContain('Visible One');
      expect(csv).not.toContain('Restricted Two');
    });
  });

  it('exports a requested earlier cycle with the cycle in the filename', async () => {
    const db = makeReadDb(recurring);
    const result = await exportAssessmentResponsesCsv(db, 'ws-1', 'asmnt-1', event, 2);
    expect(db.project.assessmentResponses.listAssessmentResponses).toHaveBeenCalledWith(
      'ws-1',
      'asmnt-1',
      2
    );
    expect(result.headers['content-disposition']).toContain('-results-cycle-2-');
  });

  it('rejects exporting a cycle that has not started yet', async () => {
    const db = makeReadDb(recurring);
    await expect(
      exportAssessmentResponsesCsv(db, 'ws-1', 'asmnt-1', event, 4)
    ).rejects.toMatchObject({ status: 404 });
  });
});
