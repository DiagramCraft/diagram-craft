import { describe, expect, it, vi } from 'vitest';
import type { DatabaseAdapter } from '../../db/database';
import { getBatchEntityRelations, getEntityRelations } from './entityRelationshipOperations';
import { reconstructEntitiesAsOf } from './entitySnapshotReconstruction';
import { reconstructRelationsAsOf } from './relationSnapshotReconstruction';

vi.mock('./entitySnapshotReconstruction', () => ({ reconstructEntitiesAsOf: vi.fn() }));
vi.mock('./relationSnapshotReconstruction', () => ({ reconstructRelationsAsOf: vi.fn() }));

const entity = {
  id: 'internal-uuid-1',
  public_id: 'SYS-1',
  schema_id: 'schema-1',
  data: {}
};

const makeDb = () => {
  const listRelationsForEntity = vi.fn(async () => ({ outgoing: [], incoming: [] }));
  const db = {
    catalog: {
      getEntity: vi.fn(async (_ws: string, id: string) =>
        id === entity.id || id === entity.public_id ? entity : null
      ),
      listSchemas: vi.fn(async () => []),
      listEntitiesPaginated: vi.fn(async () => [])
    },
    relation: {
      listRelationsForEntity,
      listRelationSchemas: vi.fn(async () => [])
    }
  } as unknown as DatabaseAdapter;
  return { db, listRelationsForEntity };
};

describe('getEntityRelations', () => {
  it('resolves the public id to the entity internal id before querying relations', async () => {
    const { db, listRelationsForEntity } = makeDb();

    await getEntityRelations(db, 'ws-1', entity.public_id, null);

    expect(listRelationsForEntity).toHaveBeenCalledWith('ws-1', entity.id);
  });

  it('queries relations by internal id even when given the internal id directly', async () => {
    const { db, listRelationsForEntity } = makeDb();

    await getEntityRelations(db, 'ws-1', entity.id, null);

    expect(listRelationsForEntity).toHaveBeenCalledWith('ws-1', entity.id);
  });
});

describe('getBatchEntityRelations with a snapshot', () => {
  const asOf = new Date('2026-01-01T00:00:00Z');
  const before = new Date('2025-01-01T00:00:00Z');
  const after = new Date('2026-06-01T00:00:00Z');
  const record = (id: string, projectId: string | null = null) => ({
    id,
    public_id: id,
    slug: id,
    name: id,
    schema_id: 'schema-1',
    data: {},
    project_id: projectId
  });
  const relationTo = (target: string) => ({
    id: `rel-${target}`,
    schema_id: 'rel-schema',
    schema_name: 'Uses',
    in_entity_id: 'root',
    out_entity_id: target,
    owner: null,
    data: {}
  });
  const targets = ['global', 'own', 'linked', 'linked-later', 'other'];

  const query = async (projectId?: string, relationSchemaCreatedAt = before) => {
    vi.mocked(reconstructEntitiesAsOf).mockResolvedValue([
      record('root'),
      record('global'),
      record('own', 'project-1'),
      record('linked', 'project-2'),
      record('linked-later', 'project-2'),
      record('other', 'project-2')
    ] as never);
    vi.mocked(reconstructRelationsAsOf).mockResolvedValue(targets.map(relationTo) as never);
    const schema = { fields: [], groups: [], created_at: before };
    const db = {
      catalog: {
        listSchemas: vi.fn(async () => [{ ...schema, id: 'schema-1' }]),
        getSchema: vi.fn(async () => ({ ...schema, id: 'schema-1' })),
        listSchemaVersions: vi.fn(async () => [])
      },
      relation: {
        listRelationSchemas: vi.fn(async () => [{ ...schema, id: 'rel-schema', name: 'Uses' }]),
        getRelationSchema: vi.fn(async () => ({
          ...schema,
          id: 'rel-schema',
          created_at: relationSchemaCreatedAt
        })),
        listRelationSchemaVersions: vi.fn(async () => [])
      },
      project: {
        projectEntities: {
          listProjectEntityLinks: vi.fn(async () => [
            { entity_id: 'linked', created_at: before },
            { entity_id: 'linked-later', created_at: after }
          ])
        }
      }
    } as unknown as DatabaseAdapter;

    const result = await getBatchEntityRelations(db, 'ws-1', ['root'], null, { asOf, projectId });
    return result['root']!.outgoing.map(r => r.entityId);
  };

  it('leaves out project-owned entities outside a project', async () => {
    expect(await query()).toEqual(['global']);
  });

  it('includes entities the project owned or had linked at the date', async () => {
    expect(await query('project-1')).toEqual(['global', 'own', 'linked']);
  });

  it('drops relations whose schema did not exist at the date', async () => {
    expect(await query(undefined, after)).toEqual([]);
  });
});
