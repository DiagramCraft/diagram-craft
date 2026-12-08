import { SEED_SCHEMA_IDS } from '@arch-register/server/db/seedData/constants';
import { createFixtureEntity } from '@arch-register/server/db/testSupport/fixtures';
import { expect, test } from '../helpers/fixtures';
import { seedIds } from '../helpers/seedHelper';

const readPublicJson = async (url: string) => {
  const response = await fetch(url);
  expect(response.status, url).toBe(200);
  return response.json();
};

test.for(['deleted page', 'restricted field'] as const)(
  'disables the public catalog with a %s selection',
  async (staleSelection, { orpc, server }) => {
    const workspace = await orpc.workspaces.create({
      body: { name: `Public Catalog ${staleSelection}` }
    });
    const params = { workspace: workspace.url_slug };
    const catalogUrl = `${server.baseUrl}/api/public/v1/${params.workspace}`;
    const stalePage = await orpc.projects.createWorkspaceMarkdown({
      params,
      body: { name: 'Temporary guide' }
    });
    const validPage = await orpc.projects.createWorkspaceMarkdown({
      params,
      body: { name: 'Published guide' }
    });
    const validPublication = {
      nodeId: validPage.id,
      scope: 'workspace' as const,
      publicPath: 'guide'
    };
    const fieldGroup = { id: 'notes-group', name: 'Notes' };
    const schemaBody = {
      name: `Catalog schema for ${staleSelection}`,
      key_prefix: staleSelection === 'deleted page' ? 'PCD' : 'PCR',
      fields: [{ id: 'notes', name: 'Notes', type: 'text' as const, groupId: fieldGroup.id }],
      groups: [fieldGroup]
    };
    const schema = await orpc.schemas.create({ params, body: schemaBody });
    const publication = {
      enabled: true,
      title: 'Published catalog',
      schemas: [{ schemaId: schema.id, fieldIds: ['notes'] }],
      pages: [
        validPublication,
        { nodeId: stalePage.id, scope: 'workspace' as const, publicPath: 'temporary' }
      ]
    };
    await orpc.publicCatalogConfig.replace({ params, body: publication });

    let repaired: typeof publication;
    let validationMessage: string;
    if (staleSelection === 'deleted page') {
      await orpc.projects.deleteWorkspaceFile({ params, query: { path: stalePage.path } });
      repaired = { ...publication, pages: [validPublication] };
      validationMessage = `Public catalog page node '${stalePage.id}' was not found`;
    } else {
      const [team] = await orpc.config.teams.list({ params });
      expect(team).toBeDefined();
      await orpc.schemas.update({
        params: { ...params, id: schema.id },
        body: {
          ...schemaBody,
          groups: [{ ...fieldGroup, accessControl: { teamIds: [team!.id] } }]
        }
      });
      repaired = { ...publication, schemas: [{ schemaId: schema.id, fieldIds: [] }] };
      validationMessage = "Field 'Notes' is protected by a restricted field group";
    }

    const wikiUrl = `${catalogUrl}/wiki?path=guide`;
    expect((await fetch(wikiUrl)).status).toBe(200);
    const disabled = { ...publication, enabled: false, title: 'Catalog draft' };
    const saved = await orpc.publicCatalogConfig.replace({ params, body: disabled });
    expect(saved).toMatchObject(disabled);
    expect(await orpc.publicCatalogConfig.get({ params })).toEqual(saved);
    expect((await fetch(`${catalogUrl}/manifest`)).status).toBe(404);
    expect((await fetch(wikiUrl)).status).toBe(404);

    const validationError = {
      code: 'BAD_REQUEST',
      message: expect.stringContaining(validationMessage)
    };
    await expect(
      orpc.publicCatalogConfig.preview({ params, body: disabled })
    ).rejects.toMatchObject(validationError);
    await expect(
      orpc.publicCatalogConfig.replace({ params, body: { ...disabled, enabled: true } })
    ).rejects.toMatchObject(validationError);
    expect(await orpc.publicCatalogConfig.get({ params })).toEqual(saved);

    await orpc.publicCatalogConfig.replace({
      params,
      body: { ...repaired, title: disabled.title }
    });
    expect((await fetch(wikiUrl)).status).toBe(200);
  }
);

test('rejects a malformed disabled catalog draft', async ({ orpc }) => {
  await expect(
    orpc.publicCatalogConfig.replace({
      params: { workspace: 'default' },
      body: {
        enabled: false,
        pages: [{ nodeId: 'node-id', scope: 'workspace', publicPath: 'invalid path' }]
      }
    })
  ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
});

test('publishes only the selected successfully normalized API revision', async ({
  orpc,
  server
}) => {
  const workspace = 'default';
  const workspaceId = seedIds.workspace.default;
  const entity = await createFixtureEntity(server.db, workspaceId, SEED_SCHEMA_IDS.api, {
    name: 'Public Catalog API',
    public_id: 'API-999'
  });
  const params = { workspace, entityId: entity.id };
  const artifact = await orpc.artifacts.create({
    params,
    body: { artifactType: 'api-specification', kind: 'document', mediaType: 'application/json' }
  });
  const ingest = async (version: string, openapi = '3.1.0') => {
    const title = `Catalog API ${version}`;
    const path = `/pets/${version}`;
    const content = JSON.stringify({
      openapi,
      info: { title, version },
      paths: { [path]: { get: { responses: { '200': { description: 'OK' } } } } }
    });
    const revision = await orpc.artifacts.createRevision({
      params: { ...params, artifactId: artifact.id },
      body: { content }
    });
    return { id: revision.id, title, path, content };
  };
  const historical = await ingest('1.0.0');
  const current = await ingest('2.0.0');
  const unsuccessful = await ingest('3.0.0', '2.0');
  const publish = (exposeRaw: boolean, revisionId?: string) =>
    orpc.publicCatalogConfig.replace({
      params: { workspace },
      body: {
        enabled: true,
        entityOverrides: [{ entityId: entity.id, mode: 'publish' }],
        apiArtifacts: [{ artifactId: artifact.id, revisionId, exposeRaw }]
      }
    });

  const catalogUrl = `${server.baseUrl}/api/public/v1/${workspace}`;
  const entityUrl = `${catalogUrl}/entities/${entity.public_id}`;
  const revisionsUrl = `${entityUrl}/api-specifications/${artifact.id}/revisions`;
  const expectSelected = async (
    selected: Awaited<ReturnType<typeof ingest>>,
    isCurrent: boolean,
    exposeRaw: boolean
  ) => {
    const summary = {
      artifactId: artifact.id,
      entityPublicId: entity.public_id,
      currentRevisionId: selected.id,
      title: selected.title,
      protocol: 'openapi',
      rawAvailable: exposeRaw
    };
    expect(await readPublicJson(`${catalogUrl}/manifest`)).toMatchObject({
      apiArtifacts: [summary]
    });
    expect(await readPublicJson(entityUrl)).toMatchObject({ apiArtifacts: [summary] });
    const metadata = {
      revision: { id: selected.id },
      title: selected.title,
      status: 'current',
      isCurrent
    };
    const revisions = await readPublicJson(revisionsUrl);
    expect(revisions).toMatchObject([metadata]);
    expect(revisions[0].revision).not.toHaveProperty('content');
    expect(await readPublicJson(`${revisionsUrl}/${selected.id}`)).toMatchObject({
      revision: metadata,
      items: [{ revisionId: selected.id, path: selected.path }],
      total: 1
    });
    const rawUrl = `${revisionsUrl}/${selected.id}/content`;
    if (exposeRaw) {
      expect(await readPublicJson(rawUrl)).toMatchObject({
        id: selected.id,
        content: selected.content
      });
    } else {
      expect((await fetch(rawUrl)).status).toBe(404);
    }
  };
  const expectUnavailable = async (...revisionIds: string[]) => {
    for (const id of revisionIds) {
      const url = `${revisionsUrl}/${id}`;
      expect((await fetch(url)).status, url).toBe(404);
      expect((await fetch(`${url}/content`)).status, url).toBe(404);
    }
  };

  await publish(false);
  await expectSelected(current, true, false);
  await publish(true);
  await expectSelected(current, true, true);
  await expectUnavailable(historical.id, unsuccessful.id);

  const newer = await ingest('4.0.0');
  await expectSelected(newer, true, true);
  await expectUnavailable(historical.id, current.id, unsuccessful.id);

  await publish(false, historical.id);
  await expectSelected(historical, false, false);
  await publish(true, historical.id);

  const latest = await ingest('5.0.0');
  await expectSelected(historical, false, true);
  await expectUnavailable(current.id, unsuccessful.id, newer.id, latest.id);

  await publish(true);
  // Model an unavailable selection in storage after the publication was saved.
  await server.db.artifact.updateArtifact(workspaceId, artifact.id, {
    current_revision_id: unsuccessful.id
  });
  expect(await readPublicJson(`${catalogUrl}/manifest`)).toMatchObject({ apiArtifacts: [] });
  expect(await readPublicJson(entityUrl)).toMatchObject({ apiArtifacts: [] });
  expect(await readPublicJson(revisionsUrl)).toEqual([]);
  await expectUnavailable(unsuccessful.id, latest.id);
});

test.for([
  { targetPublication: 'published', published: true },
  { targetPublication: 'unpublished', published: false }
])(
  'uses canonical publication after merging into a $targetPublication target',
  async ({ published }, { orpc, server }) => {
    const workspace = 'default';
    const workspaceId = seedIds.workspace.default;
    const system = await createFixtureEntity(server.db, workspaceId, SEED_SCHEMA_IDS.system);
    const apiData = { system: [system.id], api_version: '1.0.0' };
    const source = await createFixtureEntity(server.db, workspaceId, SEED_SCHEMA_IDS.api, {
      name: 'Source API',
      data: apiData
    });
    const target = await createFixtureEntity(server.db, workspaceId, SEED_SCHEMA_IDS.api, {
      name: 'Canonical API',
      data: apiData
    });
    const params = { workspace, entityId: source.id };
    const artifact = await orpc.artifacts.create({
      params,
      body: { artifactType: 'api-specification', kind: 'document', mediaType: 'application/json' }
    });
    const content = JSON.stringify({
      openapi: '3.1.0',
      info: { title: 'Source API', version: '1.0.0' },
      paths: { '/pets': { get: { responses: { '200': { description: 'OK' } } } } }
    });
    const revision = await orpc.artifacts.createRevision({
      params: { ...params, artifactId: artifact.id },
      body: { content }
    });

    await orpc.publicCatalogConfig.replace({
      params: { workspace },
      body: {
        enabled: true,
        entityOverrides: [
          {
            entityId: published ? source.public_id : source.id,
            mode: 'publish',
            fieldIds: ['api_version']
          },
          { entityId: system.id, mode: 'publish' },
          ...(published
            ? [{ entityId: target.public_id, mode: 'publish' as const, fieldIds: ['system'] }]
            : [])
        ],
        apiArtifacts: [{ artifactId: artifact.id, revisionId: revision.id, exposeRaw: true }]
      }
    });
    const catalogUrl = `${server.baseUrl}/api/public/v1/${workspace}`;
    expect(await readPublicJson(`${catalogUrl}/entities/${source.public_id}`)).toMatchObject({
      fields: { api_version: '1.0.0' },
      apiArtifacts: [{ artifactId: artifact.id, currentRevisionId: revision.id }]
    });

    const mergeParams = { workspace, id: source.id };
    const preview = await orpc.entityMerges.preview({
      params: mergeParams,
      body: { targetId: target.id }
    });
    await orpc.entityMerges.execute({
      params: mergeParams,
      body: {
        targetId: target.id,
        expectedSourceVersion: preview.sourceVersion,
        expectedTargetVersion: preview.targetVersion,
        previewFingerprint: preview.previewFingerprint,
        fieldResolutions: Object.fromEntries(
          preview.fieldConflicts.map(conflict => [conflict.fieldKey, 'target' as const])
        )
      }
    });

    const summary = {
      artifactId: artifact.id,
      entityPublicId: target.public_id,
      currentRevisionId: revision.id,
      rawAvailable: true
    };
    const canonicalFields = { system: system.name };
    const listedEntities = [{ publicId: system.public_id }];
    if (published) {
      listedEntities.push({ publicId: target.public_id });
    }
    expect(await readPublicJson(`${catalogUrl}/manifest`)).toMatchObject({
      entityCount: listedEntities.length,
      apiArtifacts: published ? [summary] : []
    });
    expect(await readPublicJson(`${catalogUrl}/entities`)).toMatchObject({
      items: expect.arrayContaining(listedEntities.map(item => expect.objectContaining(item))),
      total: listedEntities.length
    });

    for (const identifier of [target.public_id, target.id, source.public_id, source.id]) {
      const entityUrl = `${catalogUrl}/entities/${identifier}`;
      const topologyUrl = `${catalogUrl}/topology/${identifier}`;
      const revisionsUrl = `${entityUrl}/api-specifications/${artifact.id}/revisions`;
      const itemsUrl = `${revisionsUrl}/${revision.id}`;
      const rawUrl = `${itemsUrl}/content`;
      if (!published) {
        for (const url of [entityUrl, topologyUrl, revisionsUrl, itemsUrl, rawUrl]) {
          expect((await fetch(url)).status, url).toBe(404);
        }
        continue;
      }

      const retired = identifier === source.public_id || identifier === source.id;
      const redirect = retired ? { from: identifier, to: target.public_id } : undefined;
      const details = await readPublicJson(entityUrl);
      expect(details).toMatchObject({
        publicId: target.public_id,
        schema: { fields: [{ id: 'system' }] },
        apiArtifacts: [summary]
      });
      expect(details.fields).toEqual(canonicalFields);
      expect(details.redirect).toEqual(redirect);

      const topology = await readPublicJson(topologyUrl);
      expect(topology).toMatchObject({
        rootPublicId: target.public_id,
        edges: [{ from: target.public_id, to: system.public_id, kind: 'containment' }]
      });
      expect(topology.redirect).toEqual(redirect);

      expect(await readPublicJson(revisionsUrl)).toMatchObject([{ revision: { id: revision.id } }]);
      const items = await readPublicJson(itemsUrl);
      expect(items).toMatchObject({ items: [{ path: '/pets', revisionId: revision.id }] });
      expect(items.redirect).toEqual(redirect);
      const raw = await readPublicJson(rawUrl);
      expect(raw).toMatchObject({ id: revision.id, content });
      expect(raw.redirect).toEqual(redirect);
    }
  }
);
