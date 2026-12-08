import { SEED_SCHEMA_IDS } from '@arch-register/server/db/seedData/constants';
import { createFixtureEntity } from '@arch-register/server/db/testSupport/fixtures';
import { expect, test } from '../helpers/fixtures';
import { seedIds } from '../helpers/seedHelper';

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
  const readPublicJson = async (url: string) => {
    const response = await fetch(url);
    expect(response.status, url).toBe(200);
    return response.json();
  };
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
