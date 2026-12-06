import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DatabaseAdapter } from '../../db/database';
import {
  provisionPostgresDatabase,
  type ProvisionedDatabase
} from '../../db/testSupport/provisionDatabase';
import {
  createFixtureSchema,
  createFixtureUser,
  createFixtureWorkspace
} from '../../db/testSupport/fixtures';
import { syncEntityByExternalKey } from './entitySyncOperations';
import { deleteEntity } from '../catalog/entityMutationOperations';

const SOURCE = 'backstage';
const EXTERNAL_KEY = 'component:default/concurrent';

const withConcurrentIdentityReadBarrier = (
  db: DatabaseAdapter,
  workspace: string,
  source: string,
  externalKey: string
): DatabaseAdapter => {
  let reads = 0;
  let release!: () => void;
  const bothReads = new Promise<void>(resolve => {
    release = resolve;
  });

  const wrapTransaction = (tx: DatabaseAdapter): DatabaseAdapter => ({
    ...tx,
    externalIdentity: {
      ...tx.externalIdentity,
      find: async (findWorkspace, findSource, findExternalKey) => {
        if (
          findWorkspace === workspace &&
          findSource === source &&
          findExternalKey === externalKey &&
          reads < 2
        ) {
          reads += 1;
          if (reads === 2) release();
          await bothReads;
        }
        return tx.externalIdentity.find(findWorkspace, findSource, findExternalKey);
      }
    }
  });

  return {
    ...db,
    core: {
      ...db.core,
      transaction: async <T>(callback: (tx: DatabaseAdapter) => Promise<T>) =>
        db.core.transaction(tx => callback(wrapTransaction(tx)))
    }
  };
};

describe.skipIf(!process.env['DATABASE_URL'])('PostgreSQL external identity sync races', () => {
  let provisioned: ProvisionedDatabase;

  beforeEach(async () => {
    provisioned = await provisionPostgresDatabase();
  });

  afterEach(async () => {
    await provisioned.teardown();
  });

  it('converges concurrent first syncs without leaving an orphaned record', async () => {
    const db = provisioned.db;
    const workspace = await createFixtureWorkspace(db);
    const schemaId = await createFixtureSchema(db, workspace);
    const schema = await db.catalog.getSchema(workspace, schemaId);
    await db.workspace.registerPublicIdPrefix(schema!.key_prefix, 'schema', schemaId, new Date());
    const user = await createFixtureUser(db);
    const actor = { id: user.id, displayName: user.display_name };
    const concurrentDb = withConcurrentIdentityReadBarrier(db, workspace, SOURCE, EXTERNAL_KEY);
    const body = { _schemaId: schemaId, _name: 'Concurrent component' };

    const results = await Promise.all([
      syncEntityByExternalKey(concurrentDb, workspace, SOURCE, EXTERNAL_KEY, body, null, actor),
      syncEntityByExternalKey(concurrentDb, workspace, SOURCE, EXTERNAL_KEY, body, null, actor)
    ]);

    expect(results.map(result => result.status).sort()).toEqual(['created', 'unchanged']);
    expect(new Set(results.map(result => result.entity['_uid']))).toHaveLength(1);

    const entities = await db.catalog.listEntities(workspace);
    expect(entities).toHaveLength(1);
    const identity = await db.externalIdentity.find(workspace, SOURCE, EXTERNAL_KEY);
    expect(identity?.record_id).toBe(entities[0]!.id);
    expect(await db.catalog.listEntityVersions(workspace, entities[0]!.id)).toHaveLength(1);
  });

  it('holds the entity lock through tracking for an unchanged sync racing deletion', async () => {
    const db = provisioned.db;
    const workspace = await createFixtureWorkspace(db);
    const schemaId = await createFixtureSchema(db, workspace);
    const schema = await db.catalog.getSchema(workspace, schemaId);
    const user = await createFixtureUser(db);
    const actor = { id: user.id, displayName: user.display_name };
    const now = new Date();
    await db.workspace.registerPublicIdPrefix(schema!.key_prefix, 'schema', schemaId, now);
    const source = await db.integrationSync.upsertSource({
      id: randomUUID(),
      workspace,
      source_key: SOURCE,
      display_name: SOURCE,
      type: 'test',
      owner: null,
      status: 'active',
      created_at: now,
      updated_at: now
    });
    const run = await db.integrationSync.createRun({
      id: randomUUID(),
      workspace,
      source_id: source.id,
      source_key: SOURCE,
      external_run_id: 'sync-racing-deletion',
      scope_key: null,
      coverage: 'partial',
      status: 'running',
      started_at: now,
      ended_at: null,
      counts: { created: 0, updated: 0, unchanged: 0, failed: 0, warnings: 0 },
      warnings: [],
      failures: [],
      provenance: {},
      created_at: now,
      updated_at: now
    });
    const body = { _schemaId: schemaId, _name: 'Managed component' };
    const sync = (adapter: DatabaseAdapter) =>
      syncEntityByExternalKey(adapter, workspace, SOURCE, EXTERNAL_KEY, body, null, actor, {
        runId: run.id
      });
    const { entity } = await sync(db);
    const trackingStarted = Promise.withResolvers<void>();
    const continueTracking = Promise.withResolvers<void>();
    const pausedDb: DatabaseAdapter = {
      ...db,
      core: {
        ...db.core,
        transaction: callback =>
          db.core.transaction(tx => {
            const upsert = tx.integrationSync.upsertManagedRecord.bind(tx.integrationSync);
            vi.spyOn(tx.integrationSync, 'upsertManagedRecord').mockImplementation(async input => {
              trackingStarted.resolve();
              await continueTracking.promise;
              return upsert(input);
            });
            return callback(tx);
          })
      }
    };

    const syncing = sync(pausedDb);
    try {
      await Promise.race([
        trackingStarted.promise,
        syncing.then(() => {
          throw new Error('Sync completed without writing its tracking row');
        })
      ]);
      // Probe the row from a separate connection without relying on a delay to detect blocking.
      await expect(
        db.catalog.runCompiledEntityCountQuery(
          'SELECT 1 AS count FROM catalog_record WHERE id = $1 FOR NO KEY UPDATE NOWAIT',
          [entity._uid]
        )
      ).rejects.toMatchObject({ code: '55P03' });
      const deleting = deleteEntity(db, workspace, entity._uid, null, actor);
      continueTracking.resolve();
      const [synced, deleted] = await Promise.all([syncing, deleting]);
      expect(synced.status).toBe('unchanged');
      expect(deleted.success).toBe(true);
    } finally {
      continueTracking.resolve();
      await Promise.allSettled([syncing]);
    }

    expect(await db.integrationSync.listManagedRecords(workspace)).toMatchObject([
      { record_id: entity._uid, state: 'orphaned' }
    ]);
  });
});
