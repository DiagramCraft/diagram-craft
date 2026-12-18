import { describe, expect, it, vi } from 'vitest';
import type { DatabaseAdapter } from '../../db/database';
import type { AuthorizationContext } from '@arch-register/permissions';
import type {
  EntityDbResult,
  EntityVersionDbResult,
  PlannedEntityChangeDbResult
} from './db/catalogDatabase';
import type { RelationDbResult, RelationSchemaDbResult } from './db/relationDatabase';
import { reconstructRelationsAsOf } from './relationSnapshotReconstruction';

vi.mock('@arch-register/permissions', async importOriginal => {
  const actual = await importOriginal<typeof import('@arch-register/permissions')>();
  return {
    ...actual,
    PermissionChecker: class {
      hasProjectPermission(context: { accessibleOwnerIds?: string[] }, ownerTeamId: string | null) {
        return ownerTeamId != null && (context.accessibleOwnerIds ?? []).includes(ownerTeamId);
      }
    }
  };
});

const makeAuthCtx = (accessibleOwnerIds: string[]): AuthorizationContext =>
  ({ accessibleOwnerIds }) as unknown as AuthorizationContext;

const date = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

const relationState = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: 'relation-1',
  schema_id: 'rel-schema-1',
  in_entity_id: 'entity-in',
  out_entity_id: 'entity-out',
  data: {},
  ...overrides
});

const baseVersion = (overrides: Partial<EntityVersionDbResult>): EntityVersionDbResult => ({
  id: 'version-1',
  workspace: 'ws-1',
  record_id: 'relation-1',
  schema_version_id: null,
  version_number: 1,
  kind: 'autosave',
  commit_message: null,
  created_at: date('2026-01-01'),
  created_by: 'user-1',
  created_by_name: 'User One',
  state: relationState(),
  applied_case_revision_id: null,
  ...overrides
});

const basePlannedChange = (
  overrides: Partial<PlannedEntityChangeDbResult>
): PlannedEntityChangeDbResult => ({
  id: 'change-1',
  workspace: 'ws-1',
  entity_id: 'relation-1',
  case_id: 'case-1',
  case_revision_id: 'revision-1',
  revision_number: 1,
  project_id: null,
  target_date: null,
  milestone_id: null,
  commit_message: null,
  created_at: date('2026-01-10'),
  created_by: 'user-1',
  created_by_name: 'User One',
  proposed_state: {},
  ...overrides
});

const makeLiveRelation = (overrides: Partial<RelationDbResult>): RelationDbResult => ({
  id: 'relation-legacy',
  workspace: 'ws-1',
  schema_id: 'rel-schema-1',
  schema_name: 'Depends On',
  in_entity_id: 'entity-in',
  in_entity_name: 'In Entity',
  out_entity_id: 'entity-out',
  out_entity_name: 'Out Entity',
  data: {},
  owner: null,
  owner_name: null,
  lifecycle: null,
  lifecycle_label: null,
  version: 1,
  approval_policy_override: null,
  created_at: date('2026-01-01'),
  updated_at: date('2026-01-01'),
  ...overrides
});

const relationSchema = {
  id: 'rel-schema-1',
  workspace: 'ws-1',
  name: 'Depends On',
  description: '',
  in_schema_ids: 'any',
  out_schema_ids: 'any',
  fields: [],
  color: null,
  icon: null,
  created_at: date('2026-01-01'),
  updated_at: date('2026-01-01')
} as unknown as RelationSchemaDbResult;

const endpointEntities = [
  { id: 'entity-in', name: 'In Entity' },
  { id: 'entity-out', name: 'Out Entity' }
] as unknown as EntityDbResult[];

type MakeDbOptions = {
  versions?: EntityVersionDbResult[];
  plannedChanges?: PlannedEntityChangeDbResult[];
  unversioned?: RelationDbResult[];
  entities?: EntityDbResult[];
  relationSchemas?: RelationSchemaDbResult[];
  projects?: Array<{ id: string; owner: string | null }>;
  milestones?: Array<{ id: string; target_date: string }>;
};

const makeDb = ({
  versions = [],
  plannedChanges = [],
  unversioned = [],
  entities = endpointEntities,
  relationSchemas = [relationSchema],
  projects = [],
  milestones = []
}: MakeDbOptions = {}) => {
  const isCandidate = (id: string, ids?: string[]) => ids == null || ids.includes(id);

  // Mirrors the SQL contract: the latest version per relation at or before asOf, by
  // (created_at, version_number, id), ordered by record_id.
  const listLatestRelationVersionsAsOf = vi.fn(
    async (_workspace: string, asOf: Date, relationIds?: string[]) => {
      const latest = new Map<string, EntityVersionDbResult>();
      const eligible = versions
        .filter(v => isCandidate(v.record_id, relationIds) && v.created_at <= asOf)
        .sort(
          (a, b) =>
            a.created_at.getTime() - b.created_at.getTime() ||
            a.version_number - b.version_number ||
            a.id.localeCompare(b.id)
        );
      for (const version of eligible) latest.set(version.record_id, version);
      return [...latest.values()].sort((a, b) => a.record_id.localeCompare(b.record_id));
    }
  );

  // A candidate revision is returned regardless of its date, as in the SQL implementation.
  const listPlannedRelationChangesAsOf = vi.fn(
    async (_workspace: string, asOf: Date, relationIds?: string[], candidateRevisionId?: string) =>
      plannedChanges.filter(c => {
        if (!isCandidate(c.entity_id, relationIds)) return false;
        if (candidateRevisionId != null) return c.case_revision_id === candidateRevisionId;
        const isRawDateInRange = c.target_date == null || new Date(c.target_date) <= asOf;
        return (c.milestone_id != null || isRawDateInRange) && c.created_at <= asOf;
      })
  );

  const listUnversionedRelationsAsOf = vi.fn(
    async (_workspace: string, asOf: Date, relationIds?: string[]) =>
      unversioned.filter(r => isCandidate(r.id, relationIds) && r.created_at <= asOf)
  );

  const listEntitiesByIds = vi.fn(async (_workspace: string, ids: string[]) =>
    entities.filter(e => ids.includes(e.id))
  );
  const getEntity = vi.fn(async () => null);

  return {
    catalog: {
      listLatestRelationVersionsAsOf,
      listPlannedRelationChangesAsOf,
      listEntitiesByIds,
      getEntity
    },
    relation: {
      listRelationSchemas: vi.fn(async () => relationSchemas),
      listUnversionedRelationsAsOf
    },
    project: {
      projects: {
        listProjects: vi.fn(async () => projects)
      },
      milestones: {
        listMilestones: vi.fn(async () => milestones)
      }
    }
  } as unknown as DatabaseAdapter & {
    catalog: {
      listLatestRelationVersionsAsOf: typeof listLatestRelationVersionsAsOf;
      listPlannedRelationChangesAsOf: typeof listPlannedRelationChangesAsOf;
      listEntitiesByIds: typeof listEntitiesByIds;
      getEntity: typeof getEntity;
    };
    relation: { listUnversionedRelationsAsOf: typeof listUnversionedRelationsAsOf };
  };
};

const singleVersion = (data: Record<string, unknown> = { label: 'Baseline' }) => [
  baseVersion({ state: relationState({ data }) })
];

describe('reconstructRelationsAsOf', () => {
  describe('baseline selection', () => {
    it('excludes a relation created after asOf', async () => {
      const db = makeDb({ versions: [baseVersion({ created_at: date('2026-03-01') })] });

      const result = await reconstructRelationsAsOf(db, 'ws-1', date('2026-02-01'), null);

      expect(result).toHaveLength(0);
    });

    it('uses the latest version at or before asOf', async () => {
      const db = makeDb({
        versions: [
          baseVersion({
            id: 'v3',
            version_number: 3,
            created_at: date('2026-04-01'),
            state: relationState({ data: { label: 'Third' } })
          }),
          baseVersion({
            id: 'v1',
            version_number: 1,
            created_at: date('2026-01-01'),
            state: relationState({ data: { label: 'First' } })
          }),
          baseVersion({
            id: 'v2',
            version_number: 2,
            created_at: date('2026-02-01'),
            state: relationState({ data: { label: 'Second' } })
          })
        ]
      });

      const result = await reconstructRelationsAsOf(db, 'ws-1', date('2026-03-01'), null);

      expect(result).toHaveLength(1);
      expect(result[0]?.data).toEqual({ label: 'Second' });
    });

    it('uses version number to select the latest baseline when timestamps tie', async () => {
      const db = makeDb({
        versions: [
          baseVersion({
            id: 'v-b',
            version_number: 2,
            state: relationState({ data: { label: 'Later' } })
          }),
          baseVersion({
            id: 'v-a',
            version_number: 1,
            state: relationState({ data: { label: 'Earlier' } })
          })
        ]
      });

      const result = await reconstructRelationsAsOf(db, 'ws-1', date('2026-02-01'), null);

      expect(result[0]?.data).toEqual({ label: 'Later' });
    });

    it('excludes a relation whose latest baseline is a deleted marker', async () => {
      const versions = [
        baseVersion({ id: 'v1', version_number: 1, created_at: date('2026-01-01') }),
        baseVersion({
          id: 'v2',
          version_number: 2,
          kind: 'deleted',
          created_at: date('2026-03-01')
        })
      ];

      const afterDeletion = await reconstructRelationsAsOf(
        makeDb({ versions }),
        'ws-1',
        date('2026-04-01'),
        null
      );
      const beforeDeletion = await reconstructRelationsAsOf(
        makeDb({ versions }),
        'ws-1',
        date('2026-02-01'),
        null
      );

      expect(afterDeletion).toHaveLength(0);
      expect(beforeDeletion.map(r => r.id)).toEqual(['relation-1']);
    });

    it('builds the result from the baseline state', async () => {
      const db = makeDb({
        versions: [
          baseVersion({
            created_at: date('2026-01-05'),
            state: relationState({
              data: { label: 'Baseline' },
              owner: 'owner-1',
              lifecycle: 'lc-1',
              version: 4,
              approval_policy_override: 'required',
              created_at: '2026-01-02T00:00:00.000Z',
              updated_at: '2026-01-03T00:00:00.000Z'
            })
          })
        ]
      });

      const [relation] = await reconstructRelationsAsOf(db, 'ws-1', date('2026-02-01'), null);

      expect(relation).toEqual({
        id: 'relation-1',
        workspace: 'ws-1',
        schema_id: 'rel-schema-1',
        schema_name: 'Depends On',
        in_entity_id: 'entity-in',
        in_entity_name: 'In Entity',
        out_entity_id: 'entity-out',
        out_entity_name: 'Out Entity',
        data: { label: 'Baseline' },
        owner: 'owner-1',
        owner_name: null,
        lifecycle: 'lc-1',
        lifecycle_label: null,
        version: 4,
        approval_policy_override: 'required',
        created_at: new Date('2026-01-02T00:00:00.000Z'),
        updated_at: new Date('2026-01-03T00:00:00.000Z')
      });
    });

    it('defaults missing state fields and falls back to the version timestamp', async () => {
      const db = makeDb({
        versions: [
          baseVersion({
            created_at: date('2026-01-05'),
            state: {
              id: 'relation-1',
              schema_id: 'rel-schema-1',
              in_entity_id: 'entity-in',
              out_entity_id: 'entity-out'
            }
          })
        ]
      });

      const [relation] = await reconstructRelationsAsOf(db, 'ws-1', date('2026-02-01'), null);

      expect(relation).toMatchObject({
        data: {},
        owner: null,
        lifecycle: null,
        version: 1,
        approval_policy_override: null,
        created_at: date('2026-01-05'),
        updated_at: date('2026-01-05')
      });
    });
  });

  describe('planned changes', () => {
    it('applies planned data changes in ascending target date order', async () => {
      const db = makeDb({
        versions: singleVersion(),
        plannedChanges: [
          basePlannedChange({
            id: 'change-late',
            case_revision_id: 'revision-late',
            target_date: '2026-05-01',
            created_at: date('2026-01-05'),
            proposed_state: { data: { label: 'Late' } }
          }),
          basePlannedChange({
            id: 'change-early',
            case_revision_id: 'revision-early',
            target_date: '2026-04-01',
            created_at: date('2026-01-20'),
            proposed_state: { data: { label: 'Early' } }
          })
        ]
      });

      const result = await reconstructRelationsAsOf(db, 'ws-1', date('2026-06-01'), null);

      expect(result[0]?.data).toEqual({ label: 'Late' });
    });

    it('does not apply a milestone change before the milestone target date', async () => {
      const options = {
        versions: singleVersion(),
        plannedChanges: [
          basePlannedChange({
            milestone_id: 'milestone-1',
            proposed_state: { data: { label: 'Milestone' } }
          })
        ],
        milestones: [{ id: 'milestone-1', target_date: '2026-06-01' }]
      };

      const before = await reconstructRelationsAsOf(
        makeDb(options),
        'ws-1',
        date('2026-05-01'),
        null
      );
      const after = await reconstructRelationsAsOf(
        makeDb(options),
        'ws-1',
        date('2026-07-01'),
        null
      );

      expect(before[0]?.data).toEqual({ label: 'Baseline' });
      expect(after[0]?.data).toEqual({ label: 'Milestone' });
    });

    it('only replaces data, keeping schema and endpoints from the baseline', async () => {
      const db = makeDb({
        versions: singleVersion(),
        plannedChanges: [
          basePlannedChange({
            proposed_state: {
              schema_id: 'rel-schema-other',
              in_entity_id: 'entity-other-in',
              out_entity_id: 'entity-other-out',
              owner: 'owner-other',
              data: { label: 'Planned' }
            }
          })
        ]
      });

      const [relation] = await reconstructRelationsAsOf(db, 'ws-1', date('2026-02-01'), null);

      expect(relation).toMatchObject({
        schema_id: 'rel-schema-1',
        in_entity_id: 'entity-in',
        out_entity_id: 'entity-out',
        owner: null,
        data: { label: 'Planned' }
      });
    });

    it('ignores planned changes whose data is not a field-value object', async () => {
      const db = makeDb({
        versions: singleVersion(),
        plannedChanges: [
          basePlannedChange({
            id: 'change-array',
            case_revision_id: 'revision-array',
            proposed_state: { data: ['not', 'an', 'object'] }
          }),
          basePlannedChange({
            id: 'change-null',
            case_revision_id: 'revision-null',
            proposed_state: { data: null }
          })
        ]
      });

      const result = await reconstructRelationsAsOf(db, 'ws-1', date('2026-02-01'), null);

      expect(result[0]?.data).toEqual({ label: 'Baseline' });
    });

    describe('project access control', () => {
      const options = () => ({
        versions: singleVersion(),
        plannedChanges: [
          basePlannedChange({
            project_id: 'project-private',
            target_date: '2026-06-01',
            proposed_state: { data: { label: 'Private Planned' } }
          })
        ],
        projects: [{ id: 'project-private', owner: 'team-private' }]
      });

      it('does not apply a planned change from a project the user cannot access', async () => {
        const result = await reconstructRelationsAsOf(
          makeDb(options()),
          'ws-1',
          date('2026-07-01'),
          makeAuthCtx(['team-other'])
        );

        expect(result[0]?.data).toEqual({ label: 'Baseline' });
      });

      it('applies a planned change from a project the user can access', async () => {
        const result = await reconstructRelationsAsOf(
          makeDb(options()),
          'ws-1',
          date('2026-07-01'),
          makeAuthCtx(['team-private'])
        );

        expect(result[0]?.data).toEqual({ label: 'Private Planned' });
      });

      it('applies all planned changes when authCtx is null', async () => {
        const result = await reconstructRelationsAsOf(
          makeDb(options()),
          'ws-1',
          date('2026-07-01'),
          null
        );

        expect(result[0]?.data).toEqual({ label: 'Private Planned' });
      });

      it('does not apply or load planned changes when includePlannedChanges is false', async () => {
        const db = makeDb(options());

        const result = await reconstructRelationsAsOf(
          db,
          'ws-1',
          date('2026-07-01'),
          makeAuthCtx(['team-private']),
          undefined,
          false
        );

        expect(result[0]?.data).toEqual({ label: 'Baseline' });
        expect(db.catalog.listPlannedRelationChangesAsOf).not.toHaveBeenCalled();
      });
    });

    it('can restrict planned changes to one project', async () => {
      const db = makeDb({
        versions: singleVersion(),
        plannedChanges: [
          basePlannedChange({
            id: 'change-a',
            case_revision_id: 'revision-a',
            project_id: 'project-a',
            target_date: '2026-04-01',
            proposed_state: { data: { label: 'Project A' } }
          }),
          basePlannedChange({
            id: 'change-b',
            case_revision_id: 'revision-b',
            project_id: 'project-b',
            target_date: '2026-05-01',
            proposed_state: { data: { label: 'Project B' } }
          })
        ],
        projects: [
          { id: 'project-a', owner: 'team-a' },
          { id: 'project-b', owner: 'team-b' }
        ]
      });

      const result = await reconstructRelationsAsOf(
        db,
        'ws-1',
        date('2026-06-01'),
        null,
        undefined,
        true,
        'project-a'
      );

      expect(result[0]?.data).toEqual({ label: 'Project A' });
    });

    describe('excludeOverdueChangesBefore', () => {
      const reconstructWithChange = (targetDate: string, cutoff?: Date) =>
        reconstructRelationsAsOf(
          makeDb({
            versions: singleVersion(),
            plannedChanges: [
              basePlannedChange({
                target_date: targetDate,
                proposed_state: { data: { label: 'Planned' } }
              })
            ]
          }),
          'ws-1',
          date('2026-03-01'),
          null,
          undefined,
          true,
          undefined,
          cutoff
        );

      it('excludes a planned change whose target date is before the cutoff', async () => {
        const result = await reconstructWithChange('2026-01-15', date('2026-02-01'));

        expect(result[0]?.data).toEqual({ label: 'Baseline' });
      });

      it('includes a planned change whose target date is at or after the cutoff', async () => {
        const atCutoff = await reconstructWithChange('2026-02-01', date('2026-02-01'));
        const afterCutoff = await reconstructWithChange('2026-02-15', date('2026-02-01'));

        expect(atCutoff[0]?.data).toEqual({ label: 'Planned' });
        expect(afterCutoff[0]?.data).toEqual({ label: 'Planned' });
      });

      it('does not exclude anything when no cutoff is given', async () => {
        const result = await reconstructWithChange('2026-01-15');

        expect(result[0]?.data).toEqual({ label: 'Planned' });
      });
    });
  });

  describe('candidates and revisions', () => {
    it('scopes reconstruction to candidateRelationIds', async () => {
      const db = makeDb({
        versions: [
          baseVersion({ id: 'v-1', record_id: 'relation-1' }),
          baseVersion({
            id: 'v-2',
            record_id: 'relation-2',
            state: relationState({ id: 'relation-2' })
          })
        ],
        unversioned: [makeLiveRelation({ id: 'relation-legacy' })]
      });

      const result = await reconstructRelationsAsOf(db, 'ws-1', date('2026-02-01'), null, [
        'relation-2'
      ]);

      expect(result.map(r => r.id)).toEqual(['relation-2']);
      expect(db.catalog.listLatestRelationVersionsAsOf).toHaveBeenCalledWith(
        'ws-1',
        date('2026-02-01'),
        ['relation-2']
      );
      expect(db.catalog.listPlannedRelationChangesAsOf).toHaveBeenCalledWith(
        'ws-1',
        date('2026-02-01'),
        ['relation-2'],
        undefined
      );
      expect(db.relation.listUnversionedRelationsAsOf).toHaveBeenCalledWith(
        'ws-1',
        date('2026-02-01'),
        ['relation-2']
      );
    });

    it('applies a candidate revision regardless of its date and the overdue cutoff', async () => {
      const db = makeDb({
        versions: singleVersion(),
        plannedChanges: [
          basePlannedChange({
            id: 'change-candidate',
            case_revision_id: 'revision-candidate',
            target_date: '2026-09-01',
            created_at: date('2026-08-01'),
            proposed_state: { data: { label: 'Candidate' } }
          }),
          basePlannedChange({
            id: 'change-other',
            case_revision_id: 'revision-other',
            target_date: '2026-01-15',
            proposed_state: { data: { label: 'Other' } }
          })
        ]
      });

      const result = await reconstructRelationsAsOf(
        db,
        'ws-1',
        date('2026-02-01'),
        null,
        undefined,
        true,
        undefined,
        date('2026-12-01'),
        'revision-candidate'
      );

      expect(result[0]?.data).toEqual({ label: 'Candidate' });
      expect(db.catalog.listPlannedRelationChangesAsOf).toHaveBeenCalledWith(
        'ws-1',
        date('2026-02-01'),
        undefined,
        'revision-candidate'
      );
    });
  });

  describe('relations with no version history (legacy or imported)', () => {
    it('falls back to the live relation state', async () => {
      const db = makeDb({
        unversioned: [
          makeLiveRelation({
            id: 'relation-legacy',
            data: { label: 'Legacy' },
            owner: 'owner-1',
            version: 3,
            created_at: date('2026-01-02'),
            updated_at: date('2026-01-04')
          })
        ]
      });

      const result = await reconstructRelationsAsOf(db, 'ws-1', date('2026-02-01'), null);

      expect(result).toHaveLength(1);
      expect(result[0]).toMatchObject({
        id: 'relation-legacy',
        schema_name: 'Depends On',
        in_entity_name: 'In Entity',
        out_entity_name: 'Out Entity',
        data: { label: 'Legacy' },
        owner: 'owner-1',
        version: 3,
        created_at: date('2026-01-02'),
        updated_at: date('2026-01-04')
      });
    });

    it('prefers a versioned baseline over a live row for the same relation', async () => {
      const db = makeDb({
        versions: singleVersion({ label: 'Versioned' }),
        unversioned: [makeLiveRelation({ id: 'relation-1', data: { label: 'Live' } })]
      });

      const result = await reconstructRelationsAsOf(db, 'ws-1', date('2026-02-01'), null);

      expect(result).toHaveLength(1);
      expect(result[0]?.data).toEqual({ label: 'Versioned' });
    });

    it('does not fall back to a live row when the baseline is a deleted marker', async () => {
      const db = makeDb({
        versions: [baseVersion({ kind: 'deleted' })],
        unversioned: [makeLiveRelation({ id: 'relation-1' })]
      });

      const result = await reconstructRelationsAsOf(db, 'ws-1', date('2026-02-01'), null);

      expect(result).toHaveLength(0);
    });

    it('applies a planned change against the live state', async () => {
      const db = makeDb({
        unversioned: [makeLiveRelation({ id: 'relation-legacy', data: { label: 'Legacy' } })],
        plannedChanges: [
          basePlannedChange({
            entity_id: 'relation-legacy',
            target_date: '2026-03-01',
            proposed_state: { data: { label: 'Planned' } }
          })
        ]
      });

      const result = await reconstructRelationsAsOf(db, 'ws-1', date('2026-04-01'), null);

      expect(result[0]?.data).toEqual({ label: 'Planned' });
    });
  });

  describe('metadata', () => {
    it('falls back to ids when the schema or endpoint entities are missing', async () => {
      const db = makeDb({
        versions: [
          baseVersion({
            state: relationState({
              schema_id: 'rel-schema-gone',
              in_entity_id: 'entity-in',
              out_entity_id: 'entity-gone'
            })
          })
        ]
      });

      const [relation] = await reconstructRelationsAsOf(db, 'ws-1', date('2026-02-01'), null);

      expect(relation).toMatchObject({
        schema_id: 'rel-schema-gone',
        schema_name: 'rel-schema-gone',
        in_entity_name: 'In Entity',
        out_entity_id: 'entity-gone',
        out_entity_name: 'entity-gone'
      });
    });

    it('resolves all endpoint names with a single batched lookup', async () => {
      const db = makeDb({
        versions: [
          baseVersion({ id: 'v-1', record_id: 'relation-1', state: relationState() }),
          baseVersion({
            id: 'v-2',
            record_id: 'relation-2',
            state: relationState({ id: 'relation-2', out_entity_id: 'entity-gone' })
          })
        ],
        unversioned: [makeLiveRelation({ id: 'relation-legacy' })]
      });

      const relations = await reconstructRelationsAsOf(db, 'ws-1', date('2026-02-01'), null);

      expect(relations).toHaveLength(3);
      expect(db.catalog.listEntitiesByIds).toHaveBeenCalledTimes(1);
      expect([...db.catalog.listEntitiesByIds.mock.calls[0]![1]].sort()).toEqual([
        'entity-gone',
        'entity-in',
        'entity-out'
      ]);
      expect(db.catalog.getEntity).not.toHaveBeenCalled();
      expect(relations.find(r => r.id === 'relation-2')).toMatchObject({
        in_entity_name: 'In Entity',
        out_entity_name: 'entity-gone'
      });
    });
  });
});
