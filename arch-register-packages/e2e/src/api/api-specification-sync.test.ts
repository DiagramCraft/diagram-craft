import type {
  ApiSpecificationSyncBody,
  ApiSpecificationSyncResult
} from '@arch-register/api-types/apiSpecificationSyncContract';
import type {
  IntegrationManagedRecord,
  IntegrationSyncCounts
} from '@arch-register/api-types/integrationSyncContract';
import { createApiTest, expect } from '../helpers/fixtures';
import { seedIds } from '../helpers/seedHelper';

const test = createApiTest({
  afterSeed: async server => {
    const now = new Date();
    await server.db.catalog.createSchema({
      id: '00000000-0000-0000-0000-e2e000000111',
      workspace: seedIds.workspace.default,
      name: 'Integration API',
      description: '',
      fields: [
        { id: 'api_type', name: 'API type', type: 'text' },
        { id: 'api_version', name: 'API version', type: 'text' }
      ],
      templates: [],
      groups: [],
      shared_field_group_links: [],
      validation_rules: [],
      color: null,
      icon: null,
      default_owner: null,
      key_prefix: 'IAS',
      created_at: now,
      updated_at: now
    });
    await server.db.workspace.registerPublicIdPrefix(
      'IAS',
      'schema',
      '00000000-0000-0000-0000-e2e000000111',
      now
    );
    await server.db.workspace.upsertWorkspaceCapabilityConfiguration({
      id: '00000000-0000-0000-0000-c00000000111',
      workspace: seedIds.workspace.default,
      type: 'api-specification',
      bindings: {
        api: { target: { kind: 'entity_schema', id: '00000000-0000-0000-0000-e2e000000111' } }
      },
      created_at: now,
      updated_at: now
    });
  }
});

test('atomically syncs API entities and provider-scoped specification sources', async ({
  server,
  auth,
  orpc
}) => {
  const source = 'backstage-github-example';
  const externalKey = 'default/api/integration-api';
  const sourceKey =
    'github:example/catalog:catalog-info.yaml:default/api/integration-api:spec.definition';
  const integrationUrl = `${server.baseUrl}/api/integrations/v1/default`;
  const headers = { Authorization: auth, 'content-type': 'application/json' };
  const entity = { _schemaId: '00000000-0000-0000-0000-e2e000000111', _name: 'Integration API' };
  const configure = await fetch(
    `${server.baseUrl}/api/application/v1/default/config/integration-sources/${encodeURIComponent(source)}`,
    {
      method: 'PUT',
      headers,
      body: JSON.stringify({ displayName: source, type: 'e2e', status: 'active' })
    }
  );
  expect(configure.status).toBe(200);
  const startRun = async (externalRunId: string) => {
    const response = await fetch(
      `${integrationUrl}/sync-sources/${encodeURIComponent(source)}/runs`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({ externalRunId, scopeKey: 'e2e', coverage: 'partial' })
      }
    );
    expect(response.status).toBe(200);
    const run = (await response.json()) as { id: string };
    return run.id;
  };
  const finishRun = async (
    runId: string,
    counts: Pick<IntegrationSyncCounts, 'created' | 'updated' | 'unchanged'>
  ) => {
    const response = await fetch(`${integrationUrl}/sync-runs/${runId}`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({
        status: 'succeeded',
        counts: { ...counts, failed: 0, warnings: 0 }
      })
    });
    expect(response.status).toBe(200);
  };
  const endpoint = `${integrationUrl}/api-specifications/byExternalKey/${encodeURIComponent(source)}/${encodeURIComponent(externalKey)}`;
  const document = (version: string) => `openapi: 3.0.0
info:
  title: Integration API
  version: ${version}
paths:
  /health:
    get:
      operationId: health
      responses:
        '200':
          description: ok
`;
  const sync = async (runId: string, specification?: ApiSpecificationSyncBody['source']) => {
    const response = await fetch(endpoint, {
      method: 'PUT',
      headers,
      body: JSON.stringify({
        entity,
        source: specification,
        syncContext: { runId, scopeKey: 'e2e' }
      })
    });
    if (response.status !== 200) {
      throw new Error(
        `API specification sync returned ${response.status}: ${await response.text()}`
      );
    }
    return (await response.json()) as ApiSpecificationSyncResult;
  };
  const present = (content: string): ApiSpecificationSyncBody['source'] => ({
    state: 'present',
    source: {
      kind: 'document',
      sourceKey,
      location: 'https://github.com/example/catalog/blob/main/openapi.yaml',
      mediaType: 'application/yaml',
      content
    }
  });
  const readManagedRecords = async () => {
    const response = await fetch(`${integrationUrl}/sync-control-center`, { headers });
    expect(response.status).toBe(200);
    const { records } = (await response.json()) as { records: IntegrationManagedRecord[] };
    return records.filter(record => record.sourceKey === source);
  };

  const initialRun = await startRun('api-spec-sync-e2e');
  const first = await sync(initialRun, present(document('1.0.0')));
  const repeated = await sync(initialRun, present(document('1.0.0')));
  const changed = await sync(initialRun, present(document('2.0.0')));
  const urlSourceKey =
    'github:example/catalog:catalog-info.yaml:default/api/integration-api:remote';
  const url = await sync(initialRun, {
    state: 'present',
    source: {
      kind: 'url',
      sourceKey: urlSourceKey,
      location: 'https://example.test/openapi.yaml',
      refreshPolicy: { mode: 'manual' }
    }
  });
  const refreshResponse = await fetch(`${endpoint}/refresh`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ sourceKey: urlSourceKey })
  });
  expect(refreshResponse.status).toBe(200);
  const refresh = (await refreshResponse.json()) as { status: string; artifact: { id: string } };
  await finishRun(initialRun, { created: 1, updated: 2, unchanged: 1 });
  expect(first).toMatchObject({
    status: 'created',
    sourceStatus: 'created',
    artifact: { sourceKey },
    revision: { id: expect.any(String) }
  });
  expect(repeated).toMatchObject({
    status: 'unchanged',
    sourceStatus: 'unchanged',
    revision: { id: first.revision?.id }
  });
  expect(changed).toMatchObject({
    sourceStatus: 'updated'
  });
  expect(changed.revision?.id).not.toBe(first.revision?.id);
  expect(url).toMatchObject({ sourceStatus: 'queued', jobRunId: expect.any(String) });
  expect(refresh).toMatchObject({ status: 'deduplicated', artifact: { id: url.artifact?.id } });

  const readSpecificationRecord = async () => {
    const records = (await readManagedRecords()).filter(
      record => record.recordType === 'artifact' && record.externalKey === sourceKey
    );
    expect(records).toHaveLength(1);
    return records[0]!;
  };
  const tracked = await readSpecificationRecord();
  expect(tracked).toMatchObject({
    state: 'active',
    recordId: changed.artifact?.id,
    lastSeenRunId: initialRun,
    lastSeenAt: expect.any(String)
  });

  const missingRun = await startRun('api-spec-missing-e2e');
  const missing = await sync(missingRun, { state: 'missing', sourceKey });
  expect(missing).toMatchObject({
    sourceStatus: 'missing',
    artifact: {
      id: changed.artifact?.id,
      status: 'stale',
      currentRevisionId: changed.revision?.id
    },
    revision: null
  });
  const expectedMissing = {
    id: tracked.id,
    state: 'missing',
    recordId: tracked.recordId,
    lastSeenAt: tracked.lastSeenAt,
    lastSeenRunId: initialRun
  };
  expect(await readSpecificationRecord()).toMatchObject(expectedMissing);
  await sync(missingRun, { state: 'missing', sourceKey });
  const unknownSource = await sync(missingRun, { state: 'missing', sourceKey: 'never-synced' });
  expect(unknownSource).toMatchObject({ sourceStatus: 'missing', artifact: null });
  await sync(missingRun);
  await finishRun(missingRun, { created: 0, updated: 0, unchanged: 4 });

  expect(await readSpecificationRecord()).toMatchObject(expectedMissing);
  const records = await readManagedRecords();
  expect(records).toHaveLength(3);
  expect(records).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        recordType: 'entity',
        externalKey,
        state: 'active',
        lastSeenRunId: missingRun
      }),
      expect.objectContaining({
        recordType: 'artifact',
        externalKey: urlSourceKey,
        state: 'active'
      })
    ])
  );

  const restoredRun = await startRun('api-spec-restored-e2e');
  const restored = await sync(restoredRun, present(document('2.0.0')));
  expect(restored).toMatchObject({
    sourceStatus: 'unchanged',
    artifact: { id: changed.artifact?.id, status: 'current' },
    revision: { id: changed.revision?.id }
  });
  expect(await readSpecificationRecord()).toMatchObject({
    id: tracked.id,
    state: 'active',
    recordId: tracked.recordId,
    lastSeenRunId: restoredRun
  });
  const revisions = await orpc.artifacts.listApiSpecificationRevisions({
    params: {
      workspace: 'default',
      entityId: restored.entity._uid,
      artifactId: restored.artifact!.id
    }
  });
  expect(revisions).toHaveLength(2);
  await finishRun(restoredRun, { created: 0, updated: 0, unchanged: 1 });
});
