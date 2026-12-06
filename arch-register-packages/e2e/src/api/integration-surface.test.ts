import { randomUUID } from 'node:crypto';
import type {
  IntegrationManagedRecord,
  IntegrationSource,
  IntegrationSyncCounts,
  IntegrationSyncRun
} from '@arch-register/api-types/integrationSyncContract';
import { vi } from 'vitest';
import { seededEntities } from '@arch-register/server/db/seedFixtures';
import { createApiTest, expect } from '../helpers/fixtures';
import type { TestServer } from '../helpers/serverHelper';
import { seedCatalogEntities, seedIds, seedIntegrationSyncData } from '../helpers/seedHelper';

const test = createApiTest({
  afterSeed: async server => {
    await seedCatalogEntities(server.db);
    await seedIntegrationSyncData(server.db);
  }
});

const { id: entityId, publicId: entityPublicId } = seededEntities.default.frontendApp;
const schemaId = '00000000-0000-0000-0000-000000000007';
const relationSchemaId = '00000000-0000-0000-0000-000000000030';
const relationId = '00000000-0000-0000-0009-000000000001';
const relationInEntityId = '00000000-0000-0000-0002-000000000001';
const relationOutEntityId = '00000000-0000-0000-0002-000000000002';

const integrationUrl = (baseUrl: string, path: string) =>
  `${baseUrl}/api/integrations/v1/default${path}`;

const settingsIntegrationSourceUrl = (baseUrl: string, source: string) =>
  `${baseUrl}/api/application/v1/default/config/integration-sources/${encodeURIComponent(source)}`;

const startIntegrationRun = async (
  server: TestServer,
  authorization: string,
  source: string,
  externalRunId: string,
  scopeKey?: string | null
) => {
  const existing = await server.db.integrationSync.getSource(seedIds.workspace.default, source);
  const now = new Date();
  await server.db.integrationSync.upsertSource({
    id: existing?.id ?? randomUUID(),
    workspace: seedIds.workspace.default,
    source_key: source,
    display_name: source,
    type: 'e2e',
    owner: null,
    status: 'active',
    created_at: existing?.created_at ?? now,
    updated_at: now
  });
  const sourcePath = `/sync-sources/${encodeURIComponent(source)}`;
  const start = await fetch(integrationUrl(server.baseUrl, `${sourcePath}/runs`), {
    method: 'POST',
    headers: { Authorization: authorization, 'content-type': 'application/json' },
    body: JSON.stringify({ externalRunId, scopeKey, coverage: 'partial' })
  });
  expect(start.status).toBe(200);
  return (await start.json()) as IntegrationSyncRun;
};

const mutationBody = (name: string) => ({
  _schemaId: schemaId,
  _name: name,
  _slug: name.toLowerCase().replaceAll(' ', '-'),
  _namespace: 'default',
  _description: '',
  _owner: null,
  _lifecycle: null,
  _targetLifecycle: null,
  _targetLifecycleDate: null,
  _tags: [],
  _links: []
});

const noChanges: IntegrationSyncCounts = {
  created: 0,
  updated: 0,
  unchanged: 0,
  failed: 0,
  warnings: 0
};

const finishIntegrationRun = async (
  server: TestServer,
  authorization: string,
  runId: string,
  body: Pick<IntegrationSyncRun, 'status' | 'coverage' | 'counts'> &
    Partial<Pick<IntegrationSyncRun, 'warnings' | 'failures'>>
) => {
  const response = await fetch(integrationUrl(server.baseUrl, `/sync-runs/${runId}`), {
    method: 'PATCH',
    headers: { Authorization: authorization, 'content-type': 'application/json' },
    body: JSON.stringify(body)
  });
  expect(response.status).toBe(200);
  return (await response.json()) as IntegrationSyncRun;
};

const submitIntegrationRecord = async (
  server: TestServer,
  authorization: string,
  run: IntegrationSyncRun,
  name: string
) => {
  const response = await fetch(
    integrationUrl(server.baseUrl, `/entities/byExternalKey/${run.sourceKey}/${name}`),
    {
      method: 'PUT',
      headers: { Authorization: authorization, 'content-type': 'application/json' },
      body: JSON.stringify({
        ...mutationBody(name),
        syncContext: { runId: run.id, scopeKey: run.scopeKey ?? undefined }
      })
    }
  );
  expect(response.status).toBe(200);
};

const getIntegrationDashboard = async (server: TestServer, authorization: string) => {
  const response = await fetch(integrationUrl(server.baseUrl, '/sync-control-center'), {
    headers: { Authorization: authorization }
  });
  expect(response.status).toBe(200);
  return (await response.json()) as {
    records: IntegrationManagedRecord[];
    runs: IntegrationSyncRun[];
    sources: IntegrationSource[];
  };
};

test.describe('integration entity surface', () => {
  test('exposes typed relation metadata, paginated reads, and CRUD', async ({ server, auth }) => {
    const now = new Date();
    await server.db.relation.createRelationSchema({
      id: relationSchemaId,
      workspace: seedIds.workspace.default,
      name: 'Integration Data Flow',
      description: '',
      in_schema_ids: ['00000000-0000-0000-0000-000000000002'],
      out_schema_ids: ['00000000-0000-0000-0000-000000000002'],
      fields: [{ id: 'protocol', name: 'Protocol', type: 'text', requirementLevel: 'optional' }],
      groups: [],
      shared_field_group_links: [],
      color: null,
      icon: null,
      created_at: now,
      updated_at: now
    });
    await server.db.relation.createRelation({
      id: relationId,
      workspace: seedIds.workspace.default,
      schema_id: relationSchemaId,
      in_entity_id: relationInEntityId,
      out_entity_id: relationOutEntityId,
      data: { protocol: 'https' },
      created_at: now,
      updated_at: now
    });

    const schemas = await fetch(integrationUrl(server.baseUrl, '/relation-schemas'), {
      headers: { Authorization: auth }
    });
    expect(schemas.status).toBe(200);
    expect(
      (await schemas.json()).some((schema: { id: string }) => schema.id === relationSchemaId)
    ).toBe(true);

    const page = await fetch(
      integrationUrl(server.baseUrl, `/relations?schemaId=${relationSchemaId}&limit=1&offset=0`),
      { headers: { Authorization: auth } }
    );
    expect(page.status).toBe(200);
    const pageBody = await page.json();
    expect(pageBody.total).toBeGreaterThan(0);
    expect(pageBody.items).toHaveLength(1);

    const entityRelations = await fetch(
      integrationUrl(server.baseUrl, `/data/${relationInEntityId}/typed-relations`),
      { headers: { Authorization: auth } }
    );
    expect(entityRelations.status).toBe(200);
    expect((await entityRelations.json()).outgoing).toEqual(
      expect.arrayContaining([expect.objectContaining({ _uid: relationId })])
    );

    const created = await fetch(integrationUrl(server.baseUrl, '/relations'), {
      method: 'POST',
      headers: { Authorization: auth, 'content-type': 'application/json' },
      body: JSON.stringify({
        _schemaId: relationSchemaId,
        _inEntityId: relationInEntityId,
        _outEntityId: relationOutEntityId,
        protocol: 'https'
      })
    });
    expect(created.status).toBe(200);
    const createdBody = await created.json();
    expect(createdBody.protocol).toBe('https');

    const updated = await fetch(integrationUrl(server.baseUrl, `/relations/${createdBody._uid}`), {
      method: 'PUT',
      headers: { Authorization: auth, 'content-type': 'application/json' },
      body: JSON.stringify({ protocol: 'grpc' })
    });
    expect(updated.status).toBe(200);
    expect((await updated.json()).protocol).toBe('grpc');

    const deleted = await fetch(integrationUrl(server.baseUrl, `/relations/${createdBody._uid}`), {
      method: 'DELETE',
      headers: { Authorization: auth }
    });
    expect(deleted.status).toBe(200);
  });

  test('supports entity ID and external identity reads and writes', async ({ server, auth }) => {
    const byId = await fetch(integrationUrl(server.baseUrl, `/entities/${entityId}`), {
      headers: { Authorization: auth }
    });
    expect(byId.status).toBe(200);
    expect((await byId.json())._uid).toBe(entityId);

    const externalPath = '/entities/byExternalKey/e2e/integration-entity';
    const run = await startIntegrationRun(server, auth, 'e2e', `entity-surface-${randomUUID()}`);
    const sync = await fetch(integrationUrl(server.baseUrl, externalPath), {
      method: 'PUT',
      headers: { Authorization: auth, 'content-type': 'application/json' },
      body: JSON.stringify({
        ...mutationBody('Integration Entity'),
        syncContext: { runId: run.id }
      })
    });
    const syncText = await sync.text();
    expect(sync.status, syncText).toBe(200);
    expect(JSON.parse(syncText).status).toBe('created');

    const byExternalKey = await fetch(integrationUrl(server.baseUrl, externalPath), {
      headers: { Authorization: auth }
    });
    expect(byExternalKey.status).toBe(200);
    const syncedEntity = await byExternalKey.json();

    const update = await fetch(integrationUrl(server.baseUrl, `/entities/${syncedEntity._uid}`), {
      method: 'PUT',
      headers: { Authorization: auth, 'content-type': 'application/json' },
      body: JSON.stringify(mutationBody('Updated Integration Entity'))
    });
    expect(update.status).toBe(200);
    expect((await update.json())._name).toBe('Updated Integration Entity');
  });

  test('requires authentication and the external-update capability for mutation', async ({
    server,
    orpc
  }) => {
    const path = `/entities/${entityId}`;
    const anonymous = await fetch(integrationUrl(server.baseUrl, path), { method: 'PUT' });
    expect(anonymous.status).toBe(401);

    const token = await orpc.authProtected.apiTokens.create({
      body: {
        workspace: 'default',
        name: 'Integration read-only test',
        capabilities: ['ws.view', 'content.view']
      }
    });
    const readOnly = await fetch(integrationUrl(server.baseUrl, path), {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${token.token}`,
        'content-type': 'application/json'
      },
      body: JSON.stringify(mutationBody('Should be rejected'))
    });
    expect(readOnly.status).toBe(403);

    await orpc.authProtected.apiTokens.revoke({ params: { id: token.id } });
  });

  test('records source runs and protects missing detection from partial scans', async ({
    server,
    auth
  }) => {
    const source = 'e2e-control-center';
    const sourcePath = `/sync-sources/${source}`;
    const legacyRegistration = await fetch(integrationUrl(server.baseUrl, sourcePath), {
      method: 'PUT',
      headers: { Authorization: auth, 'content-type': 'application/json' },
      body: JSON.stringify({ displayName: source, type: 'test', status: 'active' })
    });
    expect(legacyRegistration.status).not.toBe(200);
    const configure = await fetch(settingsIntegrationSourceUrl(server.baseUrl, source), {
      method: 'PUT',
      headers: { Authorization: auth, 'content-type': 'application/json' },
      body: JSON.stringify({ displayName: 'E2E control center', type: 'test', status: 'active' })
    });
    expect(configure.status).toBe(200);

    const manualDegraded = await fetch(settingsIntegrationSourceUrl(server.baseUrl, source), {
      method: 'PUT',
      headers: { Authorization: auth, 'content-type': 'application/json' },
      body: JSON.stringify({ displayName: 'E2E control center', type: 'test', status: 'degraded' })
    });
    expect(manualDegraded.status).not.toBe(200);

    const paused = await fetch(settingsIntegrationSourceUrl(server.baseUrl, source), {
      method: 'PUT',
      headers: { Authorization: auth, 'content-type': 'application/json' },
      body: JSON.stringify({ displayName: 'E2E control center', type: 'test', status: 'paused' })
    });
    expect(paused.status).toBe(200);
    const blockedStart = await fetch(integrationUrl(server.baseUrl, `${sourcePath}/runs`), {
      method: 'POST',
      headers: { Authorization: auth, 'content-type': 'application/json' },
      body: JSON.stringify({ externalRunId: 'e2e-paused-run', coverage: 'partial' })
    });
    expect(blockedStart.status).not.toBe(200);

    const reactivated = await fetch(settingsIntegrationSourceUrl(server.baseUrl, source), {
      method: 'PUT',
      headers: { Authorization: auth, 'content-type': 'application/json' },
      body: JSON.stringify({ displayName: 'E2E control center', type: 'test', status: 'active' })
    });
    expect(reactivated.status).toBe(200);

    const start = await fetch(integrationUrl(server.baseUrl, `${sourcePath}/runs`), {
      method: 'POST',
      headers: { Authorization: auth, 'content-type': 'application/json' },
      body: JSON.stringify({
        externalRunId: 'e2e-run-1',
        scopeKey: 'default',
        coverage: 'partial'
      })
    });
    expect(start.status).toBe(200);
    const run = await start.json();

    const repeatedStart = await fetch(integrationUrl(server.baseUrl, `${sourcePath}/runs`), {
      method: 'POST',
      headers: { Authorization: auth, 'content-type': 'application/json' },
      body: JSON.stringify({
        externalRunId: 'e2e-run-1',
        scopeKey: 'default',
        coverage: 'partial'
      })
    });
    expect(repeatedStart.status).toBe(200);
    expect((await repeatedStart.json()).id).toBe(run.id);

    const sync = await fetch(
      integrationUrl(server.baseUrl, '/entities/byExternalKey/e2e-control-center/e2e-record'),
      {
        method: 'PUT',
        headers: { Authorization: auth, 'content-type': 'application/json' },
        body: JSON.stringify({
          ...mutationBody('E2E managed record'),
          syncContext: { runId: run.id, scopeKey: 'default' }
        })
      }
    );
    expect(sync.status).toBe(200);

    const finish = await fetch(integrationUrl(server.baseUrl, `/sync-runs/${run.id}`), {
      method: 'PATCH',
      headers: { Authorization: auth, 'content-type': 'application/json' },
      body: JSON.stringify({
        status: 'succeeded',
        coverage: 'partial',
        counts: { created: 1, updated: 0, unchanged: 0, failed: 0, warnings: 0 }
      })
    });
    expect(finish.status).toBe(200);

    const managedRecord = (
      await server.db.integrationSync.listManagedRecords(seedIds.workspace.default)
    ).find(record => record.source_key === source && record.external_key === 'e2e-record');
    expect(managedRecord).toBeDefined();
    await server.db.integrationSync.setManagedRecordState(
      seedIds.workspace.default,
      managedRecord!.id,
      'orphaned'
    );
    const relink = await fetch(
      integrationUrl(server.baseUrl, `/sync-records/${managedRecord!.id}/relink`),
      {
        method: 'POST',
        headers: { Authorization: auth, 'content-type': 'application/json' },
        body: JSON.stringify({ recordId: entityId, confirm: true })
      }
    );
    expect(relink.status).toBe(200);
    expect(
      (await server.db.externalIdentity.find(seedIds.workspace.default, source, 'e2e-record'))
        ?.record_id
    ).toBe(entityId);

    const sourceRow = await server.db.integrationSync.getSource(seedIds.workspace.default, source);
    expect(sourceRow).toBeDefined();
    const stopManagedId = randomUUID();
    const stopManagedExternalKey = 'e2e-stop-managed';
    const now = new Date();
    await server.db.integrationSync.upsertManagedRecord({
      id: stopManagedId,
      workspace: seedIds.workspace.default,
      source_id: sourceRow!.id,
      source_key: source,
      record_type: 'entity',
      external_key: stopManagedExternalKey,
      record_id: entityId,
      scope_key: null,
      last_seen_at: now,
      last_seen_run_id: run.id,
      updated_at: now
    });
    await server.db.externalIdentity.upsert({
      workspace: seedIds.workspace.default,
      source,
      external_key: stopManagedExternalKey,
      record_id: entityId
    });
    await server.db.integrationSync.setManagedRecordState(
      seedIds.workspace.default,
      stopManagedId,
      'orphaned'
    );
    const stopManaging = await fetch(
      integrationUrl(server.baseUrl, `/sync-records/${stopManagedId}/stop-managing`),
      {
        method: 'POST',
        headers: { Authorization: auth, 'content-type': 'application/json' },
        body: JSON.stringify({ confirm: true })
      }
    );
    expect(stopManaging.status).toBe(200);
    expect(
      await server.db.integrationSync.getManagedRecord(seedIds.workspace.default, stopManagedId)
    ).toBeNull();
    expect(
      await server.db.externalIdentity.find(
        seedIds.workspace.default,
        source,
        stopManagedExternalKey
      )
    ).toBeNull();
    expect(await server.db.catalog.getEntity(seedIds.workspace.default, entityId)).not.toBeNull();

    const dashboard = await fetch(integrationUrl(server.baseUrl, '/sync-control-center'), {
      headers: { Authorization: auth }
    });
    expect(dashboard.status).toBe(200);
    const dashboardBody = await dashboard.json();
    expect(dashboardBody.sources).toEqual(
      expect.arrayContaining([expect.objectContaining({ sourceKey: source })])
    );
    expect(dashboardBody.runs).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: run.id, coverage: 'partial' })])
    );
    expect(dashboardBody.records).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ externalKey: 'e2e-record', state: 'active' }),
        expect.objectContaining({ state: 'missing' })
      ])
    );
  });

  test.for([{ scopeKey: 'catalog' }, { scopeKey: null }])(
    'preserves newer sightings when an older run finishes in scope $scopeKey',
    async ({ scopeKey }, { server, auth }) => {
      const source = `e2e-out-of-order-${scopeKey ?? 'unscoped'}`;
      const otherScope = await startIntegrationRun(
        server,
        auth,
        source,
        'other-scope',
        scopeKey === null ? 'catalog' : null
      );
      await submitIntegrationRecord(server, auth, otherScope, `${source}-other-scope`);
      const prior = await startIntegrationRun(server, auth, source, 'prior', scopeKey);
      await vi.waitFor(() => expect(Date.now()).toBeGreaterThan(Date.parse(prior.startedAt)));
      const older = await startIntegrationRun(server, auth, source, 'older', scopeKey);

      // The prior run submits after the older run starts, but represents an earlier scan.
      await submitIntegrationRecord(server, auth, prior, `${source}-omitted`);
      await submitIntegrationRecord(server, auth, older, `${source}-seen-in-older`);
      const newer = await startIntegrationRun(server, auth, source, 'newer', scopeKey);
      await submitIntegrationRecord(server, auth, newer, `${source}-seen-in-newer`);
      await finishIntegrationRun(server, auth, newer.id, {
        status: 'succeeded',
        coverage: 'partial',
        counts: { ...noChanges, created: 1 }
      });

      const recordsForSource = async () => {
        const { records } = await getIntegrationDashboard(server, auth);
        return Object.fromEntries(
          records
            .filter(record => record.sourceKey === source)
            .map(record => [record.externalKey, record])
        );
      };
      const before = await recordsForSource();
      await finishIntegrationRun(server, auth, older.id, {
        status: 'succeeded',
        coverage: 'complete',
        counts: { ...noChanges, created: 1 }
      });
      expect(await recordsForSource()).toEqual({
        [`${source}-other-scope`]: before[`${source}-other-scope`],
        [`${source}-omitted`]: expect.objectContaining({
          state: 'missing',
          lastSeenRunId: prior.id
        }),
        [`${source}-seen-in-older`]: before[`${source}-seen-in-older`],
        [`${source}-seen-in-newer`]: before[`${source}-seen-in-newer`]
      });
      expect(before[`${source}-seen-in-newer`]).toMatchObject({
        state: 'active',
        lastSeenRunId: newer.id
      });
    }
  );

  test('replays finalization without changing the saved result or dashboard', async ({
    server,
    auth
  }) => {
    const source = 'e2e-finish-replay';
    const earlier = await startIntegrationRun(server, auth, source, 'earlier');
    await vi.waitFor(() => expect(Date.now()).toBeGreaterThan(Date.parse(earlier.startedAt)));
    const original = await startIntegrationRun(server, auth, source, 'original');
    const finished = await finishIntegrationRun(server, auth, original.id, {
      status: 'succeeded',
      coverage: 'complete',
      counts: { ...noChanges, warnings: 1 },
      warnings: ['Original warning']
    });

    await submitIntegrationRecord(server, auth, earlier, 'e2e-replay-earlier-record');
    const newer = await startIntegrationRun(server, auth, source, 'newer');
    await submitIntegrationRecord(server, auth, newer, 'e2e-replay-newer-record');
    const before = await getIntegrationDashboard(server, auth);

    expect(
      await finishIntegrationRun(server, auth, original.id, {
        status: 'succeeded',
        coverage: 'complete',
        counts: noChanges
      })
    ).toEqual(finished);
    expect(
      await finishIntegrationRun(server, auth, original.id, {
        status: 'failed',
        coverage: 'partial',
        counts: { ...noChanges, failed: 1 },
        failures: ['Conflicting retry']
      })
    ).toEqual(finished);
    expect(await getIntegrationDashboard(server, auth)).toEqual(before);
  });

  test('concurrent finalizations return the same committed result', async ({ server, auth }) => {
    const source = 'e2e-concurrent-finish';
    const run = await startIntegrationRun(server, auth, source, 'concurrent');
    const [success, failure] = await Promise.all([
      finishIntegrationRun(server, auth, run.id, {
        status: 'succeeded',
        coverage: 'complete',
        counts: noChanges
      }),
      finishIntegrationRun(server, auth, run.id, {
        status: 'failed',
        coverage: 'partial',
        counts: { ...noChanges, failed: 1 }
      })
    ]);

    expect(success).toEqual(failure);
    const { runs, sources } = await getIntegrationDashboard(server, auth);
    expect(runs.find(candidate => candidate.id === run.id)).toEqual(success);
    expect(sources.find(candidate => candidate.sourceKey === source)).toMatchObject(
      success.status === 'succeeded'
        ? { status: 'active', lastSuccessAt: success.endedAt }
        : { status: 'degraded', lastSuccessAt: null }
    );
  });

  test.for(['failed', 'cancelled'] as const)(
    'preserves the last successful run timestamp after a %s run',
    async (unsuccessfulStatus, { server, auth }) => {
      const sourceKey = `e2e-last-success-${unsuccessfulStatus}`;
      const headers = { Authorization: auth, 'content-type': 'application/json' };
      const configure = await fetch(settingsIntegrationSourceUrl(server.baseUrl, sourceKey), {
        method: 'PUT',
        headers,
        body: JSON.stringify({ displayName: sourceKey, type: 'test', status: 'active' })
      });
      expect(configure.status).toBe(200);

      const finishRun = async (
        externalRunId: string,
        status: 'succeeded' | 'failed' | 'cancelled'
      ) => {
        const start = await fetch(
          integrationUrl(server.baseUrl, `/sync-sources/${sourceKey}/runs`),
          {
            method: 'POST',
            headers,
            body: JSON.stringify({ externalRunId, coverage: 'complete' })
          }
        );
        expect(start.status).toBe(200);
        const { id } = (await start.json()) as IntegrationSyncRun;
        const finish = await fetch(integrationUrl(server.baseUrl, `/sync-runs/${id}`), {
          method: 'PATCH',
          headers,
          body: JSON.stringify({
            status,
            counts: { created: 0, updated: 0, unchanged: 0, failed: 0, warnings: 0 }
          })
        });
        expect(finish.status).toBe(200);
        const run = (await finish.json()) as IntegrationSyncRun;
        expect(run.status).toBe(status);
        return run;
      };

      const getSource = async () => {
        const dashboard = await fetch(integrationUrl(server.baseUrl, '/sync-control-center'), {
          headers
        });
        expect(dashboard.status).toBe(200);
        const { sources } = (await dashboard.json()) as { sources: IntegrationSource[] };
        return sources.find(source => source.sourceKey === sourceKey);
      };

      await finishRun('before-success', unsuccessfulStatus);
      expect(await getSource()).toMatchObject({ status: 'degraded', lastSuccessAt: null });

      const { endedAt } = await finishRun('success', 'succeeded');
      expect(endedAt).toEqual(expect.any(String));
      expect(await getSource()).toMatchObject({ status: 'active', lastSuccessAt: endedAt });

      await finishRun('after-success', unsuccessfulStatus);
      expect(await getSource()).toMatchObject({ status: 'degraded', lastSuccessAt: endedAt });
    }
  );

  test('orphaned records from catalog deletion can be relinked by public ID or unmanaged', async ({
    server,
    auth,
    orpc
  }) => {
    const source = 'e2e-catalog-deletion';
    const workspace = seedIds.workspace.default;
    const headers = { Authorization: auth, 'content-type': 'application/json' };
    const run = await startIntegrationRun(server, auth, source, 'catalog-deletion-initial');
    const dashboard = async () => {
      const response = await fetch(integrationUrl(server.baseUrl, '/sync-control-center'), {
        headers
      });
      expect(response.status).toBe(200);
      const { records } = (await response.json()) as { records: IntegrationManagedRecord[] };
      return records.filter(record => record.sourceKey === source);
    };

    for (const action of ['relink', 'stop-managing']) {
      const response = await fetch(
        integrationUrl(server.baseUrl, `/entities/byExternalKey/${source}/${action}`),
        {
          method: 'PUT',
          headers,
          body: JSON.stringify({
            ...mutationBody(`Managed deletion ${action}`),
            syncContext: { runId: run.id }
          })
        }
      );
      expect(response.status).toBe(200);
    }

    const [relinkRecord, stopRecord] = (await dashboard()).sort((a, b) =>
      a.externalKey.localeCompare(b.externalKey)
    );
    expect(relinkRecord).toMatchObject({ externalKey: 'relink', state: 'active' });
    expect(stopRecord).toMatchObject({ externalKey: 'stop-managing', state: 'active' });

    for (const record of [relinkRecord!, stopRecord!]) {
      const result = await orpc.entities.remove({
        params: { workspace: 'default', id: record.recordId! }
      });
      expect(result.success).toBe(true);
    }

    const nextRun = await startIntegrationRun(server, auth, source, 'catalog-deletion-complete');
    const complete = await fetch(integrationUrl(server.baseUrl, `/sync-runs/${nextRun.id}`), {
      method: 'PATCH',
      headers,
      body: JSON.stringify({
        status: 'succeeded',
        coverage: 'complete',
        counts: { created: 0, updated: 0, unchanged: 0, failed: 0, warnings: 0 }
      })
    });
    expect(complete.status).toBe(200);
    expect(await dashboard()).toEqual(
      expect.arrayContaining(
        [relinkRecord!, stopRecord!].map(({ updatedAt: _, ...record }) =>
          expect.objectContaining({ ...record, state: 'orphaned' })
        )
      )
    );

    expect(entityPublicId).not.toBe(entityId);
    const relink = await fetch(
      integrationUrl(server.baseUrl, `/sync-records/${relinkRecord!.id}/relink`),
      { method: 'POST', headers, body: JSON.stringify({ recordId: entityPublicId, confirm: true }) }
    );
    expect(relink.status).toBe(200);
    expect(await relink.json()).toMatchObject({ recordId: entityId, state: 'active' });
    expect(await server.db.externalIdentity.find(workspace, source, 'relink')).toMatchObject({
      record_id: entityId
    });
    const auditEntries = await orpc.audit.list({
      params: { workspace: 'default' },
      query: { entityType: 'automation_note', entityId: relinkRecord!.id, operation: 'update' }
    });
    expect(auditEntries).toMatchObject([
      { changes: { new: { record_id: entityId, state: 'active' } } }
    ]);

    const stopManaging = await fetch(
      integrationUrl(server.baseUrl, `/sync-records/${stopRecord!.id}/stop-managing`),
      { method: 'POST', headers, body: JSON.stringify({ confirm: true }) }
    );
    expect(stopManaging.status).toBe(200);
    expect(await dashboard()).toMatchObject([
      { id: relinkRecord!.id, recordId: entityId, state: 'active' }
    ]);
    expect(await server.db.externalIdentity.find(workspace, source, 'stop-managing')).toBeNull();
  });

  test('enforces restricted field writes and hides restricted data from sync status', async ({
    server,
    orpc
  }) => {
    const workspace = seedIds.workspace.default;
    const schemaId = randomUUID();
    const entityId = randomUUID();
    const source = 'issue-2608';
    const externalKey = 'restricted-sync-entity';
    const now = new Date();

    await server.db.catalog.createSchema({
      id: schemaId,
      workspace,
      name: 'Restricted sync test',
      description: '',
      fields: [
        { id: 'visible', name: 'Visible', type: 'text', requirementLevel: null },
        {
          id: 'secret',
          name: 'Secret',
          type: 'text',
          requirementLevel: null,
          groupId: 'restricted'
        }
      ],
      groups: [
        {
          id: 'restricted',
          name: 'Restricted',
          accessControl: { teamIds: [seedIds.teams.security] }
        }
      ],
      templates: [],
      shared_field_group_links: [],
      color: null,
      icon: null,
      default_owner: null,
      key_prefix: 'R2608',
      created_at: now,
      updated_at: now
    });
    await server.db.workspace.registerPublicIdPrefix('R2608', 'schema', schemaId, now);
    await server.db.catalog.createEntity({
      id: entityId,
      workspace,
      public_id: 'R2608-001',
      slug: 'restricted-sync-entity',
      namespace: 'default',
      name: 'Restricted Sync Entity',
      description: '',
      owner: null,
      lifecycle: null,
      target_lifecycle: null,
      target_lifecycle_date: null,
      tags: [],
      links: [],
      schema_id: schemaId,
      data: { visible: 'public', secret: 'private' },
      project_id: null,
      created_at: now,
      updated_at: now,
      completeness: 0
    });
    await server.db.externalIdentity.create({
      workspace,
      source,
      external_key: externalKey,
      record_id: entityId
    });

    const token = await orpc.authProtected.apiTokens.create({
      body: {
        workspace: 'default',
        name: 'Restricted sync regression',
        capabilities: ['ws.view', 'content.view', 'ent.edit', 'ent.external_update']
      }
    });
    const url = integrationUrl(server.baseUrl, `/entities/byExternalKey/${source}/${externalKey}`);
    const run = await startIntegrationRun(
      server,
      `Bearer ${token.token}`,
      source,
      `restricted-${randomUUID()}`
    );
    const base = mutationBody('Restricted Sync Entity');

    const rejected = await fetch(url, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${token.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        ...base,
        _schemaId: schemaId,
        visible: 'public',
        secret: 'changed',
        syncContext: { runId: run.id }
      })
    });
    expect(rejected.status).toBe(403);

    const unchanged = await fetch(url, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${token.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        ...base,
        _schemaId: schemaId,
        visible: 'public',
        syncContext: { runId: run.id }
      })
    });
    expect(unchanged.status).toBe(200);
    expect((await unchanged.json()).status).toBe('unchanged');

    const stored = await server.db.catalog.getEntity(workspace, entityId);
    expect(stored?.data).toEqual({ visible: 'public', secret: 'private' });

    await orpc.authProtected.apiTokens.revoke({ params: { id: token.id } });
  });
});
