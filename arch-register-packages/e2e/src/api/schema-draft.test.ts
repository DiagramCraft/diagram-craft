import { randomUUID } from 'node:crypto';
import { test, expect, createTestORPCClient } from '../helpers/fixtures';
import { createIsolatedWorkspace, randomBadge } from '../helpers/isolatedWorkspace';

type TestClient = ReturnType<typeof createTestORPCClient>;

const newWorkspace = (orpc: TestClient) => createIsolatedWorkspace(orpc, 'Draft workspace');

test.describe('schema draft', () => {
  test('returns an empty draft at revision 0', async ({ orpc }) => {
    const workspace = await newWorkspace(orpc);
    const draft = await orpc.schemaDraft.get({ params: { workspace: workspace.url_slug } });
    expect(draft).toMatchObject({ revision: 0, items: [] });
  });

  test('stages, restages and unstages items without touching live definitions', async ({
    orpc
  }) => {
    const workspace = await newWorkspace(orpc);
    const params = { workspace: workspace.url_slug };
    const enumsBefore = await orpc.enums.list({ params });

    const itemId = randomUUID();
    const staged = await orpc.schemaDraft.stage({
      params: { ...params, kind: 'enum', itemId },
      body: { expectedRevision: 0, op: 'create', payload: { name: 'Staged', options: [] } }
    });
    expect(staged.revision).toBe(1);
    expect(staged.items).toHaveLength(1);

    const restaged = await orpc.schemaDraft.stage({
      params: { ...params, kind: 'enum', itemId },
      body: { expectedRevision: 1, op: 'create', payload: { name: 'Staged again', options: [] } }
    });
    expect(restaged.revision).toBe(2);
    expect(restaged.items).toHaveLength(1);
    expect(restaged.items[0]?.payload).toMatchObject({ name: 'Staged again' });

    expect(await orpc.enums.list({ params })).toEqual(enumsBefore);

    const unstaged = await orpc.schemaDraft.unstage({
      params: { ...params, kind: 'enum', itemId },
      query: { expectedRevision: 2 }
    });
    expect(unstaged).toMatchObject({ revision: 3, items: [] });
  });

  test('rejects a stale expectedRevision on stage, unstage and discard', async ({ orpc }) => {
    const workspace = await newWorkspace(orpc);
    const params = { workspace: workspace.url_slug };
    const itemId = randomUUID();
    await orpc.schemaDraft.stage({
      params: { ...params, kind: 'category', itemId },
      body: { expectedRevision: 0, op: 'create', payload: { name: 'Cat' } }
    });

    await expect(
      orpc.schemaDraft.stage({
        params: { ...params, kind: 'category', itemId: randomUUID() },
        body: { expectedRevision: 0, op: 'create', payload: { name: 'Other' } }
      })
    ).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(
      orpc.schemaDraft.unstage({
        params: { ...params, kind: 'category', itemId },
        query: { expectedRevision: 5 }
      })
    ).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(
      orpc.schemaDraft.discard({ params, query: { expectedRevision: 5 } })
    ).rejects.toMatchObject({ code: 'CONFLICT' });

    expect(await orpc.schemaDraft.discard({ params, query: { expectedRevision: 1 } })).toEqual({
      success: true
    });
    expect(await orpc.schemaDraft.get({ params })).toMatchObject({ revision: 0, items: [] });
  });

  test('rejects an invalid payload and updates of unknown items', async ({ orpc }) => {
    const workspace = await newWorkspace(orpc);
    const params = { workspace: workspace.url_slug };
    await expect(
      orpc.schemaDraft.stage({
        params: { ...params, kind: 'enum', itemId: randomUUID() },
        body: { expectedRevision: 0, op: 'create', payload: { nope: true } }
      })
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    await expect(
      orpc.schemaDraft.stage({
        params: { ...params, kind: 'enum', itemId: randomUUID() },
        body: { expectedRevision: 0, op: 'delete' }
      })
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  test('records the live version as base version for updates and deletes', async ({ orpc }) => {
    const workspace = await newWorkspace(orpc);
    const params = { workspace: workspace.url_slug };
    const category = await orpc.categories.create({ params, body: { name: 'Live' } });
    const staged = await orpc.schemaDraft.stage({
      params: { ...params, kind: 'category', itemId: category.id },
      body: { expectedRevision: 0, op: 'delete' }
    });
    expect(staged.items[0]).toMatchObject({ op: 'delete', payload: null });
    expect(staged.items[0]?.base_version).toEqual(expect.any(String));
    // The live category is untouched
    expect((await orpc.categories.list({ params })).map(c => c.id)).toContain(category.id);
  });

  test('draft mode blocks direct schema changes; direct mode is unchanged', async ({ orpc }) => {
    const workspace = await newWorkspace(orpc);
    const params = { workspace: workspace.url_slug };

    expect(await orpc.schemaDraft.getMode({ params })).toEqual({ schemaChangeMode: 'direct' });
    const category = await orpc.categories.create({ params, body: { name: 'Direct' } });

    await orpc.schemaDraft.setMode({ params, body: { schemaChangeMode: 'draft' } });
    expect(await orpc.schemaDraft.getMode({ params })).toEqual({ schemaChangeMode: 'draft' });

    await expect(
      orpc.categories.create({ params, body: { name: 'Blocked' } })
    ).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(
      orpc.categories.update({ params: { ...params, id: category.id }, body: { name: 'Nope' } })
    ).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(
      orpc.categories.remove({ params: { ...params, id: category.id } })
    ).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(
      orpc.enums.create({ params, body: { name: 'Blocked enum' } })
    ).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(
      orpc.schemas.create({ params, body: { name: 'Blocked schema' } })
    ).rejects.toMatchObject({ code: 'CONFLICT' });

    // Staging still works in draft mode
    await orpc.schemaDraft.stage({
      params: { ...params, kind: 'category', itemId: randomUUID() },
      body: { expectedRevision: 0, op: 'create', payload: { name: 'Staged' } }
    });

    await orpc.schemaDraft.setMode({ params, body: { schemaChangeMode: 'direct' } });
    const updated = await orpc.categories.update({
      params: { ...params, id: category.id },
      body: { name: 'Direct renamed' }
    });
    expect(updated.name).toBe('Direct renamed');
  });

  // Mode policy: in draft mode every direct write is rejected, whether or not anything is staged.
  test('draft mode blocks direct writes to relation schemas, field groups and document types', async ({
    orpc
  }) => {
    const workspace = await newWorkspace(orpc);
    const params = { workspace: workspace.url_slug };

    const entitySchema = await orpc.schemas.create({ params, body: { name: 'Endpoint' } });
    const relationSchema = await orpc.relationSchemas.create({
      params,
      body: {
        name: 'Live relation',
        in: { schemaIds: [entitySchema.id] },
        out: { schemaIds: [entitySchema.id] }
      }
    });
    const fieldGroup = await orpc.fieldGroups.create({
      params,
      body: { name: 'Live group', fields: [] }
    });
    const documentType = await orpc.documents.documentTypes.create({
      params,
      body: { name: 'Live document type', fields: [] }
    });

    const snapshot = async () => ({
      relationSchemas: await orpc.relationSchemas.list({ params }),
      fieldGroups: await orpc.fieldGroups.list({ params }),
      documentTypes: await orpc.documents.documentTypes.list({
        params,
        query: { include_archived: true }
      })
    });
    const before = await snapshot();

    await orpc.schemaDraft.setMode({ params, body: { schemaChangeMode: 'draft' } });

    const blockedWrites: Record<string, () => Promise<unknown>> = {
      'relation schema create': () =>
        orpc.relationSchemas.create({
          params,
          body: {
            name: 'Blocked relation',
            in: { schemaIds: [entitySchema.id] },
            out: { schemaIds: [entitySchema.id] }
          }
        }),
      'relation schema update': () =>
        orpc.relationSchemas.update({
          params: { ...params, id: relationSchema.id },
          body: {
            name: 'Renamed relation',
            in: { schemaIds: [entitySchema.id] },
            out: { schemaIds: [entitySchema.id] }
          }
        }),
      'relation schema remove': () =>
        orpc.relationSchemas.remove({ params: { ...params, id: relationSchema.id } }),
      'field group create': () =>
        orpc.fieldGroups.create({ params, body: { name: 'Blocked group', fields: [] } }),
      'field group update': () =>
        orpc.fieldGroups.update({
          params: { ...params, id: fieldGroup.id },
          body: { name: 'Renamed group', fields: [] }
        }),
      'field group remove': () =>
        orpc.fieldGroups.remove({ params: { ...params, id: fieldGroup.id } }),
      'document type create': () =>
        orpc.documents.documentTypes.create({
          params,
          body: { name: 'Blocked document type', fields: [] }
        }),
      'document type update': () =>
        orpc.documents.documentTypes.update({
          params: { ...params, id: documentType.id },
          body: { name: 'Renamed document type', fields: [] }
        }),
      'document type archive': () =>
        orpc.documents.documentTypes.archive({
          params: { ...params, id: documentType.id },
          body: { archived: true }
        }),
      'document type remove': () =>
        orpc.documents.documentTypes.remove({ params: { ...params, id: documentType.id } })
    };

    for (const [name, write] of Object.entries(blockedWrites)) {
      await expect(write(), name).rejects.toMatchObject({ code: 'CONFLICT' });
    }

    // Nothing was staged, and the live definitions are intact
    expect(await orpc.schemaDraft.get({ params })).toMatchObject({ revision: 0, items: [] });
    expect(await snapshot()).toEqual(before);
  });

  // Draft-state policy: import depends on staged items only, never on the schema change mode.
  // Schema key prefixes are derived from the name and registered globally, so each case needs a
  // distinctly-started schema name to avoid colliding with the other cases.
  const importCases = [
    { schemaName: 'Warehouse', mode: 'direct', staged: false, blocked: false },
    { schemaName: 'Kitchen', mode: 'direct', staged: true, blocked: true },
    { schemaName: 'Garage', mode: 'draft', staged: false, blocked: false },
    { schemaName: 'Balcony', mode: 'draft', staged: true, blocked: true }
  ] as const;

  for (const { schemaName, mode, staged, blocked } of importCases) {
    test(`definition import is ${blocked ? 'blocked' : 'allowed'} in ${mode} mode with ${
      staged ? 'staged' : 'no staged'
    } items`, async ({ orpc }) => {
      const suffix = randomUUID();
      const source = await orpc.workspaces.create({
        body: { name: `Import source ${suffix}`, badge: randomBadge() }
      });
      const target = await newWorkspace(orpc);
      const params = { workspace: target.url_slug };
      const schema = await orpc.schemas.create({
        params: { workspace: source.url_slug },
        body: { name: `${schemaName} ${suffix}` }
      });

      // Stage first: staging in direct mode must not depend on the mode being `draft`
      if (staged) {
        await orpc.schemaDraft.stage({
          params: { ...params, kind: 'category', itemId: randomUUID() },
          body: { expectedRevision: 0, op: 'create', payload: { name: 'Pending' } }
        });
      }
      await orpc.schemaDraft.setMode({ params, body: { schemaChangeMode: mode } });

      const preview = await orpc.workspaces.definitionImportPreview({
        params,
        body: {
          source: { kind: 'workspace', id: source.url_slug },
          selection: {
            schemas: [schema.id],
            enums: [],
            documentTypes: [],
            relationSchemas: [],
            fieldGroups: [],
            dashboard: false
          }
        }
      });
      const execute = () =>
        orpc.workspaces.definitionImportExecute({
          params,
          body: {
            source: preview.source,
            selection: preview.selection,
            schemas: preview.schemas,
            enums: preview.enums,
            documentTypes: preview.documentTypes,
            relationSchemas: preview.relationSchemas,
            fieldGroups: preview.fieldGroups,
            dashboardWidgets: preview.dashboardWidgets,
            keyPrefixRemaps: preview.keyPrefixRemaps,
            fingerprint: preview.fingerprint,
            confirmed: true as const
          }
        });

      if (blocked) {
        await expect(execute()).rejects.toMatchObject({
          status: 409,
          message: 'A schema draft is open; publish or discard it before importing definitions'
        });
        expect(await orpc.schemas.list({ params })).not.toContainEqual(
          expect.objectContaining({ name: schema.name })
        );
      } else {
        await expect(execute()).resolves.toMatchObject({ schemas: 1 });
        expect(await orpc.schemas.list({ params })).toContainEqual(
          expect.objectContaining({ name: schema.name })
        );
      }
    });
  }

  test('definition import is allowed after reverting the last staged change', async ({ orpc }) => {
    const suffix = randomUUID();
    const source = await orpc.workspaces.create({
      body: { name: `Import source ${suffix}`, badge: randomBadge() }
    });
    const target = await newWorkspace(orpc);
    const params = { workspace: target.url_slug };
    const schema = await orpc.schemas.create({
      params: { workspace: source.url_slug },
      body: { name: `Imported ${suffix}` }
    });
    await orpc.schemaDraft.setMode({ params, body: { schemaChangeMode: 'draft' } });
    const itemParams = { ...params, kind: 'category' as const, itemId: randomUUID() };
    const pendingChange = { op: 'create' as const, payload: { name: 'Pending' } };
    const staged = await orpc.schemaDraft.stage({
      params: itemParams,
      body: { ...pendingChange, expectedRevision: 0 }
    });

    const preview = await orpc.workspaces.definitionImportPreview({
      params,
      body: {
        source: { kind: 'workspace', id: source.url_slug },
        selection: {
          schemas: [schema.id],
          enums: [],
          documentTypes: [],
          relationSchemas: [],
          fieldGroups: [],
          dashboard: false
        }
      }
    });
    const importRequest = {
      params,
      body: {
        source: preview.source,
        selection: preview.selection,
        schemas: preview.schemas,
        enums: preview.enums,
        documentTypes: preview.documentTypes,
        relationSchemas: preview.relationSchemas,
        fieldGroups: preview.fieldGroups,
        dashboardWidgets: preview.dashboardWidgets,
        keyPrefixRemaps: preview.keyPrefixRemaps,
        fingerprint: preview.fingerprint,
        confirmed: true as const
      }
    };
    await expect(orpc.workspaces.definitionImportExecute(importRequest)).rejects.toMatchObject({
      status: 409,
      message: 'A schema draft is open; publish or discard it before importing definitions'
    });

    const reverted = await orpc.schemaDraft.unstage({
      params: itemParams,
      query: { expectedRevision: staged.revision }
    });
    expect(reverted).toMatchObject({ revision: staged.revision + 1, items: [] });

    await expect(orpc.workspaces.definitionImportExecute(importRequest)).resolves.toMatchObject({
      schemas: 1
    });
    expect(await orpc.schemas.list({ params })).toContainEqual(
      expect.objectContaining({ name: schema.name })
    );

    await expect(
      orpc.schemaDraft.stage({
        params: itemParams,
        body: { ...pendingChange, expectedRevision: staged.revision }
      })
    ).rejects.toMatchObject({ status: 409 });
    expect(await orpc.schemaDraft.get({ params })).toEqual(reverted);
  });

  test('returns 401 without authentication', async ({ server }) => {
    const anonOrpc = createTestORPCClient(server.baseUrl);
    await expect(
      anonOrpc.schemaDraft.get({ params: { workspace: 'default' } })
    ).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
  });
  test('reviews a draft without changing live definitions', async ({ orpc }) => {
    const workspace = await newWorkspace(orpc);
    const params = { workspace: workspace.url_slug };
    const itemId = randomUUID();
    await orpc.schemaDraft.stage({
      params: { ...params, kind: 'enum', itemId },
      body: { expectedRevision: 0, op: 'create', payload: { name: 'Reviewed', options: [] } }
    });
    const enumsBefore = await orpc.enums.list({ params });

    const review = await orpc.schemaDraft.review({ params });
    expect(review.revision).toBe(1);
    expect(review.items).toMatchObject([{ kind: 'enum', itemId, op: 'create', name: 'Reviewed' }]);
    expect(review.summary).toMatchObject({ blocking: 0, unresolvedMigrations: 0 });
    expect(review.recordValidation.jobRunId).toBeTruthy();

    expect(await orpc.enums.list({ params })).toEqual(enumsBefore);
    expect((await orpc.schemaDraft.get({ params })).revision).toBe(1);
  });
});
