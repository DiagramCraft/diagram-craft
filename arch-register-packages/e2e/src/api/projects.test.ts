import { test, expect, createTestORPCClient, createApiTest } from '../helpers/fixtures';
import { seedCatalogEntities, seedIds } from '../helpers/seedHelper';
import type { TestORPCClient } from '../helpers/orpcTestClient';
import { MARKDOWN_REVISION_CONFLICT } from '@arch-register/api-types/projectMarkdownContract';
import { DIAGRAM_REVISION_CONFLICT } from '@arch-register/api-types/projectContentContract';
import { createAutoSaveWriter } from '@arch-register/server/domain/collaboration/autoSaveWriter';
import { createStorage } from '@arch-register/server/storage/storage';

const systemId = '00000000-0000-0000-0002-000000000001';

const entityTest = createApiTest({
  afterSeed: async server => {
    await seedCatalogEntities(server.db);
  }
});

const minimalDiagramDocument = (name: string) => ({
  name,
  diagrams: []
});

const createProject = async (
  orpc: TestORPCClient,
  body: {
    name: string;
    description?: unknown;
    owner?: string | null;
    status?: 'draft' | 'active' | 'complete' | 'cancelled';
    pinned?: boolean;
    color?: string | null | number;
  }
) =>
  orpc.projects.create({
    params: { workspace: 'default' },
    body: body as Parameters<typeof orpc.projects.create>[0]['body']
  });

const getMarkdownRevision = async (
  orpc: TestORPCClient,
  params: Parameters<TestORPCClient['projects']['getMarkdownContent']>[0]['params']
) => (await orpc.projects.getMarkdownContent({ params })).revision;

const uploadMarkdownAttachment = async (
  baseUrl: string,
  auth: string,
  nodeId: string,
  fileName: string,
  body: string
) => {
  const formData = new FormData();
  formData.append('file', new Blob([body], { type: 'text/plain' }), fileName);
  const response = await fetch(
    `${baseUrl}/api/application/v1/default/markdown/${nodeId}/attachments/upload?path=${encodeURIComponent(fileName)}`,
    {
      method: 'POST',
      headers: { Authorization: auth },
      body: formData
    }
  );

  expect(response.ok).toBe(true);
  return response.json();
};

test('serializes competing wiki saves and type migrations based on the same revision', async ({
  orpc,
  server,
  auth
}) => {
  const workspace = 'default';
  const file = await orpc.projects.createWorkspaceMarkdown({
    params: { workspace },
    body: { name: 'Concurrent wiki saves' }
  });
  const params = { workspace, nodeId: file.id };
  const read = () => orpc.projects.getMarkdownContent({ params });
  const history = () => orpc.projects.listMarkdownRevisions({ params });
  const conflict = { status: 409, data: { reason: MARKDOWN_REVISION_CONFLICT } };
  const initial = await read();
  expect(await history()).toEqual([]);
  const url = `${server.baseUrl}/api/application/v1/${workspace}/markdown/${file.id}`;

  for (const [method, suffix, body] of [
    ['PUT', '', { body: 'Missing revision' }],
    ['POST', '/migrate', { body: 'Missing revision', document_type_id: null, metadata: {} }]
  ] as const) {
    const response = await fetch(url + suffix, {
      method,
      headers: { Authorization: auth, 'content-type': 'application/json' },
      body: JSON.stringify(body)
    });
    expect(response.status).toBe(400);
  }

  const save = (base_revision: string, body: string) =>
    orpc.projects.saveMarkdownContent({ params, body: { base_revision, body } });
  const competing = await Promise.allSettled([
    save(initial.revision, 'First draft'),
    save(initial.revision, 'Second draft')
  ]);
  expect(competing.filter(result => result.status === 'fulfilled')).toHaveLength(1);
  expect(competing.find(result => result.status === 'rejected')).toMatchObject({
    reason: conflict
  });
  const first = await read();
  expect(await history()).toMatchObject([{ revision_number: 1 }]);
  expect(first.revision).not.toBe(initial.revision);
  expect(competing.find(result => result.status === 'fulfilled')).toMatchObject({
    value: { revision: first.revision }
  });

  const type = await orpc.documents.documentTypes.create({
    params: { workspace },
    body: {
      name: 'Wiki concurrency type',
      fields: [
        { id: 'notes', name: 'Notes', type: 'text', requirement: 'optional', retired: false }
      ]
    }
  });
  const migrate = (base_revision: string) =>
    orpc.projects.migrateMarkdownContent({
      params,
      body: {
        base_revision,
        body: first.body,
        document_type_id: type.id,
        metadata: { notes: 'Saved notes' }
      }
    });
  await expect(migrate(initial.revision)).rejects.toMatchObject(conflict);
  const migrated = await migrate(first.revision);
  await expect(save(first.revision, 'Stale after migration')).rejects.toMatchObject(conflict);
  const typed = await read();
  expect(typed).toMatchObject({
    revision: migrated.revision,
    body: first.body,
    metadata: { notes: 'Saved notes' }
  });
  expect(await history()).toHaveLength(2);

  const metadataOnly = await orpc.projects.saveMarkdownContent({
    params,
    body: { base_revision: typed.revision, body: typed.body, metadata: { notes: 'New notes' } }
  });
  await expect(migrate(typed.revision)).rejects.toMatchObject(conflict);
  expect(await read()).toMatchObject({
    revision: metadataOnly.revision,
    body: typed.body,
    metadata: { notes: 'New notes' }
  });
  expect(await history()).toHaveLength(3);
});

entityTest.for(['workspace', 'project', 'entity'] as const)(
  'reverts %s diagrams only at the expected saved revision',
  async (scope, { orpc, server }) => {
    const workspace = 'default';
    const path = `rollback-${scope}.json`;
    const id =
      scope === 'project' ? (await createProject(orpc, { name: 'Diagram rollback' })).id : systemId;
    const save = (body: ReturnType<typeof minimalDiagramDocument>) =>
      scope === 'workspace'
        ? orpc.projects.saveWorkspaceFile({ params: { workspace }, query: { path }, body })
        : orpc.projects.saveFile({ params: { workspace, id }, query: { path }, body });

    const original = minimalDiagramDocument('Original');
    const edited = minimalDiagramDocument('Edited');
    const newer = minimalDiagramDocument('Newer');
    await save(original);
    const savedEdit = await save(edited);
    const expectedRevision = savedEdit.content_revision!;
    expect(expectedRevision).toMatch(/^[a-f0-9]{64}$/);
    const params = { workspace, fileId: savedEdit.id };
    const rollback = (revision: string, content: typeof original) =>
      orpc.projects.revertDiagramFile({ params, body: { expectedRevision: revision, content } });

    if (scope === 'workspace') {
      const autoSave = createAutoSaveWriter(server.db, createStorage());
      await autoSave(
        `${workspace}/workspace/${savedEdit.id}.json`,
        JSON.stringify(edited, null, 2)
      );
    }

    await expect(rollback(expectedRevision, original)).resolves.toMatchObject({
      id: savedEdit.id,
      name: original.name
    });
    expect(await orpc.projects.getDiagramContent({ params })).toEqual(original);

    const savedAgain = await save(edited);
    expect(savedAgain.content_revision).toBe(expectedRevision);
    if (scope === 'workspace') {
      const autoSave = createAutoSaveWriter(server.db, createStorage());
      await autoSave(`${workspace}/workspace/${savedEdit.id}.json`, JSON.stringify(newer, null, 2));
    } else {
      await save(newer);
    }

    await expect(rollback(expectedRevision, original)).rejects.toMatchObject({
      status: 409,
      code: 'CONFLICT',
      data: { reason: DIAGRAM_REVISION_CONFLICT }
    });
    expect(await orpc.projects.getDiagramContent({ params })).toEqual(newer);

    if (scope === 'workspace') {
      await orpc.projects.deleteWorkspaceFile({ params: { workspace }, query: { path } });
      await expect(rollback(expectedRevision, original)).rejects.toMatchObject({ status: 409 });
      await expect(orpc.projects.getFile({ params })).rejects.toMatchObject({ status: 404 });
    }
  }
);

test.describe('project routes', () => {
  test('GET /api/:workspace/projects lists created projects', async ({ orpc }) => {
    await createProject(orpc, {
      name: 'Portal Redesign',
      owner: seedIds.teams.design,
      status: 'active'
    });
    await createProject(orpc, {
      name: 'Auth Migration',
      owner: seedIds.teams.security,
      status: 'active',
      pinned: true
    });

    const projects = await orpc.projects.list({ params: { workspace: 'default' } });

    expect(projects.length).toBeGreaterThanOrEqual(2);
    expect(projects).toEqual(
      expect.arrayContaining([expect.objectContaining({ name: 'Auth Migration', pinned: true })])
    );
  });

  test('GET /api/:workspace/entities/:entityId/projects returns linked projects directly', async ({
    orpc,
    server
  }) => {
    await seedCatalogEntities(server.db);
    const project = await createProject(orpc, {
      name: 'Entity Lookup Project',
      owner: seedIds.teams.design
    });
    await orpc.projects.addEntity({
      params: { workspace: 'default', id: project.id },
      body: { entity_id: systemId }
    });

    const projects = await orpc.projects.listEntityProjects({
      params: { workspace: 'default', entityId: systemId }
    });

    expect(projects).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          project: expect.objectContaining({ id: project.id, name: 'Entity Lookup Project' }),
          entity_type: null
        })
      ])
    );
  });

  test('GET /api/:workspace/projects returns 401 without authentication', async ({ server }) => {
    const anonOrpc = createTestORPCClient(server.baseUrl);
    await expect(
      anonOrpc.projects.list({ params: { workspace: 'default' } })
    ).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
  });

  test('GET /api/:workspace/projects/:id returns project detail', async ({ orpc }) => {
    const created = await createProject(orpc, {
      name: 'Detail Project',
      description: 'Project detail test',
      owner: seedIds.teams.design,
      pinned: true
    });

    const project = await orpc.projects.get({ params: { workspace: 'default', id: created.id } });

    expect(project).toMatchObject({
      id: created.id,
      name: 'Detail Project',
      pinned: true
    });
    expect(project.files).toEqual({ folders: [], rootFiles: [] });
  });

  test('POST /api/:workspace/projects creates a project with normalized optional fields', async ({
    orpc
  }) => {
    const project = await orpc.projects.create({
      params: { workspace: 'default' },
      body: { name: 'Coverage Project', description: undefined, owner: undefined, color: undefined }
    });

    expect(project).toMatchObject({
      name: 'Coverage Project',
      description: '',
      owner: null,
      status: 'active',
      color: null
    });
  });

  test('POST /api/:workspace/projects returns 409 for duplicate project names', async ({
    orpc
  }) => {
    await createProject(orpc, { name: 'Duplicate Project' });

    await expect(
      orpc.projects.create({
        params: { workspace: 'default' },
        body: { name: 'Duplicate Project' }
      })
    ).rejects.toMatchObject({
      code: 'CONFLICT',
      message: 'A project with that name already exists in this workspace'
    });
  });

  test('PUT /api/:workspace/projects/:id updates a project and preserves omitted fields', async ({
    orpc
  }) => {
    const created = await createProject(orpc, {
      name: 'Mutable Project',
      description: 'Original',
      owner: seedIds.teams.design,
      status: 'active',
      pinned: true,
      color: '#445566'
    });

    const updated = await orpc.projects.update({
      params: { workspace: 'default', id: created.id },
      body: { name: 'Renamed Project' }
    });

    expect(updated).toMatchObject({
      id: created.id,
      name: 'Renamed Project',
      description: 'Original',
      owner: expect.objectContaining({ id: seedIds.teams.design }),
      pinned: true,
      color: '#445566'
    });
  });

  test('DELETE /api/:workspace/projects/:id deletes a project', async ({ orpc }) => {
    const created = await createProject(orpc, { name: 'Delete Project' });

    const result = await orpc.projects.remove({
      params: { workspace: 'default', id: created.id }
    });

    expect(result).toEqual({ success: true, message: `Project '${created.id}' deleted` });
  });

  test('GET /api/:workspace/projects/:id/files returns a file tree', async ({ orpc }) => {
    const created = await createProject(orpc, { name: 'Tree Project' });
    const projectId = created.id;

    await orpc.projects.createFolder({
      params: { workspace: 'default', id: projectId },
      body: { path: 'current-state' }
    });
    await orpc.projects.saveFile({
      params: { workspace: 'default', id: projectId },
      query: { path: 'overview.dgc' },
      body: minimalDiagramDocument('Overview')
    });

    const files = await orpc.projects.listFiles({
      params: { workspace: 'default', id: projectId }
    });

    expect(files.rootFiles).toEqual(
      expect.arrayContaining([expect.objectContaining({ path: 'overview.dgc' })])
    );
    expect(files.folders).toEqual(
      expect.arrayContaining([expect.objectContaining({ path: 'current-state' })])
    );
  });

  test('project file routes create, read, relocate, and delete files', async ({ orpc }) => {
    const created = await createProject(orpc, { name: 'File Project' });
    const projectId = created.id;

    const writeResult = await orpc.projects.saveFile({
      params: { workspace: 'default', id: projectId },
      query: { path: 'flows/login-sequence.dgc' },
      body: minimalDiagramDocument('Login Sequence')
    });

    expect(writeResult).toMatchObject({
      project_id: projectId,
      path: 'flows/login-sequence.dgc',
      name: 'Login Sequence'
    });

    const readResult = await orpc.projects.getFileContent({
      params: { workspace: 'default', id: projectId },
      query: { path: 'flows/login-sequence.dgc' }
    });

    expect(readResult).toEqual(minimalDiagramDocument('Login Sequence'));

    const relocateResult = await orpc.projects.relocateFile({
      params: { workspace: 'default', id: projectId },
      query: { path: 'flows/login-sequence.dgc' },
      body: { newPath: 'archive/auth-sequence.json' }
    });

    expect(relocateResult).toMatchObject({
      project_id: projectId,
      path: 'archive/auth-sequence.json',
      name: 'auth-sequence'
    });
    // Links reference files by id, so relocating must not change it
    expect(relocateResult.id).toBe(writeResult.id);

    const relocatedReadResult = await orpc.projects.getFileContent({
      params: { workspace: 'default', id: projectId },
      query: { path: 'archive/auth-sequence.json' }
    });

    expect(relocatedReadResult).toEqual({ name: 'auth-sequence', diagrams: [] });

    const deleteResult = await orpc.projects.deleteFile({
      params: { workspace: 'default', id: projectId },
      query: { path: 'archive/auth-sequence.json' }
    });

    expect(deleteResult).toEqual({ success: true });
  });

  test('project folder routes create, rename, and delete folders', async ({ orpc }) => {
    const created = await createProject(orpc, { name: 'Folder Project' });
    const projectId = created.id;

    const createResult = await orpc.projects.createFolder({
      params: { workspace: 'default', id: projectId },
      body: { path: 'drafts' }
    });

    expect(createResult).toMatchObject({ success: true, path: 'drafts' });

    const renameResult = await orpc.projects.renameFolder({
      params: { workspace: 'default', id: projectId },
      body: { oldPath: 'drafts', newPath: 'review' }
    });

    expect(renameResult).toMatchObject({ success: true, count: 1 });

    const deleteFolderResult = await orpc.projects.deleteFolder({
      params: { workspace: 'default', id: projectId },
      query: { path: 'review' }
    });

    expect(deleteFolderResult).toMatchObject({ success: true, count: 1 });
  });

  test('project content routes accept project public ids', async ({ orpc }) => {
    const created = await createProject(orpc, { name: 'Public Id Content Project' });
    const projectId = created.public_id;

    const folderResult = await orpc.projects.createFolder({
      params: { workspace: 'default', id: projectId },
      body: { path: 'docs' }
    });
    expect(folderResult).toMatchObject({ success: true, path: 'docs' });

    const markdownResult = await orpc.projects.createProjectMarkdown({
      params: { workspace: 'default', id: projectId },
      body: { name: 'Architecture overview', folder: 'docs' }
    });
    expect(markdownResult).toMatchObject({
      project_id: created.id,
      path: 'docs/Architecture overview.md',
      type: 'markdown'
    });

    const diagramResult = await orpc.projects.saveFile({
      params: { workspace: 'default', id: projectId },
      query: { path: 'docs/overview.json' },
      body: minimalDiagramDocument('Overview')
    });
    expect(diagramResult).toMatchObject({
      project_id: created.id,
      path: 'docs/overview.json',
      name: 'Overview'
    });

    const files = await orpc.projects.listFiles({
      params: { workspace: 'default', id: projectId }
    });
    expect(files.folders).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path: 'docs',
          files: expect.arrayContaining([
            expect.objectContaining({ path: 'docs/Architecture overview.md', type: 'markdown' }),
            expect.objectContaining({ path: 'docs/overview.json', type: 'diagram' })
          ])
        })
      ])
    );
  });

  test('saving markdown updates the document name from the first h1 without renaming the path', async ({
    orpc
  }) => {
    const created = await createProject(orpc, { name: 'Markdown Title Project' });

    const markdownResult = await orpc.projects.createProjectMarkdown({
      params: { workspace: 'default', id: created.public_id },
      body: { name: 'Untitled document' }
    });

    const saved = await orpc.projects.saveMarkdownContent({
      params: { workspace: 'default', nodeId: markdownResult.id },
      body: {
        base_revision: await getMarkdownRevision(orpc, {
          workspace: 'default',
          nodeId: markdownResult.id
        }),
        body: '# Architecture Decision\n\nDetails',
        name: 'Architecture Decision'
      }
    });

    expect(saved).toMatchObject({
      id: markdownResult.id,
      name: 'Architecture Decision',
      path: 'Untitled document.md',
      type: 'markdown'
    });

    const savedWithoutHeading = await orpc.projects.saveMarkdownContent({
      params: { workspace: 'default', nodeId: markdownResult.id },
      body: {
        base_revision: await getMarkdownRevision(orpc, {
          workspace: 'default',
          nodeId: markdownResult.id
        }),
        body: 'No heading anymore'
      }
    });

    expect(savedWithoutHeading).toMatchObject({
      id: markdownResult.id,
      name: 'Architecture Decision',
      path: 'Untitled document.md',
      type: 'markdown'
    });
  });

  test('requires explicit migrations and preserves complete typed revision state', async ({
    orpc
  }) => {
    const suffix = Date.now().toString();
    const firstType = await orpc.documents.documentTypes.create({
      params: { workspace: 'default' },
      body: {
        name: `Migration status ${suffix}`,
        description: '',
        fields: [
          {
            id: 'status',
            name: 'Status',
            type: 'enum',
            requirement: 'required',
            enumOptions: [{ value: 'proposed', label: 'Proposed' }],
            retired: false
          }
        ]
      }
    });
    const secondType = await orpc.documents.documentTypes.create({
      params: { workspace: 'default' },
      body: {
        name: `Migration decision ${suffix}`,
        description: '',
        fields: [
          {
            id: 'decision',
            name: 'Decision',
            type: 'text',
            requirement: 'required',
            retired: false
          }
        ]
      }
    });
    const project = await createProject(orpc, { name: `Typed migration ${suffix}` });
    const document = await orpc.projects.createProjectMarkdown({
      params: { workspace: 'default', id: project.public_id },
      body: { name: 'Migration document' }
    });

    await expect(
      orpc.projects.saveMarkdownContent({
        params: { workspace: 'default', nodeId: document.id },
        body: {
          base_revision: await getMarkdownRevision(orpc, {
            workspace: 'default',
            nodeId: document.id
          }),
          body: '# Draft',
          document_type_id: firstType.id,
          metadata: { status: 'proposed' }
        }
      })
    ).rejects.toThrow('explicit migration');

    await orpc.projects.migrateMarkdownContent({
      params: { workspace: 'default', nodeId: document.id },
      body: {
        base_revision: await getMarkdownRevision(orpc, {
          workspace: 'default',
          nodeId: document.id
        }),

        body: '# Draft',
        name: 'Draft',
        document_type_id: firstType.id,
        metadata: { status: 'proposed' }
      }
    });

    await expect(
      orpc.projects.migrateMarkdownContent({
        params: { workspace: 'default', nodeId: document.id },
        body: {
          base_revision: await getMarkdownRevision(orpc, {
            workspace: 'default',
            nodeId: document.id
          }),

          body: '# Decision',
          document_type_id: secondType.id,
          metadata: { status: 'proposed' }
        }
      })
    ).rejects.toThrow('not part of this document type');

    await orpc.projects.migrateMarkdownContent({
      params: { workspace: 'default', nodeId: document.id },
      body: {
        base_revision: await getMarkdownRevision(orpc, {
          workspace: 'default',
          nodeId: document.id
        }),

        body: '# Decision',
        name: 'Decision',
        document_type_id: secondType.id,
        metadata: { decision: 'Approved' }
      }
    });

    await expect(
      orpc.projects.migrateMarkdownContent({
        params: { workspace: 'default', nodeId: document.id },
        body: {
          base_revision: await getMarkdownRevision(orpc, {
            workspace: 'default',
            nodeId: document.id
          }),
          body: '# Untyped',
          document_type_id: null,
          metadata: { decision: 'Approved' }
        }
      })
    ).rejects.toThrow('Remove all metadata');

    await orpc.projects.migrateMarkdownContent({
      params: { workspace: 'default', nodeId: document.id },
      body: {
        base_revision: await getMarkdownRevision(orpc, {
          workspace: 'default',
          nodeId: document.id
        }),
        body: '# Untyped',
        name: 'Untyped',
        document_type_id: null,
        metadata: {}
      }
    });

    const revisions = await orpc.projects.listMarkdownRevisions({
      params: { workspace: 'default', nodeId: document.id }
    });
    expect(revisions).toHaveLength(3);
    expect(revisions[0]).toMatchObject({
      title: 'Untyped',
      document_type_id: null,
      metadata: {}
    });
    const typedRevision = await orpc.projects.getMarkdownRevision({
      params: { workspace: 'default', nodeId: document.id, revisionId: revisions[1]!.id }
    });
    expect(typedRevision).toMatchObject({
      title: 'Decision',
      body: '# Decision',
      document_type_id: secondType.id,
      metadata: { decision: 'Approved' }
    });
  });

  test('rejects orphaned metadata and records unchanged saves as revisions', async ({ orpc }) => {
    const suffix = Date.now().toString();
    const type = await orpc.documents.documentTypes.create({
      params: { workspace: 'default' },
      body: {
        name: `Metadata validation ${suffix}`,
        description: '',
        fields: [
          { id: 'status', name: 'Status', type: 'text', requirement: 'optional', retired: false }
        ]
      }
    });
    const project = await createProject(orpc, { name: `Metadata validation ${suffix}` });

    await expect(
      orpc.projects.saveNewMarkdownContent({
        params: { workspace: 'default' },
        body: {
          scope: 'project',
          project_id: project.id,
          name: 'Invalid untyped document',
          body: '# Invalid',
          document_type_id: null,
          metadata: { orphaned: 'value' }
        }
      })
    ).rejects.toThrow("Metadata field 'orphaned' is not part of this document type");

    const document = await orpc.projects.createProjectMarkdown({
      params: { workspace: 'default', id: project.public_id },
      body: { name: 'Metadata validation document' }
    });
    await orpc.projects.migrateMarkdownContent({
      params: { workspace: 'default', nodeId: document.id },
      body: {
        base_revision: await getMarkdownRevision(orpc, {
          workspace: 'default',
          nodeId: document.id
        }),

        body: '# Draft',
        document_type_id: type.id,
        metadata: { status: 'draft' }
      }
    });

    await expect(
      orpc.projects.saveMarkdownContent({
        params: { workspace: 'default', nodeId: document.id },
        body: {
          base_revision: await getMarkdownRevision(orpc, {
            workspace: 'default',
            nodeId: document.id
          }),

          body: '# Draft',
          document_type_id: type.id,
          metadata: { status: 'draft', orphaned: 'value' }
        }
      })
    ).rejects.toThrow("Metadata field 'orphaned' is not part of this document type");

    await orpc.projects.saveMarkdownContent({
      params: { workspace: 'default', nodeId: document.id },
      body: {
        base_revision: await getMarkdownRevision(orpc, {
          workspace: 'default',
          nodeId: document.id
        }),
        body: '# Draft',
        document_type_id: type.id,
        metadata: { status: 'draft' }
      }
    });
    const revisions = await orpc.projects.listMarkdownRevisions({
      params: { workspace: 'default', nodeId: document.id }
    });
    expect(revisions).toHaveLength(2);
  });

  test('rejects saving a new markdown document with a name already in use', async ({ orpc }) => {
    const project = await createProject(orpc, { name: `Duplicate names ${Date.now()}` });
    const body = {
      scope: 'project' as const,
      project_id: project.id,
      name: 'Same name',
      body: '# One',
      document_type_id: null,
      metadata: {}
    };

    await orpc.projects.saveNewMarkdownContent({ params: { workspace: 'default' }, body });

    await expect(
      orpc.projects.saveNewMarkdownContent({
        params: { workspace: 'default' },
        body: { ...body, body: '# Two' }
      })
    ).rejects.toThrow("A document named 'Same name' already exists here");
  });

  test('blocks restoring a revision that fails the current type requirements', async ({ orpc }) => {
    const suffix = Date.now().toString();
    const type = await orpc.documents.documentTypes.create({
      params: { workspace: 'default' },
      body: {
        name: `Restore review ${suffix}`,
        description: '',
        fields: [
          { id: 'status', name: 'Status', type: 'text', requirement: 'optional', retired: false }
        ]
      }
    });
    const project = await createProject(orpc, { name: `Restore review ${suffix}` });
    const document = await orpc.projects.createProjectMarkdown({
      params: { workspace: 'default', id: project.public_id },
      body: { name: 'Restore review' }
    });
    await orpc.projects.migrateMarkdownContent({
      params: { workspace: 'default', nodeId: document.id },
      body: {
        base_revision: await getMarkdownRevision(orpc, {
          workspace: 'default',
          nodeId: document.id
        }),
        body: '# Old',
        document_type_id: type.id,
        metadata: {}
      }
    });
    const revisions = await orpc.projects.listMarkdownRevisions({
      params: { workspace: 'default', nodeId: document.id }
    });

    await orpc.documents.documentTypes.update({
      params: { workspace: 'default', id: type.id },
      body: {
        name: type.name,
        description: type.description,
        fields: [
          { id: 'status', name: 'Status', type: 'text', requirement: 'required', retired: false }
        ]
      }
    });

    await expect(
      orpc.projects.restoreMarkdownRevision({
        params: { workspace: 'default', nodeId: document.id, revisionId: revisions[0]!.id }
      })
    ).rejects.toThrow('requires metadata review');
  });

  test('markdown revisions can be listed, fetched, and restored for project content', async ({
    orpc
  }) => {
    const created = await createProject(orpc, { name: 'Markdown History Project' });
    const markdownResult = await orpc.projects.createProjectMarkdown({
      params: { workspace: 'default', id: created.public_id },
      body: { name: 'ADR' }
    });

    await orpc.projects.saveMarkdownContent({
      params: { workspace: 'default', nodeId: markdownResult.id },
      body: {
        base_revision: await getMarkdownRevision(orpc, {
          workspace: 'default',
          nodeId: markdownResult.id
        }),
        body: '# First title\n\nFirst body',
        name: 'First title'
      }
    });
    await orpc.projects.saveMarkdownContent({
      params: { workspace: 'default', nodeId: markdownResult.id },
      body: {
        base_revision: await getMarkdownRevision(orpc, {
          workspace: 'default',
          nodeId: markdownResult.id
        }),
        body: '# Second title\n\nSecond body',
        name: 'Second title'
      }
    });

    const revisions = await orpc.projects.listMarkdownRevisions({
      params: { workspace: 'default', nodeId: markdownResult.id }
    });

    expect(revisions).toHaveLength(2);
    expect(revisions[0]).toMatchObject({
      revision_number: 2,
      title: 'Second title'
    });
    expect(revisions[1]).toMatchObject({
      revision_number: 1,
      title: 'First title'
    });

    const firstRevision = await orpc.projects.getMarkdownRevision({
      params: { workspace: 'default', nodeId: markdownResult.id, revisionId: revisions[1]!.id }
    });

    expect(firstRevision.body).toContain('First body');

    const restored = await orpc.projects.restoreMarkdownRevision({
      params: { workspace: 'default', nodeId: markdownResult.id, revisionId: revisions[1]!.id }
    });

    expect(restored).toMatchObject({
      id: markdownResult.id,
      name: 'First title'
    });

    const restoredContent = await orpc.projects.getMarkdownContent({
      params: { workspace: 'default', nodeId: markdownResult.id }
    });
    expect(restoredContent.body).toContain('First body');

    const revisionsAfterRestore = await orpc.projects.listMarkdownRevisions({
      params: { workspace: 'default', nodeId: markdownResult.id }
    });
    expect(revisionsAfterRestore[0]).toMatchObject({
      revision_number: 3,
      title: 'First title',
      restored_from_revision_id: revisions[1]!.id
    });
  });

  test('workspace markdown revisions can be created and restored', async ({ orpc }) => {
    const markdownResult = await orpc.projects.createWorkspaceMarkdown({
      params: { workspace: 'default' },
      body: { name: 'Workspace wiki' }
    });

    await orpc.projects.saveMarkdownContent({
      params: { workspace: 'default', nodeId: markdownResult.id },
      body: {
        base_revision: await getMarkdownRevision(orpc, {
          workspace: 'default',
          nodeId: markdownResult.id
        }),
        body: '# Workspace title\n\nAlpha',
        name: 'Workspace title'
      }
    });
    await orpc.projects.saveMarkdownContent({
      params: { workspace: 'default', nodeId: markdownResult.id },
      body: {
        base_revision: await getMarkdownRevision(orpc, {
          workspace: 'default',
          nodeId: markdownResult.id
        }),
        body: '# Workspace title\n\nBeta',
        name: 'Workspace title'
      }
    });

    const revisions = await orpc.projects.listMarkdownRevisions({
      params: { workspace: 'default', nodeId: markdownResult.id }
    });
    expect(revisions).toHaveLength(2);

    await orpc.projects.restoreMarkdownRevision({
      params: { workspace: 'default', nodeId: markdownResult.id, revisionId: revisions[1]!.id }
    });

    const restoredContent = await orpc.projects.getMarkdownContent({
      params: { workspace: 'default', nodeId: markdownResult.id }
    });
    expect(restoredContent.body).toContain('Alpha');
  });

  test('markdown attachments can be uploaded through the markdown page endpoint', async ({
    orpc,
    server,
    auth
  }) => {
    const created = await createProject(orpc, { name: 'Attachment Project' });
    const markdownResult = await orpc.projects.createProjectMarkdown({
      params: { workspace: 'default', id: created.public_id },
      body: { name: 'Architecture overview', folder: 'docs' }
    });

    const uploaded = await uploadMarkdownAttachment(
      server.baseUrl,
      auth,
      markdownResult.id,
      'notes.txt',
      'attachment body'
    );

    expect(uploaded).toMatchObject({
      type: 'file',
      name: 'notes.txt',
      original_filename: 'notes.txt',
      mime_type: 'text/plain',
      path: 'docs/Architecture overview/__attachments/notes.txt'
    });

    const markdownContent = await orpc.projects.getMarkdownContent({
      params: { workspace: 'default', nodeId: markdownResult.id }
    });

    expect(markdownContent.attachments).toEqual([
      expect.objectContaining({
        id: uploaded.id,
        type: 'file',
        path: 'docs/Architecture overview/__attachments/notes.txt'
      })
    ]);
  });
});

entityTest.describe('entity content routes', () => {
  entityTest('entity content routes accept entity public ids', async ({ orpc }) => {
    const entity = await orpc.entities.create({
      params: { workspace: 'default' },
      body: {
        _schemaId: '00000000-0000-0000-0000-000000000004',
        _name: 'Entity Content Host',
        _namespace: 'default',
        api_type: 'openapi',
        protocols: ['https-rest'],
        system: [systemId]
      } as never
    });

    const entityId = entity._publicId;

    const folderResult = await orpc.projects.createEntityFolder({
      params: { workspace: 'default', entityId },
      body: { path: 'docs' }
    });
    expect(folderResult).toMatchObject({ success: true, path: 'docs' });

    const markdownResult = await orpc.projects.createEntityMarkdown({
      params: { workspace: 'default', entityId },
      body: { name: 'Architecture overview', folder: 'docs' }
    });
    expect(markdownResult).toMatchObject({
      project_id: null,
      path: 'docs/Architecture overview.md',
      type: 'markdown'
    });

    const diagramResult = await orpc.projects.createEntityFile({
      params: { workspace: 'default', entityId },
      query: { path: 'docs/overview.json' },
      body: minimalDiagramDocument('Overview') as never
    });
    expect(diagramResult).toMatchObject({
      project_id: null,
      path: 'docs/overview.json',
      name: 'Overview',
      type: 'diagram'
    });

    const files = await orpc.projects.listEntityFiles({
      params: { workspace: 'default', entityId }
    });
    expect(files.folders).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path: 'docs',
          files: expect.arrayContaining([
            expect.objectContaining({ path: 'docs/Architecture overview.md', type: 'markdown' }),
            expect.objectContaining({ path: 'docs/overview.json', type: 'diagram' })
          ])
        })
      ])
    );
  });

  entityTest('entity markdown revisions can be created and restored', async ({ orpc }) => {
    const entity = await orpc.entities.create({
      params: { workspace: 'default' },
      body: {
        _schemaId: '00000000-0000-0000-0000-000000000004',
        _name: 'Entity Revision Host',
        _namespace: 'default',
        api_type: 'openapi',
        protocols: ['https-rest'],
        system: [systemId]
      } as never
    });

    const markdownResult = await orpc.projects.createEntityMarkdown({
      params: { workspace: 'default', entityId: entity._publicId },
      body: { name: 'Entity wiki' }
    });

    await orpc.projects.saveMarkdownContent({
      params: { workspace: 'default', nodeId: markdownResult.id },
      body: {
        base_revision: await getMarkdownRevision(orpc, {
          workspace: 'default',
          nodeId: markdownResult.id
        }),
        body: '# Entity title\n\nOne',
        name: 'Entity title'
      }
    });
    await orpc.projects.saveMarkdownContent({
      params: { workspace: 'default', nodeId: markdownResult.id },
      body: {
        base_revision: await getMarkdownRevision(orpc, {
          workspace: 'default',
          nodeId: markdownResult.id
        }),
        body: '# Entity title\n\nTwo',
        name: 'Entity title'
      }
    });

    const revisions = await orpc.projects.listMarkdownRevisions({
      params: { workspace: 'default', nodeId: markdownResult.id }
    });
    expect(revisions).toHaveLength(2);

    await orpc.projects.restoreMarkdownRevision({
      params: { workspace: 'default', nodeId: markdownResult.id, revisionId: revisions[1]!.id }
    });

    const restoredContent = await orpc.projects.getMarkdownContent({
      params: { workspace: 'default', nodeId: markdownResult.id }
    });
    expect(restoredContent.body).toContain('One');
  });
});
