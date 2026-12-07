import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TechnologyEolMapping } from '@arch-register/api-types/jobsContract';
import type { DatabaseAdapter } from '../../db/database';
import {
  createFixtureEntity,
  createFixtureSchema,
  createFixtureWorkspace
} from '../../db/testSupport/fixtures';
import { provisionSqliteDatabase } from '../../db/testSupport/provisionDatabase';
import type { EntityDbResult, SchemaDbResult } from '../catalog/db/catalogDatabase';
import { createTechnologyEolJobHandler } from './technologyEolJob';
import { RetryableJobError } from './jobRetry';

const schema: SchemaDbResult = {
  id: 'schema-1',
  workspace: 'workspace-1',
  name: 'Technology Release',
  description: '',
  key_prefix: 'TEC',
  fields: [
    { id: 'provider', name: 'Provider', type: 'text' as const },
    { id: 'cycle', name: 'Cycle', type: 'text' as const },
    { id: 'latest', name: 'Latest', type: 'text' as const, external_kind: 'integration' as const },
    {
      id: 'released',
      name: 'Released',
      type: 'date' as const,
      external_kind: 'integration' as const
    },
    { id: 'eol', name: 'EOL', type: 'date' as const, external_kind: 'integration' as const }
  ],
  templates: [],
  color: null,
  icon: null,
  default_owner: null,
  created_at: new Date('2026-01-01T00:00:00.000Z'),
  updated_at: new Date('2026-01-01T00:00:00.000Z')
};

const mapping: TechnologyEolMapping = {
  productFieldId: 'provider',
  cycleFieldId: 'cycle',
  latestVersionFieldId: 'latest',
  releaseDateFieldId: 'released',
  supportUntilFieldId: null,
  securityUntilFieldId: null,
  eolDateFieldId: 'eol',
  sourceUrlFieldId: null,
  synchronizedAtFieldId: null
};

const entity: EntityDbResult = {
  id: 'entity-1',
  workspace: 'workspace-1',
  public_id: 'TEC-1',
  slug: 'nodejs-20',
  namespace: 'default',
  name: 'Node.js 20',
  description: '',
  owner: null,
  lifecycle: null,
  target_lifecycle: null,
  target_lifecycle_date: null,
  tags: [],
  links: [],
  schema_id: schema.id,
  data: { provider: 'nodejs', cycle: '20' },
  generated_metadata: {},
  project_id: null,
  created_at: new Date('2026-01-01T00:00:00.000Z'),
  updated_at: new Date('2026-01-01T00:00:00.000Z'),
  version: 1,
  approval_policy_override: null,
  owner_name: null,
  lifecycle_label: null,
  target_lifecycle_label: null,
  schema_name: schema.name,
  completeness: 0
};

afterEach(() => vi.unstubAllGlobals());

const releaseResponse = (result: unknown = undefined, status = 200, headers = {}) =>
  new Response(
    JSON.stringify({
      result:
        result === undefined
          ? {
              name: '20',
              releaseDate: '2023-04-18',
              latest: { name: '20.20.2' },
              eoasFrom: '2024-10-22',
              eolFrom: '2026-04-30'
            }
          : result
    }),
    { status, headers: { 'content-type': 'application/json', ...headers } }
  );

/** In-memory catalog double with version-checked writes. `beforeWrite` simulates concurrent edits. */
const createDb = (
  initial: EntityDbResult = entity,
  options: {
    beforeWrite?: (state: { entity: EntityDbResult }) => void;
    schema?: SchemaDbResult;
  } = {}
) => {
  const state = { entity: initial };
  let hook = options.beforeWrite;
  const updateEntityIfVersion = vi.fn(async (_ws, _id, input, expectedVersion: number) => {
    const pending = hook;
    hook = undefined;
    pending?.(state);
    if (state.entity.version !== expectedVersion) return null;
    state.entity = { ...state.entity, ...input, version: (state.entity.version ?? 1) + 1 };
    return state.entity;
  });
  const getEntity = vi.fn(async () => state.entity);
  const db = {
    core: { isTransaction: true },
    catalog: {
      getSchema: vi.fn(async () => options.schema ?? schema),
      listEntitiesPaginated: vi.fn().mockResolvedValueOnce([initial]).mockResolvedValueOnce([]),
      getEntity,
      updateEntityIfVersion,
      createEntityVersion: vi.fn(),
      pruneAutosaveVersions: vi.fn()
    },
    audit: { createAuditLog: vi.fn(async input => ({ id: 'audit-1', ...input })) },
    watch: { createNotificationsFromAudit: vi.fn() }
  } as unknown as DatabaseAdapter;
  return { db, current: () => state.entity, updateEntityIfVersion, getEntity };
};

const run = (
  db: DatabaseAdapter,
  jobMapping: TechnologyEolMapping = mapping,
  signal = new AbortController().signal
) =>
  createTechnologyEolJobHandler(db)({
    jobId: 'run-1',
    workspace: 'workspace-1',
    payload: { schemaId: schema.id, mapping: jobMapping },
    signal
  });

describe('technology EOL job', () => {
  it('records recalculated derived fields in the synced entity version', async () => {
    const { db, teardown } = await provisionSqliteDatabase();
    try {
      const workspace = await createFixtureWorkspace(db);
      const schemaId = await createFixtureSchema(db, workspace, {
        fields: [
          ...schema.fields,
          {
            id: 'latest_copy',
            name: 'Latest version copy',
            type: 'derived',
            requirementLevel: 'optional',
            expression: 'entity.latest',
            resultType: 'text'
          },
          {
            id: 'display_name',
            name: 'Display name',
            type: 'derived',
            requirementLevel: 'optional',
            expression: 'entity.metadata.name',
            resultType: 'text'
          }
        ]
      });
      const initial = await createFixtureEntity(db, workspace, schemaId, {
        name: entity.name,
        data: {
          ...entity.data,
          latest: '20.1.0',
          latest_copy: '20.1.0',
          display_name: entity.name
        }
      });
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => releaseResponse())
      );
      const handler = createTechnologyEolJobHandler(db);
      const context = {
        jobId: 'run-1',
        workspace,
        payload: { schemaId, mapping },
        signal: new AbortController().signal
      };

      expect(await handler(context)).toEqual({ processed: 1, updated: 1, failed: 0, skipped: 0 });

      const live = await db.catalog.getEntity(workspace, initial.id);
      const version = (initial.version ?? 1) + 1;
      expect(live).toMatchObject({
        version,
        data: { latest: '20.20.2', latest_copy: '20.20.2', display_name: entity.name }
      });
      const versions = await db.catalog.listEntityVersions(workspace, initial.id);
      expect(versions).toHaveLength(1);
      expect(versions[0]).toMatchObject({
        version_number: version,
        kind: 'autosave',
        state: { version }
      });
      expect(versions[0]?.state['data']).toEqual(live?.data);

      const auditFilter = { entityId: initial.id, entityType: 'entity', operation: 'update' };
      const audits = await db.audit.listAuditLogs(workspace, auditFilter);
      expect(audits).toHaveLength(1);
      expect(audits[0]?.metadata).toMatchObject({ requestId: context.jobId, status: 'success' });

      expect(await handler(context)).toEqual({ processed: 1, updated: 0, failed: 0, skipped: 0 });
      expect(await db.catalog.listEntityVersions(workspace, initial.id)).toEqual(versions);
      expect(await db.audit.listAuditLogs(workspace, auditFilter)).toEqual(audits);
    } finally {
      await teardown();
    }
  });

  it('maps provider values through the external entity update path', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              schema_version: '1.2.1',
              result: {
                name: '20',
                releaseDate: '2023-04-18',
                latest: { name: '20.20.2' },
                eoasFrom: '2024-10-22',
                eolFrom: '2026-04-30'
              }
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          )
      )
    );

    const { db, current } = createDb();

    const result = await run(db);

    expect(result).toMatchObject({ processed: 1, updated: 1, failed: 0, skipped: 0 });
    const updatedEntity = current();
    expect(updatedEntity.data).toMatchObject({
      provider: 'nodejs',
      cycle: '20',
      latest: '20.20.2',
      released: '2023-04-18',
      eol: '2026-04-30'
    });
    expect(updatedEntity.generated_metadata?.latest).toMatchObject({
      external_kind: 'integration',
      status: 'success',
      source: 'endoflife.date',
      requestId: 'run-1'
    });
  });

  it.each([
    ['product', 'provider'],
    ['cycle', 'cycle']
  ])(
    'does not load entities or call external services when the %s input becomes protected',
    async (_label, fieldId) => {
      const currentSchema: SchemaDbResult = {
        ...schema,
        fields: schema.fields.map(field =>
          field.id === fieldId ? { ...field, groupId: 'restricted' } : field
        ),
        groups: [
          {
            id: 'restricted',
            name: 'Restricted',
            accessControl: { teamIds: ['security'] }
          }
        ]
      };
      const fetch = vi.fn();
      const listEntitiesPaginated = vi.fn();
      const updateEntity = vi.fn();
      vi.stubGlobal('fetch', fetch);

      const db = {
        catalog: {
          getSchema: vi.fn(async () => currentSchema),
          listEntitiesPaginated,
          updateEntity,
          createEntityVersion: vi.fn(),
          pruneAutosaveVersions: vi.fn()
        },
        audit: { createAuditLog: vi.fn() },
        watch: { createNotificationsFromAudit: vi.fn() }
      } as unknown as DatabaseAdapter;

      await expect(
        createTechnologyEolJobHandler(db)({
          jobId: 'run-protected',
          workspace: schema.workspace,
          payload: { schemaId: schema.id, mapping },
          signal: new AbortController().signal
        })
      ).rejects.toThrow(/access-controlled field group/);

      expect(listEntitiesPaginated).not.toHaveBeenCalled();
      expect(fetch).not.toHaveBeenCalled();
      expect(updateEntity).not.toHaveBeenCalled();
    }
  );

  it.each([
    ['missing schema', null, mapping, /Target schema not found/],
    [
      'missing input field',
      { ...schema, fields: schema.fields.filter(field => field.id !== 'provider') },
      mapping,
      /Input field 'provider' was not found/
    ],
    [
      'stale input group',
      {
        ...schema,
        fields: schema.fields.map(field =>
          field.id === 'provider' ? { ...field, groupId: 'deleted-group' } : field
        ),
        groups: []
      },
      mapping,
      /access-controlled field group/
    ],
    [
      'missing destination field',
      schema,
      { ...mapping, eolDateFieldId: 'deleted' },
      /Destination field/
    ],
    [
      'duplicate destination fields',
      schema,
      { ...mapping, eolDateFieldId: 'latest' },
      /destination field can only be mapped once/
    ]
  ])(
    'fails closed for %s before loading entities',
    async (_label, currentSchema, jobMapping, error) => {
      const listEntitiesPaginated = vi.fn();
      const db = {
        catalog: {
          getSchema: vi.fn(async () => currentSchema),
          listEntitiesPaginated,
          updateEntity: vi.fn(),
          createEntityVersion: vi.fn(),
          pruneAutosaveVersions: vi.fn()
        },
        audit: { createAuditLog: vi.fn() },
        watch: { createNotificationsFromAudit: vi.fn() }
      } as unknown as DatabaseAdapter;

      await expect(
        createTechnologyEolJobHandler(db)({
          jobId: 'run-invalid',
          workspace: schema.workspace,
          payload: { schemaId: schema.id, mapping: jobMapping },
          signal: new AbortController().signal
        })
      ).rejects.toThrow(error);

      expect(listEntitiesPaginated).not.toHaveBeenCalled();
    }
  );

  describe('data safety and retries', () => {
    const integrationField = (id: string, type: 'text' | 'date') => ({
      id,
      name: id,
      type,
      external_kind: 'integration' as const
    });
    const richSchema: SchemaDbResult = {
      ...schema,
      fields: [
        ...schema.fields,
        integrationField('security', 'date'),
        integrationField('synced', 'date'),
        integrationField('syncedText', 'text')
      ]
    };
    const richMapping: TechnologyEolMapping = { ...mapping, securityUntilFieldId: 'security' };
    const securityOnlyMapping: TechnologyEolMapping = {
      ...richMapping,
      latestVersionFieldId: null,
      releaseDateFieldId: null,
      eolDateFieldId: null
    };
    const storedSecurity: EntityDbResult = {
      ...entity,
      data: { ...entity.data, security: '2025-01-01' },
      generated_metadata: {
        security: {
          fieldId: 'security',
          external_kind: 'integration',
          source: 'endoflife.date',
          status: 'success',
          timestamp: '2026-01-01T00:00:00.000Z',
          requestId: 'previous-run'
        }
      }
    };
    const stubFetch = (impl: () => Promise<Response>) => {
      const fetchMock = vi.fn(impl);
      vi.stubGlobal('fetch', fetchMock);
      return fetchMock;
    };
    const interruptedResponse = (readError: () => Error) =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('{'));
          },
          pull(controller) {
            controller.error(readError());
          }
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );

    it('keeps edits made while the provider request was in flight', async () => {
      const { db, current } = createDb();
      stubFetch(async () => {
        // Concurrent edit lands while the request is outstanding.
        (db.catalog.getEntity as ReturnType<typeof vi.fn>).mockResolvedValue({
          ...entity,
          name: 'Renamed',
          data: { provider: 'nodejs', cycle: '20' },
          version: 2
        });
        return releaseResponse();
      });
      await run(db);
      expect(db.catalog.updateEntityIfVersion).toHaveBeenCalledWith(
        'workspace-1',
        'entity-1',
        expect.objectContaining({ name: 'Renamed' }),
        2
      );
      expect(current().version).toBe(1);
    });

    it('skips the entity when its cycle changed during the request', async () => {
      const { db, updateEntityIfVersion } = createDb();
      stubFetch(async () => {
        (db.catalog.getEntity as ReturnType<typeof vi.fn>).mockResolvedValue({
          ...entity,
          data: { provider: 'nodejs', cycle: '22' },
          version: 2
        });
        return releaseResponse();
      });
      const result = await run(db);
      expect(result).toMatchObject({ updated: 0, skipped: 1 });
      expect(updateEntityIfVersion).not.toHaveBeenCalled();
    });

    it('retries once when the version check fails', async () => {
      const { db, current } = createDb(entity, {
        beforeWrite: state => {
          state.entity = { ...state.entity, name: 'Edited', version: 2 };
        }
      });
      stubFetch(async () => releaseResponse());
      const result = await run(db);
      expect(result).toMatchObject({ updated: 1 });
      expect(current().name).toBe('Edited');
      expect(current().data).toMatchObject({ latest: '20.20.2' });
    });

    it.each([
      {
        body: '{"result":null}',
        failureNotice: 'endoflife.date returned an invalid release result'
      },
      {
        body: '{',
        failureNotice: 'endoflife.date returned a response that is not JSON'
      }
    ])('preserves stored values for malformed body $body', async ({ body, failureNotice }) => {
      const stored = {
        ...entity,
        data: { ...entity.data, latest: '20.1.0' }
      };
      const { db, current } = createDb(stored);
      stubFetch(
        async () => new Response(body, { headers: { 'content-type': 'application/json' } })
      );
      const result = await run(db);
      expect(result).toMatchObject({ updated: 0, failed: 1 });
      expect(current().data.latest).toBe('20.1.0');
      expect(current().generated_metadata?.latest).toMatchObject({
        status: 'failed',
        failureNotice
      });
    });

    it('keeps stored values for a 404', async () => {
      const stored = { ...entity, data: { ...entity.data, latest: '20.1.0' } };
      const { db, current } = createDb(stored);
      stubFetch(async () => new Response('{}', { status: 404 }));
      const result = await run(db);
      expect(result).toMatchObject({ failed: 1 });
      expect(current().data.latest).toBe('20.1.0');
    });

    it('writes the sync timestamp as a date to date fields and as a timestamp to text fields', async () => {
      for (const [fieldId, pattern] of [
        ['synced', /^\d{4}-\d{2}-\d{2}$/],
        ['syncedText', /^\d{4}-\d{2}-\d{2}T/]
      ] as const) {
        const { db, current } = createDb(entity, { schema: richSchema });
        stubFetch(async () => releaseResponse());
        const result = await run(db, { ...richMapping, synchronizedAtFieldId: fieldId });
        expect(result).toMatchObject({ updated: 1, failed: 0 });
        expect(String(current().data[fieldId])).toMatch(pattern);
      }
    });

    it('maps security support to the provider security end date and keeps it when unavailable', async () => {
      const first = createDb(entity, { schema: richSchema });
      stubFetch(async () =>
        releaseResponse({
          name: '20',
          eoasFrom: '2024-10-22',
          eolFrom: '2026-04-30',
          eoesFrom: '2027-01-01'
        })
      );
      await run(first.db, richMapping);
      expect(first.current().data.security).toBe('2026-04-30');

      const stored = { ...entity, data: { ...entity.data, security: '2025-01-01' } };
      const second = createDb(stored, { schema: richSchema });
      stubFetch(async () => releaseResponse({ name: '20', eolFrom: null }));
      await run(second.db, richMapping);
      expect(second.current().data.security).toBe('2025-01-01');
    });

    it.each(['', 'not-a-date', '2026-02-30', '2026-04-30-invalid'])(
      'preserves security support and its metadata when eolFrom is %j',
      async eolFrom => {
        const { db, current } = createDb(storedSecurity, { schema: richSchema });
        stubFetch(async () =>
          releaseResponse({ name: '20', latest: { name: '20.20.2' }, eolFrom })
        );

        const result = await run(db, {
          ...richMapping,
          releaseDateFieldId: null,
          eolDateFieldId: null
        });

        expect(result).toEqual({ processed: 1, updated: 1, failed: 0, skipped: 0 });
        expect(current().data).toMatchObject({ security: '2025-01-01', latest: '20.20.2' });
        expect(current().generated_metadata?.security).toEqual(
          storedSecurity.generated_metadata?.security
        );
        expect(current().generated_metadata?.latest).toMatchObject({
          status: 'success',
          requestId: 'run-1'
        });
      }
    );

    it('preserves entity and audit history when the only mapped security date is null', async () => {
      const { db, teardown } = await provisionSqliteDatabase();
      try {
        const workspace = await createFixtureWorkspace(db);
        const schemaId = await createFixtureSchema(db, workspace, { fields: richSchema.fields });
        const { id } = await createFixtureEntity(db, workspace, schemaId, {
          data: storedSecurity.data,
          generated_metadata: storedSecurity.generated_metadata
        });
        const fetchMock = stubFetch(async () => releaseResponse({ name: '20', eolFrom: null }));
        const handler = createTechnologyEolJobHandler(db);
        const context = {
          jobId: 'run-1',
          workspace,
          payload: { schemaId, mapping: securityOnlyMapping },
          signal: new AbortController().signal
        };
        const auditFilter = { entityId: id, entityType: 'entity' };
        const initial = await db.catalog.getEntity(workspace, id);
        const versions = await db.catalog.listEntityVersions(workspace, id);
        const audits = await db.audit.listAuditLogs(workspace, auditFilter);

        for (const attempt of [1, 2]) {
          expect(await handler(context)).toEqual({
            processed: 1,
            updated: 0,
            failed: 0,
            skipped: 0
          });
          expect(fetchMock).toHaveBeenCalledTimes(attempt);
          expect(await db.catalog.getEntity(workspace, id)).toEqual(initial);
          expect(await db.catalog.listEntityVersions(workspace, id)).toEqual(versions);
          expect(await db.audit.listAuditLogs(workspace, auditFilter)).toEqual(audits);
        }
      } finally {
        await teardown();
      }
    });

    it('does not write when an invalid security support date is the only mapped output', async () => {
      const { db, current, updateEntityIfVersion } = createDb(storedSecurity, {
        schema: richSchema
      });
      stubFetch(async () => releaseResponse({ name: '20', eolFrom: 'not-a-date' }));

      const result = await run(db, securityOnlyMapping);

      expect(result).toEqual({ processed: 1, updated: 0, failed: 0, skipped: 0 });
      expect(current()).toEqual(storedSecurity);
      expect(updateEntityIfVersion).not.toHaveBeenCalled();
      expect(db.audit.createAuditLog).not.toHaveBeenCalled();
    });

    it('extracts the security support date from a valid ISO timestamp', async () => {
      const { db, current } = createDb(storedSecurity, { schema: richSchema });
      stubFetch(async () => releaseResponse({ name: '20', eolFrom: '2026-04-30T23:00:00-03:00' }));

      const result = await run(db, richMapping);

      expect(result).toMatchObject({ updated: 1, failed: 0 });
      expect(current().data.security).toBe('2026-04-30');
      expect(current().generated_metadata?.security).toMatchObject({
        status: 'success',
        requestId: 'run-1'
      });
    });

    it('turns a transport error into a retryable job error', async () => {
      const { db, updateEntityIfVersion } = createDb();
      stubFetch(async () => {
        throw new TypeError('fetch failed');
      });
      await expect(run(db)).rejects.toBeInstanceOf(RetryableJobError);
      expect(updateEntityIfVersion).not.toHaveBeenCalled();
    });

    it('retries when the connection drops while reading a successful response', async () => {
      const { db, updateEntityIfVersion } = createDb();
      stubFetch(async () => interruptedResponse(() => new TypeError('connection closed')));

      await expect(run(db)).rejects.toBeInstanceOf(RetryableJobError);
      expect(updateEntityIfVersion).not.toHaveBeenCalled();
    });

    it('propagates cancellation during a response body read', async () => {
      const controller = new AbortController();
      const reason = new DOMException('Job cancelled', 'AbortError');
      const { db, updateEntityIfVersion } = createDb();
      stubFetch(async () =>
        interruptedResponse(() => {
          controller.abort(reason);
          return reason;
        })
      );

      await expect(run(db, mapping, controller.signal)).rejects.toBe(reason);
      expect(updateEntityIfVersion).not.toHaveBeenCalled();
    });

    it('honors Retry-After on a 429', async () => {
      const { db } = createDb();
      stubFetch(async () => new Response('', { status: 429, headers: { 'retry-after': '120' } }));
      await expect(run(db)).rejects.toMatchObject({ retryAfterMs: 120_000 });
    });

    it('does not write when cancelled before persisting', async () => {
      const controller = new AbortController();
      const { db, updateEntityIfVersion } = createDb();
      stubFetch(async () => {
        controller.abort();
        return releaseResponse();
      });
      await run(db, mapping, controller.signal);
      expect(updateEntityIfVersion).not.toHaveBeenCalled();
    });

    it('does not write twice for the same run after a retry', async () => {
      const { db, updateEntityIfVersion } = createDb();
      stubFetch(async () => releaseResponse());
      await run(db);
      (db.catalog.listEntitiesPaginated as ReturnType<typeof vi.fn>)
        .mockResolvedValueOnce([entity])
        .mockResolvedValueOnce([]);
      await run(db);
      expect(updateEntityIfVersion).toHaveBeenCalledTimes(1);
    });

    it('looks each product and cycle up once per attempt', async () => {
      const second = { ...entity, id: 'entity-2', public_id: 'TEC-2' };
      const { db } = createDb();
      (db.catalog.listEntitiesPaginated as ReturnType<typeof vi.fn>)
        .mockReset()
        .mockResolvedValueOnce([entity, second])
        .mockResolvedValueOnce([]);
      const fetchMock = stubFetch(async () => releaseResponse());
      await run(db);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
  });

  it('rejects an incomplete stored mapping before loading entities', async () => {
    const listEntitiesPaginated = vi.fn();
    const db = {
      catalog: {
        getSchema: vi.fn(async () => schema),
        listEntitiesPaginated,
        updateEntity: vi.fn(),
        createEntityVersion: vi.fn(),
        pruneAutosaveVersions: vi.fn()
      },
      audit: { createAuditLog: vi.fn() },
      watch: { createNotificationsFromAudit: vi.fn() }
    } as unknown as DatabaseAdapter;

    await expect(
      createTechnologyEolJobHandler(db)({
        jobId: 'run-malformed',
        workspace: schema.workspace,
        payload: {
          schemaId: schema.id,
          mapping: { ...mapping, eolDateFieldId: undefined }
        },
        signal: new AbortController().signal
      })
    ).rejects.toThrow('invalid payload');

    expect(listEntitiesPaginated).not.toHaveBeenCalled();
  });
});
