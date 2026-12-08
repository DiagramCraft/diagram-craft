import { randomUUID } from 'node:crypto';
import Database from 'better-sqlite3';
import { expect, it, vi } from 'vitest';
import type { SchemaField } from '@arch-register/api-types/schemaContract';
import { SqliteCatalogDatabase } from '../../domain/catalog/db/sqliteCatalog';
import { SqliteWorkspaceDatabase } from '../../domain/workspace/db/sqliteWorkspace';
import { runSqliteMigrations } from '../migrate';
import { readSqliteSchema } from '../sqliteSqlSource';
import { getPublicCatalogTopology } from '../../domain/publicCatalog/publicCatalogOperations';
import {
  createFixtureEntity,
  createFixtureSchema,
  createFixtureWorkspace
} from '../testSupport/fixtures';
import { runContractSuiteAgainstBothDrivers } from './harness';

runContractSuiteAgainstBothDrivers('Public catalog topology', getDb => {
  it('keeps the depth-one reads constant as unrelated published records grow', async () => {
    const db = getDb();
    const workspace = await createFixtureWorkspace(db);
    const schemaId = randomUUID();
    const relationSchemaId = randomUUID();
    await db.relation.createRelationSchema({
      id: relationSchemaId,
      workspace,
      name: 'Dependency',
      description: '',
      in_schema_ids: [],
      out_schema_ids: [],
      fields: [],
      groups: [],
      shared_field_group_links: [],
      color: null,
      icon: null,
      unique_endpoint_pair: false,
      created_at: new Date(),
      updated_at: new Date()
    });
    const field: SchemaField = {
      id: 'ref',
      name: 'Reference',
      type: 'reference',
      schemaId,
      minCount: 0,
      maxCount: -1
    };
    await createFixtureSchema(db, workspace, {
      id: schemaId,
      fields: [
        field,
        {
          id: 'typed',
          name: 'Typed',
          type: 'typedRelation',
          relationSchemaId,
          direction: 'in',
          minCount: 0,
          maxCount: -1
        }
      ]
    });
    const root = await createFixtureEntity(db, workspace, schemaId);
    await db.publicCatalog.upsertConfig({
      workspace,
      enabled: true,
      config: { schemas: [{ schemaId, fieldIds: ['ref', 'typed'] }] },
      updated_at: new Date(),
      updated_by: null
    });

    const listEntities = vi.spyOn(db.catalog, 'listEntities');
    const listRelations = vi.spyOn(db.relation, 'listRelations');
    const getEntity = vi.spyOn(db.catalog, 'getEntity');
    const getEntityById = vi.spyOn(db.catalog, 'getEntityById');
    const getSchema = vi.spyOn(db.catalog, 'getSchema');
    const references = vi.spyOn(db.catalog, 'listIncomingReferenceCandidates');
    const relations = vi.spyOn(db.relation, 'listRelationsForEntity');
    const read = async () => {
      vi.clearAllMocks();
      const result = await getPublicCatalogTopology(db, workspace, root.public_id, {
        depth: 1,
        direction: 'both'
      });
      expect(listEntities).not.toHaveBeenCalled();
      expect(listRelations).not.toHaveBeenCalled();
      expect(getEntity).toHaveBeenCalledTimes(1);
      expect(getEntityById).not.toHaveBeenCalled();
      expect(getSchema).toHaveBeenCalledTimes(1);
      expect(references).toHaveBeenCalledExactlyOnceWith(workspace, [root.id, root.public_id]);
      expect(relations).toHaveBeenCalledExactlyOnceWith(workspace, root.id);
      await expect(references.mock.results[0]!.value).resolves.toEqual([]);
      await expect(relations.mock.results[0]!.value).resolves.toEqual({
        outgoing: [],
        incoming: []
      });
      return result;
    };

    try {
      const baseline = await read();
      expect(baseline.nodes.map(node => node.publicId)).toEqual([root.public_id]);
      expect(baseline.edges).toEqual([]);

      const unrelated = await createFixtureEntity(db, workspace, schemaId);
      for (let index = 0; index < 32; index++) {
        const owner = await createFixtureEntity(db, workspace, schemaId, {
          data: { ref: unrelated.id }
        });
        await db.relation.createRelation({
          id: randomUUID(),
          workspace,
          schema_id: relationSchemaId,
          in_entity_id: owner.id,
          out_entity_id: unrelated.id,
          data: {},
          created_at: new Date(),
          updated_at: new Date()
        });
      }
      expect(await read()).toEqual(baseline);
      const connected = await getPublicCatalogTopology(db, workspace, unrelated.public_id, {
        depth: 1,
        direction: 'incoming'
      });
      expect(connected.nodes).toHaveLength(33);
      expect(connected.edges.filter(edge => edge.kind === 'reference')).toHaveLength(32);
      expect(connected.edges.filter(edge => edge.kind === 'typed')).toHaveLength(32);
      expect(connected.edges.every(edge => edge.to === unrelated.public_id)).toBe(true);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('indexes legacy references and follows retired identifiers through updates and deletes', async () => {
    const db = getDb();
    const workspace = await createFixtureWorkspace(db);
    const schemaId = randomUUID();
    const field: SchemaField = {
      id: 'ref',
      name: 'Ref',
      type: 'reference',
      schemaId,
      minCount: 0,
      maxCount: -1
    };
    await createFixtureSchema(db, workspace, { id: schemaId, fields: [field] });
    const target = await createFixtureEntity(db, workspace, schemaId);
    const retired = await createFixtureEntity(db, workspace, schemaId);
    const source = await createFixtureEntity(db, workspace, schemaId, {
      data: { ref: ` ${retired.public_id}, ${retired.id} , ${retired.public_id} ` }
    });
    const lookup = (identifiers: string[]) =>
      db.catalog.listIncomingReferenceCandidates(workspace, identifiers);
    expect(await lookup([retired.id, retired.public_id])).toEqual([
      { sourceId: source.id, fieldId: 'ref' }
    ]);
    await db.catalog.createCatalogRecordMerge({
      workspace,
      merged_record_id: retired.id,
      merged_public_id: retired.public_id,
      merged_slug: retired.slug,
      merged_namespace: retired.namespace,
      merged_schema_id: schemaId,
      canonical_record_id: target.id,
      merged_at: new Date(),
      merged_by: null,
      merge_id: randomUUID()
    });
    await db.catalog.deleteEntity(workspace, retired.id);
    await db.publicCatalog.upsertConfig({
      workspace,
      enabled: true,
      config: { schemas: [{ schemaId, fieldIds: ['ref'] }] },
      updated_at: new Date(),
      updated_by: null
    });

    const topology = await getPublicCatalogTopology(db, workspace, retired.public_id, {
      depth: 1,
      direction: 'incoming'
    });
    expect(topology.redirect).toEqual({ from: retired.public_id, to: target.public_id });
    expect(topology.edges).toEqual([
      {
        id: `edge:reference:${source.public_id}:${target.public_id}:Ref`,
        from: source.public_id,
        to: target.public_id,
        label: 'Ref',
        kind: 'reference'
      }
    ]);

    await expect(
      db.core.transaction(async tx => {
        await tx.catalog.updateEntityDerivedFields(workspace, source.id, { ref: [target.id] });
        throw new Error('rollback');
      })
    ).rejects.toThrow('rollback');
    expect(await lookup([target.id])).toEqual([]);
    await db.catalog.updateEntityDerivedFields(workspace, source.id, { ref: [target.id] });
    expect(await lookup([target.id])).toEqual([{ sourceId: source.id, fieldId: 'ref' }]);
    expect(await lookup([retired.id])).toEqual([]);

    const schema = (await db.catalog.getSchema(workspace, schemaId))!;
    await db.catalog.renameEntityDataField(workspace, schemaId, 'ref', 'replacement');
    expect(await lookup([target.id])).toEqual([]);
    await db.catalog.updateSchema(workspace, schemaId, {
      ...schema,
      fields: [{ ...field, id: 'replacement', type: 'containment', minCount: 0, maxCount: 1 }]
    });
    expect(await lookup([target.id])).toEqual([{ sourceId: source.id, fieldId: 'replacement' }]);
    await db.catalog.deleteEntity(workspace, source.id);
    expect(await lookup([target.id])).toEqual([]);
  });
});

it('backfills existing SQLite records and uses the reverse index for lookup', async () => {
  const raw = new Database(':memory:');
  try {
    raw.pragma('foreign_keys = ON');
    raw.exec(readSqliteSchema());
    runSqliteMigrations(raw);
    const catalog = new SqliteCatalogDatabase(() => raw);
    const db = { catalog, workspace: new SqliteWorkspaceDatabase(() => raw) };
    const workspace = await createFixtureWorkspace(db);
    const schemaId = randomUUID();
    await createFixtureSchema(db, workspace, {
      id: schemaId,
      fields: [{ id: 'ref', name: 'Ref', type: 'reference', schemaId, minCount: 0, maxCount: -1 }]
    });
    const target = await createFixtureEntity(db, workspace, schemaId);
    const source = await createFixtureEntity(db, workspace, schemaId, {
      data: { ref: ` ${target.public_id}, ${target.id} ` }
    });

    raw.exec('DROP TABLE catalog_record_reference');
    raw
      .prepare('DELETE FROM schema_migrations WHERE version = ?')
      .run('145_index_catalog_references');
    runSqliteMigrations(raw);

    const prepare = vi.spyOn(raw, 'prepare');
    try {
      expect(await catalog.listIncomingReferenceCandidates(workspace, [target.public_id])).toEqual([
        { sourceId: source.id, fieldId: 'ref' }
      ]);
      const [query] = prepare.mock.calls[0]!;
      const plan = raw.prepare(`EXPLAIN QUERY PLAN ${query}`).all('["test"]', workspace);
      expect(plan).toContainEqual(
        expect.objectContaining({
          detail: expect.stringContaining('catalog_record_reference_target_idx')
        })
      );
    } finally {
      prepare.mockRestore();
    }
  } finally {
    raw.close();
  }
});
