import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { runContractSuiteAgainstBothDrivers } from './harness';
import { DatabaseError, type DatabaseAdapter } from '../database';
import {
  createFixtureCategory,
  createFixtureSchema,
  createFixtureWorkspace
} from '../testSupport/fixtures';
import { createFixtureEntity } from '../testSupport/fixtures';

const createFixtureTeam = async (db: DatabaseAdapter, workspace: string) => {
  const teamId = randomUUID();
  await db.workspace.replaceTeams(workspace, [
    {
      id: teamId,
      workspace,
      name: `Team ${teamId}`,
      sort_order: 0,
      color: null,
      description: '',
      created_at: new Date()
    }
  ]);
  return teamId;
};

const createFixtureRelationSchema = async (
  db: DatabaseAdapter,
  workspace: string,
  inSchemaIds: string[],
  outSchemaIds: string[],
  id = randomUUID(),
  uniqueEndpointPair = false
) => {
  const now = new Date();
  await db.relation.createRelationSchema({
    id,
    workspace,
    name: `Relation schema ${id}`,
    description: '',
    in_schema_ids: inSchemaIds,
    out_schema_ids: outSchemaIds,
    fields: [{ id: 'note', name: 'Note', type: 'text', requirementLevel: 'optional' }],
    groups: [],
    shared_field_group_links: [],
    color: null,
    icon: null,
    unique_endpoint_pair: uniqueEndpointPair,
    created_at: now,
    updated_at: now
  });
  return id;
};

runContractSuiteAgainstBothDrivers('RelationDatabase', getDb => {
  describe('relation schemas', () => {
    it('creates, updates, versions and deletes a relation schema', async () => {
      const db = getDb();
      const workspace = await createFixtureWorkspace(db);
      const appSchema = await createFixtureSchema(db, workspace);
      const dbSchema = await createFixtureSchema(db, workspace);
      const id = await createFixtureRelationSchema(db, workspace, [appSchema], [dbSchema]);
      const categoryId = await createFixtureCategory(db, workspace, { name: 'Connectivity' });

      const fetched = await db.relation.getRelationSchema(workspace, id);
      expect(fetched!.in_schema_ids).toEqual([appSchema]);
      expect(fetched!.out_schema_ids).toEqual([dbSchema]);
      expect(fetched!.version).toBe(1);
      expect(fetched!.unique_endpoint_pair).toBe(false);

      const updated = await db.relation.updateRelationSchema(workspace, id, {
        name: 'renamed relation schema',
        category_id: categoryId,
        description: 'updated',
        in_schema_ids: [appSchema],
        out_schema_ids: [dbSchema],
        fields: fetched!.fields,
        groups: [],
        shared_field_group_links: [],
        color: '#ff0000',
        icon: null,
        unique_endpoint_pair: true,
        version: 2,
        updated_at: new Date()
      });
      expect(updated!.name).toBe('renamed relation schema');
      expect(updated!.category_id).toBe(categoryId);
      expect(updated!.version).toBe(2);
      expect(updated!.unique_endpoint_pair).toBe(true);

      await db.relation.createRelationSchemaVersion({
        id: randomUUID(),
        workspace,
        schema_id: id,
        version: 2,
        name: updated!.name,
        category: 'Connectivity',
        description: updated!.description,
        in_schema_ids: updated!.in_schema_ids,
        out_schema_ids: updated!.out_schema_ids,
        fields: updated!.fields,
        groups: updated!.groups ?? [],
        color: updated!.color,
        icon: updated!.icon,
        unique_endpoint_pair: true,
        change_summary: { renamed: true },
        created_by: null,
        created_at: new Date()
      });
      const versions = await db.relation.listRelationSchemaVersions(workspace, id);
      expect(versions).toHaveLength(1);
      expect(versions[0]!.version).toBe(2);
      expect(versions[0]!.category).toBe('Connectivity');
      expect(versions[0]!.unique_endpoint_pair).toBe(true);

      const deleted = await db.relation.deleteRelationSchema(workspace, id);
      expect(deleted!.id).toBe(id);
      expect(await db.relation.getRelationSchema(workspace, id)).toBeNull();
    });
  });

  describe('relation instances', () => {
    it('creates, lists, updates and deletes a relation instance between two entities', async () => {
      const db = getDb();
      const workspace = await createFixtureWorkspace(db);
      const appSchemaId = await createFixtureSchema(db, workspace);
      const dbSchemaId = await createFixtureSchema(db, workspace);
      const relationSchemaId = await createFixtureRelationSchema(
        db,
        workspace,
        [appSchemaId],
        [dbSchemaId]
      );

      const app = await createFixtureEntity(db, workspace, appSchemaId, {
        name: 'Checkout Service'
      });
      const database = await createFixtureEntity(db, workspace, dbSchemaId, {
        name: 'Orders DB'
      });

      const now = new Date();
      const relation = await db.relation.createRelation({
        id: randomUUID(),
        workspace,
        schema_id: relationSchemaId,
        in_entity_id: app.id,
        out_entity_id: database.id,
        data: { note: 'reads and writes order data' },
        created_at: now,
        updated_at: now
      });
      expect(relation.in_entity_name).toBe('Checkout Service');
      expect(relation.out_entity_name).toBe('Orders DB');
      expect(relation.schema_name).toContain('Relation schema');
      expect(relation.data).toEqual({ note: 'reads and writes order data' });
      expect(relation.version).toBe(1);

      const fetched = await db.relation.getRelation(workspace, relation.id);
      expect(fetched!.id).toBe(relation.id);

      const { items, total } = await db.relation.listRelations(
        workspace,
        { schemaId: relationSchemaId },
        {}
      );
      expect(total).toBe(1);
      expect(items[0]!.id).toBe(relation.id);

      const forEntity = await db.relation.listRelationsForEntity(workspace, app.id);
      expect(forEntity.outgoing).toHaveLength(1);
      expect(forEntity.incoming).toHaveLength(0);

      const updated = await db.relation.updateRelation(workspace, relation.id, {
        data: { note: 'updated note' },
        version: 2,
        updated_at: new Date()
      });
      expect(updated!.data).toEqual({ note: 'updated note' });
      expect(updated!.version).toBe(2);

      const laterUpdate = { data: { note: 'newer note' }, version: 3, updated_at: new Date() };
      expect(await db.relation.updateRelation(workspace, relation.id, laterUpdate, 1)).toBeNull();
      expect(await db.relation.getRelation(workspace, relation.id)).toMatchObject({
        data: { note: 'updated note' },
        version: 2
      });
      expect(
        await db.relation.updateRelation(workspace, relation.id, laterUpdate, 2)
      ).toMatchObject({
        data: laterUpdate.data,
        version: 3
      });

      expect(await db.relation.countRelationsForSchema(workspace, relationSchemaId)).toBe(1);

      const deleted = await db.relation.deleteRelation(workspace, relation.id);
      expect(deleted!.id).toBe(relation.id);
      expect(await db.relation.getRelation(workspace, relation.id)).toBeNull();
      expect(await db.relation.countRelationsForSchema(workspace, relationSchemaId)).toBe(0);
    });

    it('arbitrates unique ordered endpoint pairs and rolls back losing writes', async () => {
      const db = getDb();
      const workspace = await createFixtureWorkspace(db);
      const appSchemaId = await createFixtureSchema(db, workspace);
      const dbSchemaId = await createFixtureSchema(db, workspace);
      const relationSchemaId = await createFixtureRelationSchema(
        db,
        workspace,
        [appSchemaId],
        [dbSchemaId],
        randomUUID(),
        true
      );
      const app = await createFixtureEntity(db, workspace, appSchemaId);
      const database = await createFixtureEntity(db, workspace, dbSchemaId);
      const makeInput = (id: string) => ({
        id,
        workspace,
        schema_id: relationSchemaId,
        in_entity_id: app.id,
        out_entity_id: database.id,
        data: {},
        created_at: new Date(),
        updated_at: new Date()
      });
      const reservePairKey = async (tx: DatabaseAdapter, input: ReturnType<typeof makeInput>) => {
        const reserve = tx.relation.reserveRelationEndpointPairKey;
        if (!reserve) throw new Error('Relation driver does not support endpoint pair keys');
        await reserve.call(tx.relation, workspace, input);
      };

      const first = makeInput(randomUUID());
      await db.core.transaction(async tx => {
        await tx.relation.createRelation(first);
        await reservePairKey(tx, first);
      });
      await db.core.transaction(async tx => {
        const setKeys = tx.relation.setRelationEndpointPairKeys;
        if (!setKeys) throw new Error('Relation driver does not support endpoint pair keys');
        await setKeys.call(tx.relation, workspace, relationSchemaId, true);
      });

      const second = makeInput(randomUUID());
      await expect(
        db.core.transaction(async tx => {
          await tx.relation.createRelation(second);
          await reservePairKey(tx, second);
        })
      ).rejects.toMatchObject({ code: 'unique' } satisfies Partial<DatabaseError>);
      expect(await db.relation.countRelationsForSchema(workspace, relationSchemaId)).toBe(1);

      await db.core.transaction(async tx => {
        await tx.relation.deleteRelation(workspace, first.id);
        await tx.relation.releaseRelationEndpointPairKey?.(workspace, first.id);
      });
      await db.core.transaction(async tx => {
        await tx.relation.createRelation(second);
        await reservePairKey(tx, second);
      });
      expect(await db.relation.countRelationsForSchema(workspace, relationSchemaId)).toBe(1);
    });

    it('lists duplicate active endpoint pairs for constraint activation', async () => {
      const db = getDb();
      const workspace = await createFixtureWorkspace(db);
      const appSchemaId = await createFixtureSchema(db, workspace);
      const dbSchemaId = await createFixtureSchema(db, workspace);
      const relationSchemaId = await createFixtureRelationSchema(
        db,
        workspace,
        [appSchemaId],
        [dbSchemaId]
      );
      const app = await createFixtureEntity(db, workspace, appSchemaId);
      const database = await createFixtureEntity(db, workspace, dbSchemaId);
      for (const id of [randomUUID(), randomUUID()]) {
        await db.relation.createRelation({
          id,
          workspace,
          schema_id: relationSchemaId,
          in_entity_id: app.id,
          out_entity_id: database.id,
          data: {},
          created_at: new Date(),
          updated_at: new Date()
        });
      }

      await expect(
        db.relation.listDuplicateRelationEndpointPairs?.(workspace, relationSchemaId)
      ).resolves.toEqual([{ in_entity_id: app.id, out_entity_id: database.id, relation_count: 2 }]);
    });

    it('keeps provider and consumer API relations distinct on both endpoints', async () => {
      const db = getDb();
      const workspace = await createFixtureWorkspace(db);
      const componentSchemaId = await createFixtureSchema(db, workspace);
      const apiSchemaId = await createFixtureSchema(db, workspace);
      const providesSchemaId = await createFixtureRelationSchema(
        db,
        workspace,
        [componentSchemaId],
        [apiSchemaId]
      );
      const consumesSchemaId = await createFixtureRelationSchema(
        db,
        workspace,
        [componentSchemaId],
        [apiSchemaId]
      );
      const component = await createFixtureEntity(db, workspace, componentSchemaId, {
        name: 'Catalog Component'
      });
      const api = await createFixtureEntity(db, workspace, apiSchemaId, {
        name: 'Catalog API'
      });

      for (const [schemaId, relationId] of [
        [providesSchemaId, randomUUID()],
        [consumesSchemaId, randomUUID()]
      ] as const) {
        await db.relation.createRelation({
          id: relationId,
          workspace,
          schema_id: schemaId,
          in_entity_id: component.id,
          out_entity_id: api.id,
          data: {},
          created_at: new Date(),
          updated_at: new Date()
        });
      }

      const apiRelations = await db.relation.listRelationsForEntity(workspace, api.id);
      expect(apiRelations.incoming).toHaveLength(2);
      expect(new Set(apiRelations.incoming.map(relation => relation.schema_id))).toEqual(
        new Set([providesSchemaId, consumesSchemaId])
      );
    });

    it('defaults owner/lifecycle at creation and supports independent updates, including clearing to null', async () => {
      const db = getDb();
      const workspace = await createFixtureWorkspace(db);
      const appSchemaId = await createFixtureSchema(db, workspace);
      const dbSchemaId = await createFixtureSchema(db, workspace);
      const relationSchemaId = await createFixtureRelationSchema(
        db,
        workspace,
        [appSchemaId],
        [dbSchemaId]
      );
      const teamId = await createFixtureTeam(db, workspace);

      const app = await createFixtureEntity(db, workspace, appSchemaId, {
        owner: teamId
      });
      const database = await createFixtureEntity(db, workspace, dbSchemaId);

      const now = new Date();
      // Simulates createWorkspaceRelation's default-copy from the "in" entity.
      const relation = await db.relation.createRelation({
        id: randomUUID(),
        workspace,
        schema_id: relationSchemaId,
        in_entity_id: app.id,
        out_entity_id: database.id,
        data: {},
        owner: teamId,
        created_at: now,
        updated_at: now
      });
      expect(relation.owner).toBe(teamId);
      expect(relation.owner_name).toBeTruthy();
      expect(relation.lifecycle).toBeNull();

      // Omitting owner/lifecycle on update leaves them unchanged.
      const afterDataUpdate = await db.relation.updateRelation(workspace, relation.id, {
        data: { note: 'updated' },
        version: 2,
        updated_at: new Date()
      });
      expect(afterDataUpdate!.owner).toBe(teamId);

      // Explicitly clearing owner to null.
      const afterClear = await db.relation.updateRelation(workspace, relation.id, {
        data: { note: 'updated' },
        owner: null,
        version: 3,
        updated_at: new Date()
      });
      expect(afterClear!.owner).toBeNull();
    });

    it('lists relations for a batch of entities, grouped by endpoint', async () => {
      const db = getDb();
      const workspace = await createFixtureWorkspace(db);
      const appSchemaId = await createFixtureSchema(db, workspace);
      const dbSchemaId = await createFixtureSchema(db, workspace);
      const relationSchemaId = await createFixtureRelationSchema(
        db,
        workspace,
        [appSchemaId],
        [dbSchemaId]
      );

      const app = await createFixtureEntity(db, workspace, appSchemaId, {
        name: 'Checkout Service'
      });
      const otherApp = await createFixtureEntity(db, workspace, appSchemaId, {
        name: 'Billing Service'
      });
      const database = await createFixtureEntity(db, workspace, dbSchemaId, {
        name: 'Orders DB'
      });

      const now = new Date();
      await db.relation.createRelation({
        id: randomUUID(),
        workspace,
        schema_id: relationSchemaId,
        in_entity_id: app.id,
        out_entity_id: database.id,
        data: { note: 'checkout reads and writes order data' },
        created_at: now,
        updated_at: now
      });
      await db.relation.createRelation({
        id: randomUUID(),
        workspace,
        schema_id: relationSchemaId,
        in_entity_id: otherApp.id,
        out_entity_id: database.id,
        data: { note: 'billing reads and writes order data' },
        created_at: now,
        updated_at: now
      });

      const batch = await db.relation.listRelationsForEntities(workspace, [app.id, database.id]);
      expect(batch.outgoing).toHaveLength(1);
      expect(batch.outgoing[0]!.in_entity_id).toBe(app.id);
      expect(batch.incoming).toHaveLength(2);
      expect(new Set(batch.incoming.map(row => row.in_entity_id))).toEqual(
        new Set([app.id, otherApp.id])
      );

      expect(await db.relation.listRelationsForEntities(workspace, [])).toEqual({
        outgoing: [],
        incoming: []
      });
    });

    it('renames and removes relation data fields across instances', async () => {
      const db = getDb();
      const workspace = await createFixtureWorkspace(db);
      const appSchemaId = await createFixtureSchema(db, workspace);
      const dbSchemaId = await createFixtureSchema(db, workspace);
      const relationSchemaId = await createFixtureRelationSchema(
        db,
        workspace,
        [appSchemaId],
        [dbSchemaId]
      );
      const app = await createFixtureEntity(db, workspace, appSchemaId);
      const database = await createFixtureEntity(db, workspace, dbSchemaId);

      const now = new Date();
      await db.relation.createRelation({
        id: randomUUID(),
        workspace,
        schema_id: relationSchemaId,
        in_entity_id: app.id,
        out_entity_id: database.id,
        data: { note: 'hello', protocol: 'https' },
        created_at: now,
        updated_at: now
      });

      const renamedCount = await db.relation.renameRelationDataField(
        workspace,
        relationSchemaId,
        'note',
        'comment'
      );
      expect(renamedCount).toBe(1);
      const afterRename = (await db.relation.listRelations(workspace, {}, {})).items[0]!;
      expect(afterRename.data).toEqual({ comment: 'hello', protocol: 'https' });

      const removedCount = await db.relation.removeRelationDataField(
        workspace,
        relationSchemaId,
        'protocol'
      );
      expect(removedCount).toBe(1);
      const afterRemove = (await db.relation.listRelations(workspace, {}, {})).items[0]!;
      expect(afterRemove.data).toEqual({ comment: 'hello' });
    });
  });
});
