import { describe, expect, it, vi } from 'vitest';
import { buildAuthorizationContext } from '@arch-register/permissions';
import type { DatabaseAdapter } from '../../db/database';
import type { AuthenticatedEvent } from '../../middleware/auth';
import type { RelationDbResult, RelationSchemaDbResult } from './db/relationDatabase';
import type { ChangeCaseDbResult, ChangeCaseMemberDbResult } from './db/changeCaseDatabase';
import {
  addRelationToChangeCase,
  removeEntityFromChangeCase,
  updateChangeCaseMemberProposedState
} from './changeCaseOperations';
import { checkChangeCaseApplyConflicts } from './changeCaseConflictOperations';
import {
  getChangeCase,
  listChangeCasesByEntity,
  listChangeCasesByProject,
  listChangeCasesByRelation
} from './changeCaseReadOperations';
import { applyChangeCase } from './changeCaseApplyOperations';

const authorizationMocks = vi.hoisted(() => ({
  buildApiEntityAuthCtx: vi.fn()
}));

vi.mock('../auth/authorization', async () => ({
  ...(await vi.importActual<typeof import('../auth/authorization')>('../auth/authorization')),
  buildApiEntityAuthCtx: authorizationMocks.buildApiEntityAuthCtx
}));

vi.mock('../workspace/resolveWorkspace', () => ({
  resolveWorkspace: vi.fn(async () => 'ws-1')
}));

vi.mock('../audit/db/auditLogging', async () => ({
  ...(await vi.importActual<typeof import('../audit/db/auditLogging')>('../audit/db/auditLogging')),
  logAudit: vi.fn(async () => {})
}));

const now = new Date('2026-06-29T12:00:00.000Z');

const makeAuthCtx = (overrides: Partial<Parameters<typeof buildAuthorizationContext>[0]> = {}) =>
  buildAuthorizationContext({
    userId: 'user-1',
    globalRoles: [],
    workspaceRole: 'admin',
    teamAssignments: [],
    schemas: [],
    entities: [],
    grants: [],
    ...overrides
  });
const authCtx = makeAuthCtx();

const event = { context: { user: { id: 'user-1', display_name: 'User' } } } as AuthenticatedEvent;
const eventForAuthCtx = (context = authCtx) => {
  authorizationMocks.buildApiEntityAuthCtx.mockResolvedValueOnce(context);
  return event;
};

const project = {
  id: 'project-1',
  workspace: 'ws-1',
  name: 'Project',
  owner: null as string | null,
  status: 'active',
  color: null,
  target_date: null,
  pinned: false,
  owner_name: null,
  created_at: now,
  updated_at: now
};

const relationSchema: RelationSchemaDbResult = {
  id: 'relation-schema-1',
  workspace: 'ws-1',
  name: 'Depends On',
  description: '',
  in_schema_ids: [],
  out_schema_ids: [],
  fields: [{ id: 'note', name: 'Note', type: 'text', requirementLevel: 'optional' } as never],
  groups: [],
  color: null,
  icon: null,
  created_at: now,
  updated_at: now
};

const makeRelation = (overrides: Partial<RelationDbResult> = {}): RelationDbResult => ({
  id: 'relation-1',
  workspace: 'ws-1',
  schema_id: relationSchema.id,
  schema_name: relationSchema.name,
  in_entity_id: 'entity-in',
  in_entity_name: 'In',
  out_entity_id: 'entity-out',
  out_entity_name: 'Out',
  data: { note: 'before' },
  owner: null,
  owner_name: null,
  lifecycle: null,
  lifecycle_label: null,
  version: 1,
  approval_policy_override: null,
  created_at: now,
  updated_at: now,
  ...overrides
});

const changeCase: ChangeCaseDbResult = {
  id: 'case-1',
  workspace: 'ws-1',
  project_id: project.id,
  status: 'planned',
  purpose: 'planned_change',
  name: 'Case',
  description: null,
  effective_date: null,
  milestone_id: null,
  initiator_user_id: null,
  created_at: now,
  updated_at: now,
  closed_at: null
};

const revision = {
  id: 'revision-1',
  case_id: changeCase.id,
  workspace: 'ws-1',
  revision_number: 1,
  message: null,
  created_by: null,
  status: 'draft' as const,
  is_active: true,
  created_at: now,
  resolved_at: null
};

const makeMember = (
  overrides: Partial<ChangeCaseMemberDbResult> = {}
): ChangeCaseMemberDbResult => ({
  id: 'member-1',
  revision_id: revision.id,
  workspace: 'ws-1',
  entity_id: 'relation-1',
  base_version: 1,
  base_state: { id: 'relation-1', schema_id: relationSchema.id, data: { note: 'before' } },
  proposed_state: { id: 'relation-1', schema_id: relationSchema.id, data: { note: 'after' } },
  diff: {},
  applied_version_id: null,
  ...overrides
});

const makeDb = (options: {
  relation?: RelationDbResult;
  members?: ChangeCaseMemberDbResult[];
  cases?: ChangeCaseDbResult[];
  projects?: (typeof project)[];
  memberSchema?: RelationSchemaDbResult;
}) => {
  const relation = options.relation ?? makeRelation();
  const members = options.members ?? [];
  const cases = options.cases ?? [changeCase];
  const projects = options.projects ?? [project];
  const addMember = vi.fn(async () => {});
  const updateRelation = vi.fn(
    async (
      _ws: string,
      _id: string,
      input: { data: Record<string, unknown>; version: number }
    ) => ({
      ...relation,
      data: input.data,
      version: input.version
    })
  );
  const createEntityVersion = vi.fn(async () => ({}));
  const markMemberApplied = vi.fn(async () => {});
  const markRevisionApplied = vi.fn(async () => {});
  const markCaseApplied = vi.fn(async () => {});
  const removeMember = vi.fn(async () => ({}));
  const updateMemberProposedState = vi.fn(async () => ({}));
  const listCasesByEntity = vi.fn(async () => cases);

  const db = {
    project: {
      projects: {
        getProject: vi.fn(
          async (_ws: string, id: string) => projects.find(p => p.id === id) ?? null
        )
      }
    },
    changeCase: {
      getCase: vi.fn(async (_ws: string, id: string) => cases.find(row => row.id === id) ?? null),
      listCasesByProject: vi.fn(async (_ws: string, id: string) =>
        cases.filter(row => row.project_id === id)
      ),
      getActiveRevision: vi.fn(async () => revision),
      getLatestRevision: vi.fn(async () => revision),
      listMembers: vi.fn(async () => members),
      addMember,
      removeMember,
      updateMemberProposedState,
      listCasesByEntity,
      markMemberApplied,
      markRevisionApplied,
      markCaseApplied
    },
    catalog: {
      // No entity has id 'relation-1' — getCaseMemberSubject falls through to db.relation.getRelation.
      getEntity: vi.fn(async () => null),
      getSchema: vi.fn(async () => null),
      listSchemaVersions: vi.fn(async () => []),
      listSchemas: vi.fn(async () => []),
      createEntityVersion
    },
    relation: {
      getRelation: vi.fn(async () => relation),
      getRelationSchema: vi.fn(async () => options.memberSchema ?? relationSchema),
      listRelationSchemaVersions: vi.fn(async () => []),
      updateRelation
    },
    core: {
      transaction: vi.fn(async (fn: (tx: DatabaseAdapter) => unknown) => fn(db as never))
    }
  } as unknown as DatabaseAdapter;

  return {
    db,
    relation,
    addMember,
    updateRelation,
    createEntityVersion,
    markMemberApplied,
    removeMember,
    updateMemberProposedState,
    listCasesByEntity
  };
};

describe('addRelationToChangeCase', () => {
  it('adds a relation instance as a change case member with a relation-shaped base_state', async () => {
    const { db, relation, addMember } = makeDb({});

    await addRelationToChangeCase(db, 'ws-1', project.id, changeCase.id, eventForAuthCtx(), {
      relationId: relation.id,
      proposedState: { data: { note: 'after' } }
    });

    expect(addMember).toHaveBeenCalledWith(
      'ws-1',
      revision.id,
      expect.objectContaining({
        entity_id: relation.id,
        base_version: relation.version,
        base_state: expect.objectContaining({
          in_entity_id: relation.in_entity_id,
          out_entity_id: relation.out_entity_id,
          data: relation.data
        }),
        proposed_state: { data: { note: 'after' } }
      })
    );
  });

  it('rejects adding a relation that is already a member', async () => {
    const existingRelation = makeRelation();
    const { db } = makeDb({
      relation: existingRelation,
      members: [makeMember({ entity_id: existingRelation.id })]
    });

    await expect(
      addRelationToChangeCase(db, 'ws-1', project.id, changeCase.id, eventForAuthCtx(), {
        relationId: existingRelation.id,
        proposedState: { data: {} }
      })
    ).rejects.toMatchObject({ status: 409 });
  });

  it('rejects a proposed state that changes a relation endpoint', async () => {
    const { db, relation, addMember } = makeDb({});

    await expect(
      addRelationToChangeCase(db, 'ws-1', project.id, changeCase.id, eventForAuthCtx(), {
        relationId: relation.id,
        proposedState: { data: { note: 'after' }, in_entity_id: 'entity-other' }
      })
    ).rejects.toMatchObject({ status: 400 });
    expect(addMember).not.toHaveBeenCalled();
  });
});

describe('applyChangeCase — relation members', () => {
  it('applies a relation member: updates the relation, writes a case_applied record_version, and marks the member applied', async () => {
    const member = makeMember();
    const { db, updateRelation, createEntityVersion, markMemberApplied } = makeDb({
      members: [member]
    });

    const result = await applyChangeCase(db, 'ws-1', project.id, changeCase.id, eventForAuthCtx(), {
      resolutions: [{ memberId: member.id, resolvedEntityData: { data: { note: 'after' } } }]
    });

    expect(result.status).toBe(changeCase.status);
    expect(updateRelation).toHaveBeenCalledWith(
      'ws-1',
      'relation-1',
      expect.objectContaining({ data: { note: 'after' }, version: 2 })
    );
    expect(createEntityVersion).toHaveBeenCalledWith(
      expect.objectContaining({
        record_id: 'relation-1',
        kind: 'case_applied',
        version_number: 2,
        applied_case_revision_id: revision.id,
        state: expect.objectContaining({ data: { note: 'after' } })
      })
    );
    expect(markMemberApplied).toHaveBeenCalledWith('ws-1', member.id, expect.any(String));
  });

  it('rejects applying when the relation changed since the case was planned (stale base_version)', async () => {
    const member = makeMember({ base_version: 1 });
    const { db } = makeDb({
      relation: makeRelation({ version: 2 }),
      members: [member]
    });

    await expect(
      applyChangeCase(db, 'ws-1', project.id, changeCase.id, eventForAuthCtx(), {
        resolutions: [{ memberId: member.id, resolvedEntityData: { data: { note: 'after' } } }]
      })
    ).rejects.toMatchObject({ status: 409 });
  });
});

const makeRelationMember = (overrides: Partial<ChangeCaseMemberDbResult> = {}) =>
  makeMember({
    base_state: {
      id: 'relation-1',
      schema_id: relationSchema.id,
      in_entity_id: 'entity-in',
      out_entity_id: 'entity-out',
      data: { note: 'before' }
    },
    ...overrides
  });

const configureEndpoints = (db: DatabaseAdapter, restricted = false) => {
  const endpointSchema = {
    id: 'endpoint-schema',
    fields: restricted
      ? ['in', 'out'].map(direction => ({
          id: `connection-${direction}`,
          type: 'typedRelation',
          relationSchemaId: relationSchema.id,
          direction,
          groupId: 'restricted'
        }))
      : [],
    groups: [{ id: 'restricted', accessControl: { teamIds: ['endpoint-team'] } }]
  };
  (db.catalog.getEntity as ReturnType<typeof vi.fn>).mockImplementation(async (_ws, id) =>
    id === 'entity-in' || id === 'entity-out' ? { id, schema_id: endpointSchema.id } : null
  );
  (db.catalog.listSchemas as ReturnType<typeof vi.fn>).mockResolvedValue([endpointSchema]);
};

const restrictedRelationSchema: RelationSchemaDbResult = {
  ...relationSchema,
  fields: [
    ...relationSchema.fields,
    {
      id: 'secret',
      name: 'Secret',
      type: 'text',
      requirementLevel: 'optional',
      groupId: 'restricted'
    }
  ],
  groups: [{ id: 'restricted', name: 'Restricted', accessControl: { teamIds: ['secret-team'] } }]
};

it('preserves hidden relation field values when applying a change case', async () => {
  const member = makeRelationMember();
  const { db, updateRelation } = makeDb({
    members: [member],
    relation: makeRelation({ data: { note: 'before', secret: 'hidden' } }),
    memberSchema: restrictedRelationSchema
  });
  configureEndpoints(db);
  await applyChangeCase(
    db,
    'ws-1',
    project.id,
    changeCase.id,
    eventForAuthCtx(makeAuthCtx({ workspaceRole: 'editor' })),
    { resolutions: [{ memberId: member.id, resolvedEntityData: { data: { note: 'after' } } }] }
  );
  expect(updateRelation).toHaveBeenCalledWith(
    'ws-1',
    'relation-1',
    expect.objectContaining({ data: { note: 'after', secret: 'hidden' } })
  );
});

describe.each(['add', 'update'] as const)('relation proposal validation (%s)', operation => {
  const setup = () => {
    const fixtures = makeDb({
      members: operation === 'update' ? [makeRelationMember()] : [],
      relation: makeRelation({ data: { note: 'before', secret: 'hidden' } }),
      memberSchema: restrictedRelationSchema
    });
    configureEndpoints(fixtures.db);
    const submit = (proposedState: Record<string, unknown>, context = authCtx) =>
      operation === 'add'
        ? addRelationToChangeCase(
            fixtures.db,
            'ws-1',
            project.id,
            changeCase.id,
            eventForAuthCtx(context),
            { relationId: fixtures.relation.id, proposedState }
          )
        : updateChangeCaseMemberProposedState(
            fixtures.db,
            'ws-1',
            project.id,
            changeCase.id,
            'member-1',
            eventForAuthCtx(context),
            { proposedState }
          );
    return { ...fixtures, submit };
  };

  it.each([
    { schema_id: 'other-schema' },
    { id: 'other-relation' },
    { workspace: 'other-workspace' },
    { in_entity_id: 'other-entity' },
    { out_entity_id: null },
    { owner: 'other-team' },
    { lifecycle: 'other-lifecycle' },
    { version: 99 },
    { approval_policy_override: 'disabled' },
    { created_at: '2030-01-01' },
    { updated_at: '2030-01-01' },
    { arbitrary: 'value' }
  ])('rejects unsupported metadata %o', async metadata => {
    const { submit, addMember, updateMemberProposedState } = setup();
    await expect(submit({ data: { note: 'after' }, ...metadata })).rejects.toMatchObject({
      status: 400
    });
    expect(addMember).not.toHaveBeenCalled();
    expect(updateMemberProposedState).not.toHaveBeenCalled();
  });

  it.each([undefined, null, [], 'invalid', 42])('rejects invalid data %o', async data => {
    const { submit, addMember, updateMemberProposedState } = setup();
    await expect(submit({ data })).rejects.toMatchObject({ status: 400 });
    expect(addMember).not.toHaveBeenCalled();
    expect(updateMemberProposedState).not.toHaveBeenCalled();
  });

  it('uses the real schema for restricted writes and rejects schema substitution', async () => {
    const { submit, db, addMember, updateMemberProposedState } = setup();
    const editor = makeAuthCtx({ workspaceRole: 'editor' });
    await expect(
      submit({ data: { note: 'after', secret: 'changed' } }, editor)
    ).rejects.toMatchObject({
      status: 403
    });
    await expect(
      submit({ schema_id: 'open-schema', data: { secret: 'changed' } }, editor)
    ).rejects.toMatchObject({ status: 400 });
    expect(db.relation.getRelationSchema).toHaveBeenCalledWith('ws-1', relationSchema.id);
    expect(db.relation.getRelationSchema).not.toHaveBeenCalledWith('ws-1', 'open-schema');
    expect(addMember).not.toHaveBeenCalled();
    expect(updateMemberProposedState).not.toHaveBeenCalled();
  });

  it('allows unchanged identity metadata and preserves hidden field values', async () => {
    const { submit, addMember, updateMemberProposedState, relation } = setup();
    await submit(
      { id: relation.id, schema_id: relation.schema_id, data: { note: 'after' } },
      makeAuthCtx({ workspaceRole: 'editor' })
    );
    const proposedState = { data: { note: 'after', secret: 'hidden' } };
    if (operation === 'add') {
      expect(addMember).toHaveBeenCalledWith(
        'ws-1',
        revision.id,
        expect.objectContaining({ proposed_state: proposedState })
      );
    } else {
      expect(updateMemberProposedState).toHaveBeenCalledWith('ws-1', 'member-1', proposedState, {});
    }
  });
});

describe('project-scoped change case reads', () => {
  it('returns a case scoped to its project', async () => {
    const member = makeMember({
      entity_id: 'entity-in',
      base_state: {},
      proposed_state: {}
    });
    const { db } = makeDb({ members: [member] });
    const result = await getChangeCase(db, 'ws-1', project.id, changeCase.id, eventForAuthCtx());

    expect(result).toMatchObject({
      id: changeCase.id,
      project_id: project.id,
      members: [{ kind: 'entity', entity_id: member.entity_id, relation_id: null }]
    });
  });

  it('treats a case outside the project as missing before loading its revision', async () => {
    const { db } = makeDb({ cases: [{ ...changeCase, project_id: 'other-project' }] });
    await expect(
      getChangeCase(db, 'ws-1', project.id, changeCase.id, eventForAuthCtx())
    ).rejects.toMatchObject({ status: 404 });
    expect(db.changeCase.getLatestRevision).not.toHaveBeenCalled();
  });

  it.each([
    ['entity', listChangeCasesByEntity, 'entity-in'],
    ['relation', listChangeCasesByRelation, 'relation-1']
  ] as const)(
    'loads only cases in visible projects for a %s',
    async (_kind, listCases, recordId) => {
      const { db } = makeDb({
        projects: [
          { ...project, owner: 'my-team' },
          { ...project, id: 'other-project', owner: 'other-team' }
        ],
        cases: [
          changeCase,
          { ...changeCase, id: 'other-case', project_id: 'other-project' },
          { ...changeCase, id: 'orphaned-case', project_id: null }
        ]
      });
      configureEndpoints(db);
      const caller = makeAuthCtx({
        workspaceRole: 'viewer',
        teamAssignments: [{ teamId: 'my-team', role: 'team_editor' }]
      });

      const result = await listCases(db, 'ws-1', recordId, eventForAuthCtx(caller));

      expect(result.map(row => row.id)).toEqual([changeCase.id]);
      expect(db.changeCase.getLatestRevision).toHaveBeenCalledExactlyOnceWith(
        'ws-1',
        changeCase.id
      );
    }
  );
});

describe('relation snapshots on project change cases', () => {
  it('redacts legacy proposals against the original relation schema', async () => {
    const member = makeRelationMember({
      proposed_state: {
        schema_id: 'open-schema',
        owner: 'other-team',
        data: { note: 'after', secret: 'hidden' },
        arbitrary: 'hidden'
      }
    });
    const { db } = makeDb({ members: [member], memberSchema: restrictedRelationSchema });
    vi.mocked(db.relation.getRelationSchema).mockImplementation(async (_ws, id) =>
      id === relationSchema.id
        ? restrictedRelationSchema
        : {
            ...restrictedRelationSchema,
            id,
            groups: [],
            fields: restrictedRelationSchema.fields.map(field => ({ ...field, groupId: undefined }))
          }
    );
    configureEndpoints(db);
    const result = await getChangeCase(
      db,
      'ws-1',
      project.id,
      changeCase.id,
      eventForAuthCtx(makeAuthCtx({ workspaceRole: 'editor' }))
    );
    expect(result.members[0]?.proposed_state).toEqual({
      schema_id: relationSchema.id,
      data: { note: 'after' }
    });
    expect(db.relation.getRelationSchema).not.toHaveBeenCalledWith('ws-1', 'open-schema');
  });

  it('uses the base data when a legacy proposal contains malformed data', async () => {
    const member = makeRelationMember({ proposed_state: { data: ['invalid'] } });
    const { db } = makeDb({ members: [member] });
    configureEndpoints(db);
    const result = await getChangeCase(db, 'ws-1', project.id, changeCase.id, eventForAuthCtx());
    expect(result.members[0]?.proposed_state).toEqual({ data: { note: 'before' } });
  });

  it.each([
    { name: 'live owner team can view', live: true, ownerAccess: true, visible: true },
    { name: 'other callers see redacted data', live: true, ownerAccess: false, visible: false },
    { name: 'historical owner grants no access', live: false, ownerAccess: true, visible: false }
  ])('$name', async ({ live, ownerAccess, visible }) => {
    const member = makeRelationMember();
    const snapshot = (state: Record<string, unknown>, note: string) => ({
      ...state,
      data: { note, label: `${note} label` }
    });
    const { db } = makeDb({
      relation: makeRelation({ owner: 'relation-team' }),
      memberSchema: {
        ...relationSchema,
        fields: [
          ...relationSchema.fields,
          {
            id: 'label',
            name: 'Label',
            type: 'derived',
            requirementLevel: 'optional',
            resultType: 'text',
            expression: "relation.note + ' label'"
          }
        ]
      },
      members: [
        {
          ...member,
          base_state: snapshot({ ...member.base_state, owner: 'relation-team' }, 'before'),
          proposed_state: snapshot(member.proposed_state, 'after')
        }
      ]
    });
    configureEndpoints(db, true);
    if (!live) vi.mocked(db.relation.getRelation).mockResolvedValue(null);
    const caller = makeAuthCtx({
      workspaceRole: 'editor',
      teamAssignments: ownerAccess ? [{ teamId: 'relation-team', role: 'team_reviewer' }] : []
    });

    const result = await listChangeCasesByProject(db, 'ws-1', project.id, eventForAuthCtx(caller));

    expect(result[0]?.members[0]).toMatchObject({
      kind: 'relation',
      relation_id: 'relation-1',
      base_state: { in_entity_id: 'entity-in' }
    });
    expect(result[0]?.members[0]?.base_state['data']).toEqual(
      visible ? { note: 'before', label: 'before label' } : {}
    );
    expect(result[0]?.members[0]?.proposed_state['data']).toEqual(
      visible ? { note: 'after', label: 'after label' } : {}
    );
  });
});

describe('listChangeCasesByRelation', () => {
  it('reuses relation and endpoint lookups across cases in a single list', async () => {
    const { db, listCasesByEntity } = makeDb({
      members: [makeRelationMember()],
      cases: [changeCase, { ...changeCase, id: 'another-case' }]
    });
    configureEndpoints(db);

    const result = await listChangeCasesByRelation(db, 'ws-1', 'relation-1', eventForAuthCtx());

    expect(listCasesByEntity).toHaveBeenCalledWith('ws-1', 'relation-1');
    expect(result.map(row => row.members[0]?.relation_id)).toEqual(['relation-1', 'relation-1']);
    expect(db.relation.getRelation).toHaveBeenCalledTimes(1);
    expect(db.catalog.getEntity).toHaveBeenCalledTimes(2);
    expect(db.catalog.listSchemas).toHaveBeenCalledTimes(1);
    expect(db.project.projects.getProject).toHaveBeenCalledTimes(1);
  });

  it('returns 404 when the endpoint schemas cannot be resolved (fails closed)', async () => {
    const { db, listCasesByEntity } = makeDb({ members: [makeRelationMember()] });

    await expect(
      listChangeCasesByRelation(db, 'ws-1', 'relation-1', eventForAuthCtx())
    ).rejects.toMatchObject({ status: 404 });
    expect(listCasesByEntity).not.toHaveBeenCalled();
  });

  it('returns 404 when the relation does not exist', async () => {
    const { db } = makeDb({});
    (db.relation.getRelation as ReturnType<typeof vi.fn>).mockResolvedValueOnce(null);

    await expect(
      listChangeCasesByRelation(db, 'ws-1', 'missing', eventForAuthCtx())
    ).rejects.toMatchObject({ status: 404 });
  });
});

describe('relation members — conflicts, update and remove', () => {
  it('reports a stale relation member in checkChangeCaseApplyConflicts', async () => {
    const { db } = makeDb({
      relation: makeRelation({ version: 3 }),
      members: [makeRelationMember({ base_version: 1 })]
    });

    const conflicts = await checkChangeCaseApplyConflicts(
      db,
      'ws-1',
      project.id,
      changeCase.id,
      eventForAuthCtx()
    );

    expect(conflicts).toEqual([
      expect.objectContaining({
        memberId: 'member-1',
        entityId: 'relation-1',
        baseVersion: 1,
        currentVersion: 3,
        stale: true
      })
    ]);
  });

  it('updates the proposed state of a relation member', async () => {
    const { db, updateMemberProposedState } = makeDb({ members: [makeRelationMember()] });

    await updateChangeCaseMemberProposedState(
      db,
      'ws-1',
      project.id,
      changeCase.id,
      'member-1',
      eventForAuthCtx(),
      { proposedState: { data: { note: 'newer' } } }
    );

    expect(updateMemberProposedState).toHaveBeenCalledWith(
      'ws-1',
      'member-1',
      { data: { note: 'newer' } },
      {}
    );
  });

  it('rejects a member update that changes a relation endpoint', async () => {
    const { db, updateMemberProposedState } = makeDb({ members: [makeRelationMember()] });

    await expect(
      updateChangeCaseMemberProposedState(
        db,
        'ws-1',
        project.id,
        changeCase.id,
        'member-1',
        eventForAuthCtx(),
        { proposedState: { data: {}, out_entity_id: 'entity-other' } }
      )
    ).rejects.toMatchObject({ status: 400 });
    expect(updateMemberProposedState).not.toHaveBeenCalled();
  });

  it('removes a relation member when other members remain', async () => {
    const { db, removeMember } = makeDb({
      members: [makeRelationMember(), makeMember({ id: 'member-2', entity_id: 'entity-1' })]
    });

    await removeEntityFromChangeCase(
      db,
      'ws-1',
      project.id,
      changeCase.id,
      'member-1',
      eventForAuthCtx()
    );

    expect(removeMember).toHaveBeenCalledWith('ws-1', 'member-1');
  });

  it('refuses to remove the last remaining member', async () => {
    const { db, removeMember } = makeDb({ members: [makeRelationMember()] });

    await expect(
      removeEntityFromChangeCase(
        db,
        'ws-1',
        project.id,
        changeCase.id,
        'member-1',
        eventForAuthCtx()
      )
    ).rejects.toMatchObject({ status: 400 });
    expect(removeMember).not.toHaveBeenCalled();
  });
});
