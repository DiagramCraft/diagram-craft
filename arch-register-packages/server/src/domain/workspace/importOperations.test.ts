import { beforeEach, describe, expect, it, vi } from 'vitest';
import { buildAuthorizationContext, type AuthorizationContext } from '@arch-register/permissions';
import { workspaceCapabilitySchema } from '@arch-register/api-types/common';

const hasWorkspaceCapability = vi.fn();

vi.mock('@arch-register/permissions', async importOriginal => {
  const actual = await importOriginal<typeof import('@arch-register/permissions')>();
  return {
    ...actual,
    PermissionChecker: class {
      hasWorkspaceCapability(...args: Parameters<typeof hasWorkspaceCapability>) {
        return hasWorkspaceCapability(...args);
      }
      hasRelationOwnerAction() {
        return false;
      }
    }
  };
});

vi.mock('../../utils/logger', () => ({
  createLogger: () => ({
    trace: vi.fn(),
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn()
  })
}));

import { exportWorkspace } from './exportOperations';
import { parseImport } from './importParseOperations';
import { executeImport } from './importExecutionOperations';
import { buildImportPlan } from './importPlanningOperations';
import {
  importContentNodes,
  importDocuments,
  importEntities,
  importConfig,
  importRelations,
  importSchemas
} from './importAppliers';
import type { ExportDataType } from './exportTypes';

const makeAuthCtx = (): AuthorizationContext => ({ userId: 'user-1' }) as AuthorizationContext;

const makeDb = () =>
  ({
    workspace: {
      getWorkspace: vi.fn(async () => ({
        id: 'workspace-1',
        name: 'Workspace',
        url_slug: 'workspace',
        short_code: 'WS',
        color: '',
        description: '',
        created_at: new Date(),
        updated_at: new Date()
      })),
      listLifecycleStates: vi.fn(async () => []),
      listTeams: vi.fn(async () => []),
      listCustomWorkspaceRoles: vi.fn(async () => []),
      allocatePublicId: vi.fn(async () => 1),
      replaceLifecycleStates: vi.fn(async rows => rows),
      replaceTeams: vi.fn(async rows => rows),
      updateCustomWorkspaceRole: vi.fn(async (_ws, _id, input) => ({
        id: _id,
        workspace: _ws,
        ...input
      })),
      createCustomWorkspaceRole: vi.fn(async input => input),
      registerPublicIdPrefix: vi.fn(async () => {}),
      updatePublicIdPrefix: vi.fn(async () => {}),
      deletePublicIdPrefix: vi.fn(async () => {})
    },
    auth: {
      getUser: vi.fn(async () => ({ email: 'user@example.com', display_name: 'User' }))
    },
    catalog: {
      listSchemas: vi.fn(async () => []),
      getSchema: vi.fn(async () => null),
      listSharedFieldGroups: vi.fn(async () => []),
      createSharedFieldGroup: vi.fn(async input => input),
      updateSharedFieldGroup: vi.fn(async (_ws, _id, input) => ({
        id: _id,
        workspace: _ws,
        ...input
      })),
      listEntities: vi.fn(async () => []),
      getEntity: vi.fn(async () => null),
      createSchema: vi.fn(async input => input),
      updateSchema: vi.fn(async (_ws, _id, input) => ({
        id: _id,
        workspace: _ws,
        created_at: new Date(),
        ...input
      })),
      createEntity: vi.fn(async input => input),
      createEntityVersion: vi.fn(async input => input),
      pruneAutosaveVersions: vi.fn(async () => {}),
      updateEntity: vi.fn(async (_ws, _id, input) => ({
        id: _id,
        workspace: _ws,
        public_id: _id,
        created_at: new Date(),
        ...input
      }))
    },
    document: {
      listDocumentTypes: vi.fn(async () => []),
      getDocumentType: vi.fn(async () => null),
      createDocumentType: vi.fn(async input => input),
      updateDocumentType: vi.fn(async (_workspace, _id, input) => input),
      archiveDocumentType: vi.fn(async () => {}),
      listDocumentTemplates: vi.fn(async () => []),
      createDocumentTemplate: vi.fn(async input => input),
      updateDocumentTemplate: vi.fn(async (_workspace, _id, input) => input),
      archiveDocumentTemplate: vi.fn(async () => {}),
      upsertDocumentMetadata: vi.fn(async () => {}),
      listDocumentLinks: vi.fn(async () => []),
      replaceDocumentLinks: vi.fn(async () => {})
    },
    project: {
      projects: {
        listProjects: vi.fn(async () => []),
        createProject: vi.fn(async input => input),
        updateProject: vi.fn(async (_ws, _id, input) => ({
          id: _id,
          workspace: _ws,
          public_id: _id,
          owner_name: null,
          created_at: new Date(),
          updated_at: new Date(),
          ...input
        }))
      },
      contentNodes: {
        listAllContentNodes: vi.fn(async () => []),
        upsertContentNode: vi.fn(async input => ({
          id: input.id ?? 'generated-id',
          workspace: input.workspace,
          project_id: input.project_id ?? null,
          entity_id: input.entity_id ?? null,
          parent_id: input.parent_id ?? null,
          path: input.path,
          name: input.name,
          role: input.role ?? null,
          type: input.type ?? 'diagram',
          size_bytes: input.size_bytes,
          comment_count: input.comment_count,
          unresolved_comment_count: input.unresolved_comment_count,
          is_template: false,
          is_workspace_template: false,
          preview_svg: null,
          created_at: new Date(),
          updated_at: new Date(),
          created_by: null,
          updated_by: null,
          mime_type: null,
          original_filename: null
        })),
        updateContentNodeDerivedData: vi.fn(async () => {}),
        updateWorkspaceContentNodeDerivedData: vi.fn(async () => {}),
        updateContentNodeTemplateStatus: vi.fn(async () => {})
      },
      markdownRevisions: {
        createMarkdownRevision: vi.fn(async input => input)
      }
    },
    governanceCaseConfig: {
      listCaseConfig: vi.fn(async () => []),
      listCaseConfigForKind: vi.fn(async () => []),
      upsertCaseConfig: vi.fn(async input => input)
    }
  }) as any;

describe('workspace export/import guards', () => {
  beforeEach(() => {
    hasWorkspaceCapability.mockReset();
    hasWorkspaceCapability.mockReturnValue(true);
  });

  it('imports every capability accepted by the canonical API schema', async () => {
    const db = makeDb();
    const capabilities = [...workspaceCapabilitySchema.options];

    await importConfig(
      db,
      'workspace-1',
      {
        lifecycle_states: [],
        teams: [],
        roles: [
          {
            id: 'role-1',
            name: 'Complete role',
            description: '',
            tone: '#123456',
            capabilities
          }
        ]
      },
      true,
      {},
      {
        schemas: new Map(),
        shared_field_groups: new Map(),
        relation_schemas: new Map(),
        entities: new Map(),
        relations: new Map(),
        teams: new Map(),
        lifecycle_states: new Map(),
        projects: new Map(),
        content_nodes: new Map()
      }
    );

    expect(db.workspace.createCustomWorkspaceRole).toHaveBeenCalledWith(
      expect.objectContaining({ capabilities })
    );
  });

  it('rejects unknown capabilities during import before writing the role', async () => {
    const db = makeDb();

    await expect(
      importConfig(
        db,
        'workspace-1',
        {
          lifecycle_states: [],
          teams: [],
          roles: [
            {
              id: 'role-1',
              name: 'Invalid role',
              description: '',
              tone: '#123456',
              capabilities: ['not-a-capability']
            }
          ]
        },
        true,
        {},
        {
          schemas: new Map(),
          shared_field_groups: new Map(),
          relation_schemas: new Map(),
          entities: new Map(),
          relations: new Map(),
          teams: new Map(),
          lifecycle_states: new Map(),
          projects: new Map(),
          content_nodes: new Map()
        }
      )
    ).rejects.toMatchObject({
      status: 400,
      message: 'Import contains an unknown workspace capability'
    });

    expect(db.workspace.createCustomWorkspaceRole).not.toHaveBeenCalled();
  });

  it('requires ws.settings for workspace export', async () => {
    hasWorkspaceCapability.mockImplementation((_ctx, capability) => capability === 'ent.propose');

    await expect(
      exportWorkspace(makeDb(), undefined, makeAuthCtx(), 'workspace-1', { include: ['config'] })
    ).rejects.toMatchObject({ status: 403 });
  });

  describe('permissions at execution time', () => {
    const makeStorage = () => ({
      write: vi.fn(),
      read: vi.fn(),
      delete: vi.fn(),
      deleteAll: vi.fn(),
      stageWrite: vi.fn()
    });
    const options = (include: any[]) => ({
      import_id: 'import-1',
      include,
      conflict_resolutions: {},
      preserve_ids: false,
      update_references: true
    });
    const data = {
      projects: [
        {
          id: 'project-old',
          name: 'Imported project',
          description: '',
          owner: null,
          status: 'active',
          color: null
        }
      ],
      applications: {
        applications: [],
        home_dashboards: []
      }
    } as any;

    it.each([
      ['projects', 'proj.create', { projects: data.projects }],
      ['applications', 'ws.settings', { applications: data.applications }]
    ])(
      'rejects %s import when %s was revoked after preview',
      async (section, capability, sectionData) => {
        const db = makeDb();
        db.transaction = vi.fn();
        const storage = makeStorage();

        // Preview succeeds with all permissions...
        hasWorkspaceCapability.mockImplementation((_ctx, cap) => cap !== capability);
        // ...but permissions are revoked by execution time
        await expect(
          executeImport(
            db,
            storage as any,
            makeAuthCtx(),
            'workspace-1',
            options([section]),
            sectionData
          )
        ).rejects.toMatchObject({ status: 403 });

        expect(db.transaction).not.toHaveBeenCalled();
        expect(storage.write).not.toHaveBeenCalled();
        expect(storage.stageWrite).not.toHaveBeenCalled();
      }
    );

    it('rejects the whole import when any selected section is denied', async () => {
      hasWorkspaceCapability.mockImplementation((_ctx, cap) => cap !== 'ws.settings');
      const db = makeDb();
      db.transaction = vi.fn();
      const storage = makeStorage();

      await expect(
        executeImport(
          db,
          storage as any,
          makeAuthCtx(),
          'workspace-1',
          options(['projects', 'applications']),
          data
        )
      ).rejects.toMatchObject({ status: 403 });

      expect(db.transaction).not.toHaveBeenCalled();
      expect(storage.stageWrite).not.toHaveBeenCalled();
    });

    it('does not reject for denied sections that are not selected', async () => {
      hasWorkspaceCapability.mockImplementation((_ctx, cap) => cap !== 'ws.settings');

      const result = await executeImport(
        makeDb(),
        undefined,
        makeAuthCtx(),
        'workspace-1',
        options(['projects']),
        { projects: data.projects }
      );

      expect(result.errors).toEqual([]);
      expect(result.success).toBe(true);
    });
  });

  describe('importing a subset of a previewed archive', () => {
    const manifest = (export_options: ExportDataType[]) => ({
      version: '1.0',
      format: 'zip-multi-file' as const,
      exported_at: '2026-01-01T00:00:00.000Z',
      exported_by: 'User',
      source_workspace: { id: 'source', name: 'Source', url_slug: 'source' },
      export_options,
      files: {},
      statistics: {
        entity_count: 0,
        project_count: 0,
        schema_count: 0,
        content_node_count: 0,
        total_content_size_bytes: 0
      },
      checksums: {}
    });
    const options = (include: ExportDataType[]) => ({
      import_id: 'import-1',
      include,
      conflict_resolutions: {},
      preserve_ids: false,
      update_references: true
    });

    it('imports one independent section without resolving conflicts in the others', async () => {
      const db = makeDb();
      db.catalog.listSchemas.mockResolvedValue([
        { id: 'schema-existing', name: 'Service', fields: [] }
      ]);
      const data = {
        schemas: [
          {
            id: 'schema-old',
            name: 'Service',
            fields: [],
            color: null,
            icon: null,
            default_owner: null,
            key_prefix: null
          }
        ],
        projects: [
          {
            id: 'project-old',
            name: 'Imported project',
            description: '',
            owner: null,
            status: 'active' as const,
            color: null
          }
        ]
      };

      const preview = await parseImport(
        db,
        makeAuthCtx(),
        'workspace-1',
        manifest(['schemas', 'projects']),
        data
      );
      expect(preview.valid).toBe(true);
      expect(preview.conflicts).toEqual([expect.objectContaining({ item_id: 'schema-old' })]);

      const result = await executeImport(
        db,
        undefined,
        makeAuthCtx(),
        'workspace-1',
        options(['projects']),
        data
      );

      expect(result.errors).toEqual([]);
      expect(result.success).toBe(true);
      expect(Object.keys(result.imported)).toEqual(['projects']);
      expect(db.project.projects.createProject).toHaveBeenCalledOnce();
      expect(db.catalog.createSchema).not.toHaveBeenCalled();
      expect(db.catalog.updateSchema).not.toHaveBeenCalled();
    });

    it('rejects a selection that omits a required section before writing', async () => {
      const db = makeDb();
      db.transaction = vi.fn();
      db.relation = {
        listRelations: vi.fn(async () => ({ items: [] })),
        listRelationSchemas: vi.fn(async () => [
          { id: 'depends-on', name: 'Depends on', fields: [] }
        ])
      };
      const entity = (id: string) => ({ id, name: id, slug: id, schema_id: 'schema', data: {} });

      const result = await executeImport(
        db,
        undefined,
        makeAuthCtx(),
        'workspace-1',
        options(['relations']),
        {
          entities: [entity('entity-in'), entity('entity-out')] as any,
          relations: [
            {
              id: 'relation-old',
              schema_id: 'depends-on',
              in_entity_id: 'entity-in',
              out_entity_id: 'entity-out',
              data: {}
            }
          ] as any
        }
      );

      expect(result.success).toBe(false);
      expect(result.failure?.stage).toBe('planning');
      expect(db.transaction).not.toHaveBeenCalled();
    });
  });

  it('requires ws.settings for content node import parsing', async () => {
    hasWorkspaceCapability.mockImplementation((_ctx, capability) => capability !== 'ws.settings');

    const result = await parseImport(
      makeDb(),
      makeAuthCtx(),
      'workspace-1',
      {
        version: '1.0',
        format: 'zip-multi-file',
        exported_at: '2026-01-01T00:00:00.000Z',
        exported_by: 'User',
        source_workspace: { id: 'source', name: 'Source', url_slug: 'source' },
        export_options: ['content_nodes'],
        files: {},
        statistics: {
          entity_count: 0,
          project_count: 0,
          schema_count: 0,
          content_node_count: 1,
          total_content_size_bytes: 0
        },
        checksums: {}
      },
      {
        content_nodes: [
          {
            id: 'node-1',
            project_id: null,
            entity_id: null,
            parent_id: null,
            path: 'root',
            name: 'root',
            type: 'folder',
            size_bytes: 0,
            is_template: false,
            is_workspace_template: false
          }
        ]
      }
    );

    expect(result.valid).toBe(false);
    expect(result.errors).toContain('You do not have permission to import content nodes');
  });

  it('reports unresolved field groups during schema import planning', async () => {
    hasWorkspaceCapability.mockReturnValue(true);
    const result = await parseImport(
      makeDb(),
      makeAuthCtx(),
      'workspace-1',
      {
        version: '1.0',
        format: 'zip-multi-file',
        exported_at: '2026-01-01T00:00:00.000Z',
        exported_by: 'User',
        source_workspace: { id: 'source', name: 'Source', url_slug: 'source' },
        export_options: ['schemas'],
        files: {},
        statistics: {
          entity_count: 0,
          project_count: 0,
          schema_count: 1,
          content_node_count: 0,
          total_content_size_bytes: 0
        },
        checksums: {}
      },
      {
        schemas: [
          {
            id: 'source-schema',
            name: 'Service',
            fields: [{ id: 'secret', name: 'Secret', type: 'text', groupId: 'deleted-group' }],
            groups: [],
            color: null,
            icon: null,
            default_owner: null,
            key_prefix: null
          }
        ]
      }
    );

    expect(result.valid).toBe(false);
    expect(result.errors).toContain(
      "Schema 'Service' field 'Secret' references missing field group 'deleted-group'"
    );
  });

  it('diagnoses document templates that reference an unavailable type', async () => {
    hasWorkspaceCapability.mockReturnValue(true);
    const result = await parseImport(
      makeDb(),
      makeAuthCtx(),
      'workspace-1',
      {
        version: '1.0',
        format: 'zip-multi-file',
        exported_at: '2026-01-01T00:00:00.000Z',
        exported_by: 'User',
        source_workspace: { id: 'source', name: 'Source', url_slug: 'source' },
        export_options: ['documents'],
        files: {},
        statistics: {
          entity_count: 0,
          project_count: 0,
          schema_count: 0,
          content_node_count: 0,
          total_content_size_bytes: 0
        },
        checksums: {}
      },
      {
        documents: {
          types: [],
          templates: [
            {
              id: 'template-1',
              workspace: 'source',
              project_id: null,
              name: 'Missing type template',
              body: '# Template',
              document_type_id: 'missing-type',
              metadata_defaults: {},
              archived: false,
              created_at: '2026-01-01T00:00:00.000Z',
              updated_at: '2026-01-01T00:00:00.000Z'
            }
          ],
          metadata: [],
          revisions: []
        }
      }
    );

    expect(result.diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'missing_reference',
          item_id: 'template-1',
          message: expect.stringContaining("references document type 'missing-type'")
        })
      ])
    );
    expect(result.warnings).toEqual(
      expect.arrayContaining([expect.stringContaining("references document type 'missing-type'")])
    );
  });

  it('persists imported projects and content files during executeImport', async () => {
    const db = makeDb();
    const write = vi.fn(
      async (_workspace: string, _storageId: string, _nodeId: string, _content: Buffer) => {}
    );
    const storage = {
      write,
      read: vi.fn(),
      delete: vi.fn(),
      deleteAll: vi.fn(),
      stageWrite: vi.fn(
        async (workspace: string, storageId: string, nodeId: string, content: Buffer) => ({
          commit: () => write(workspace, storageId, nodeId, content),
          rollback: async () => {},
          finalize: async () => {}
        })
      )
    };

    const contentBuffer = Buffer.from('diagram payload', 'utf8');
    const previewBuffer = Buffer.from('<svg />', 'utf8');
    const result = await executeImport(
      db,
      storage as any,
      makeAuthCtx(),
      'workspace-1',
      {
        import_id: 'import-1',
        include: ['projects', 'content_nodes'],
        conflict_resolutions: {},
        preserve_ids: false,
        update_references: true
      },
      {
        projects: [
          {
            id: 'project-old',
            name: 'Imported project',
            description: 'Imported project description',
            owner: null,
            status: 'active',
            color: null
          }
        ],
        content_nodes: [
          {
            id: 'node-old',
            project_id: 'project-old',
            entity_id: null,
            parent_id: null,
            path: 'diagram.json',
            name: 'diagram',
            type: 'diagram',
            size_bytes: 15,
            is_template: true,
            is_workspace_template: false,
            content_file: 'content/diagrams/node-old.json',
            preview_file: 'content/diagrams/node-old.svg'
          }
        ]
      },
      new Map([
        ['content/diagrams/node-old.json', contentBuffer],
        ['content/diagrams/node-old.svg', previewBuffer]
      ])
    );

    expect(result.success).toBe(true);
    expect(result.imported.projects).toEqual({ created: 1, updated: 0 });
    expect(result.imported.content_nodes).toEqual({ created: 1, updated: 0 });
    expect(db.project.projects.createProject).toHaveBeenCalledTimes(1);
    expect(storage.write).toHaveBeenCalledTimes(1);
  });

  const importOverExistingPage = async (action: 'merge' | 'overwrite') => {
    const db = makeDb();
    db.project.contentNodes.listAllContentNodes.mockResolvedValue([
      {
        id: 'node-existing',
        project_id: null,
        entity_id: null,
        path: 'page.md',
        size_bytes: 11
      }
    ]);
    const files = new Map<string, Buffer>([['node-existing', Buffer.from('destination')]]);
    const storage = {
      write: vi.fn(async (_ws: string, _storageId: string, nodeId: string, content: Buffer) => {
        files.set(nodeId, content);
      }),
      read: vi.fn(),
      delete: vi.fn(),
      deleteAll: vi.fn()
    };
    const incoming = Buffer.from('incoming page body');

    const result = await executeImport(
      db,
      storage as any,
      makeAuthCtx(),
      'workspace-1',
      {
        import_id: 'import-1',
        include: ['content_nodes', 'documents'],
        conflict_resolutions: { 'node-source': { action } },
        preserve_ids: false,
        update_references: true
      },
      {
        content_nodes: [
          {
            id: 'node-source',
            project_id: null,
            entity_id: null,
            parent_id: null,
            path: 'page.md',
            name: 'page',
            type: 'markdown',
            size_bytes: incoming.length,
            is_template: false,
            is_workspace_template: false,
            content_file: 'content/markdown/node-source.md'
          }
        ],
        documents: {
          types: [],
          templates: [],
          metadata: [{ node_id: 'node-source', document_type_id: null, values: {}, links: [] }],
          revisions: [
            {
              id: 'revision-source',
              node_id: 'node-source',
              revision_number: 1,
              title: 'page',
              body: 'incoming page body',
              created_at: '2026-01-01T00:00:00.000Z',
              created_by: null,
              restored_from_revision_id: null,
              document_type_id: null,
              metadata: {}
            }
          ]
        }
      },
      new Map([['content/markdown/node-source.md', incoming]])
    );

    expect(result.errors).toEqual([]);
    return { db, files, incoming };
  };

  it('keeps destination bytes and metadata together when merging a content node', async () => {
    const { db, files } = await importOverExistingPage('merge');

    expect(files.get('node-existing')?.toString()).toBe('destination');
    expect(db.project.contentNodes.upsertContentNode).not.toHaveBeenCalled();
    expect(db.project.contentNodes.updateWorkspaceContentNodeDerivedData).not.toHaveBeenCalled();
    expect(db.document.upsertDocumentMetadata).not.toHaveBeenCalled();
    expect(db.document.replaceDocumentLinks).not.toHaveBeenCalled();
    expect(db.project.markdownRevisions.createMarkdownRevision).not.toHaveBeenCalled();
  });

  it('writes incoming bytes and metadata together when overwriting a content node', async () => {
    const { db, files, incoming } = await importOverExistingPage('overwrite');

    expect(files.get('node-existing')).toEqual(incoming);
    expect(db.project.contentNodes.upsertContentNode).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'node-existing', size_bytes: incoming.length })
    );
    expect(db.document.upsertDocumentMetadata).toHaveBeenCalledWith(
      expect.objectContaining({ node_id: 'node-existing' })
    );
  });

  it.each([
    [
      { status: 'complete', pinned: true, start_date: '2026-01-01', target_date: '2026-06-30' },
      'complete',
      true,
      '2026-01-01',
      '2026-06-30'
    ],
    [{ status: 'draft' }, 'draft', false, null, null],
    [{ status: 'cancelled' }, 'cancelled', false, null, null],
    [{ status: 'pinned' }, 'active', true, null, null],
    [{ status: 'archived' }, 'cancelled', false, null, null]
  ])(
    'imports project %j with status, pinned and dates',
    async (fields, status, pinned, start, target) => {
      const db = makeDb();
      await executeImport(
        db,
        undefined as any,
        makeAuthCtx(),
        'workspace-1',
        {
          import_id: 'import-1',
          include: ['projects'],
          conflict_resolutions: {},
          preserve_ids: false,
          update_references: true
        },
        {
          projects: [
            { id: 'p1', name: 'P', description: '', owner: null, color: null, ...fields } as any
          ]
        },
        new Map()
      );

      expect(db.project.projects.createProject).toHaveBeenCalledWith(
        expect.objectContaining({ status, pinned, start_date: start, target_date: target })
      );
    }
  );

  it('uses the same mapped storage scope during import planning and apply', async () => {
    hasWorkspaceCapability.mockReturnValue(true);
    const db = makeDb();
    const contentBuffer = Buffer.from('diagram payload', 'utf8');
    const data = {
      projects: [
        {
          id: 'project-old',
          name: 'Imported project',
          description: '',
          owner: null,
          status: 'active' as const,
          color: null
        }
      ],
      content_nodes: [
        {
          id: 'node-old',
          project_id: 'project-old',
          entity_id: null,
          parent_id: null,
          path: 'diagram.json',
          name: 'diagram',
          type: 'diagram' as const,
          size_bytes: contentBuffer.length,
          is_template: false,
          is_workspace_template: false,
          content_file: 'content/diagrams/node-old.json'
        }
      ]
    };
    const options = {
      import_id: 'import-1',
      include: ['projects', 'content_nodes'] as ExportDataType[],
      conflict_resolutions: {},
      preserve_ids: false
    };
    const contentFiles = new Map([['content/diagrams/node-old.json', contentBuffer]]);
    const planned = await buildImportPlan(
      db,
      makeAuthCtx(),
      'workspace-1',
      options,
      data,
      contentFiles
    );
    const targetProjectId = planned.mapping.projects.get('project-old');
    const targetNodeId = planned.mapping.content_nodes.get('node-old');
    expect(planned.plan.storage_writes).toEqual([
      expect.objectContaining({ storage_id: targetProjectId, node_id: targetNodeId })
    ]);

    const stageWrite = vi.fn(async () => ({
      commit: vi.fn(async () => {}),
      rollback: vi.fn(async () => {}),
      finalize: vi.fn(async () => {})
    }));
    await importContentNodes(
      db,
      {
        write: vi.fn(),
        read: vi.fn(),
        delete: vi.fn(),
        deleteAll: vi.fn(),
        stageWrite
      } as any,
      makeAuthCtx(),
      'workspace-1',
      data.content_nodes,
      false,
      {},
      planned.mapping,
      contentFiles
    );

    expect(stageWrite).toHaveBeenCalledWith(
      'workspace-1',
      targetProjectId,
      targetNodeId,
      contentBuffer,
      expect.any(String)
    );
  });

  it('remaps document workflow teams, metadata values, and indexed links during import', async () => {
    const db = makeDb();
    const documentFields = [
      {
        id: 'entity',
        name: 'Entity',
        type: 'entity_link' as const,
        requirement: 'optional' as const,
        maxCardinality: 1,
        retired: false
      },
      {
        id: 'documents',
        name: 'Documents',
        type: 'document_link' as const,
        requirement: 'optional' as const,
        maxCardinality: 3,
        retired: false
      }
    ];
    const documents = {
      types: [
        {
          id: 'source-type',
          workspace: 'source-workspace',
          name: 'Source document',
          description: '',
          fields: documentFields,
          color: null,
          icon: null,
          archived: false,
          created_at: '2026-01-01T00:00:00.000Z',
          updated_at: '2026-01-01T00:00:00.000Z'
        }
      ],
      templates: [],
      metadata: [
        {
          node_id: 'source-node',
          document_type_id: 'source-type',
          values: {
            entity: 'SOURCE-1',
            documents: ['source-related-node', 'missing-node']
          },
          generated_metadata: {},
          links: [
            {
              field_id: 'entity',
              target_type: 'entity' as const,
              target_id: 'SOURCE-1',
              position: 0
            },
            {
              field_id: 'documents',
              target_type: 'document' as const,
              target_id: 'source-related-node',
              position: 0
            },
            {
              field_id: 'documents',
              target_type: 'document' as const,
              target_id: 'missing-node',
              position: 1
            }
          ]
        }
      ],
      revisions: [],
      workflow_configs: [
        {
          case_kind: 'document.status',
          case_subkind: 'source-type:status',
          name: 'Imported status review',
          description: 'Imported workflow description.',
          enabled: true,
          config: {
            approvals: {
              requiredApprovals: 1,
              strategyConfig: {},
              fallbackTeamIds: ['source-team'],
              fallbackUserIds: []
            },
            extensions: {}
          }
        }
      ]
    };
    const idMapping = {
      schemas: new Map<string, string>(),
      shared_field_groups: new Map<string, string>(),
      relation_schemas: new Map<string, string>(),
      entities: new Map([['source-entity', 'target-entity']]),
      relations: new Map<string, string>(),
      teams: new Map([['source-team', 'target-team']]),
      lifecycle_states: new Map<string, string>(),
      projects: new Map<string, string>(),
      content_nodes: new Map([
        ['source-node', 'target-node'],
        ['source-related-node', 'target-related-node']
      ]),
      document_types: new Map<string, string>()
    };

    await importDocuments(db, 'target-workspace', documents, false, {}, idMapping, [
      { id: 'source-entity', public_id: 'SOURCE-1' } as any
    ]);

    const targetDocumentTypeId = idMapping.document_types.get('source-type');
    expect(db.governanceCaseConfig.upsertCaseConfig).toHaveBeenCalledWith(
      expect.objectContaining({
        case_subkinds: [`${targetDocumentTypeId}:status`],
        name: 'Imported status review',
        description: 'Imported workflow description.',
        config: expect.objectContaining({
          approvals: expect.objectContaining({ fallbackTeamIds: ['target-team'] })
        })
      })
    );
    expect(db.document.upsertDocumentMetadata).toHaveBeenCalledWith(
      expect.objectContaining({
        node_id: 'target-node',
        values: {
          entity: 'target-entity',
          documents: ['target-related-node']
        }
      })
    );
    expect(db.document.replaceDocumentLinks).toHaveBeenCalledWith(
      'target-workspace',
      'target-node',
      [
        {
          field_id: 'entity',
          target_type: 'entity',
          target_id: 'target-entity',
          position: 0
        },
        {
          field_id: 'documents',
          target_type: 'document',
          target_id: 'target-related-node',
          position: 0
        }
      ]
    );
  });

  it('requires explicit resolutions before mutating conflicting imports', async () => {
    hasWorkspaceCapability.mockReturnValue(true);
    const db = makeDb();
    db.catalog.listSchemas.mockResolvedValueOnce([
      {
        id: 'existing-schema',
        name: 'Service',
        description: '',
        fields: [],
        color: null,
        icon: null,
        default_owner: null,
        key_prefix: 'SVC',
        created_at: new Date(),
        updated_at: new Date()
      }
    ]);

    const result = await executeImport(
      db,
      undefined,
      makeAuthCtx(),
      'workspace-1',
      {
        import_id: 'import-1',
        include: ['schemas'],
        conflict_resolutions: {},
        preserve_ids: false
      },
      {
        schemas: [
          {
            id: 'source-schema',
            name: 'Service',
            fields: [],
            color: null,
            icon: null,
            default_owner: null,
            key_prefix: null
          }
        ]
      }
    );

    expect(result.success).toBe(false);
    expect(result.failure?.stage).toBe('planning');
    expect(db.catalog.createSchema).not.toHaveBeenCalled();
    expect(db.catalog.updateSchema).not.toHaveBeenCalled();
  });

  it('preserves field-group ACL metadata when updating an existing schema', async () => {
    const db = makeDb();
    const existingSchema = {
      id: 'existing-schema',
      name: 'Service',
      category_id: 'category-existing',
      description: '',
      fields: [],
      groups: [],
      shared_field_group_links: [],
      color: null,
      icon: null,
      default_owner: null,
      key_prefix: 'SVC',
      created_at: new Date(),
      updated_at: new Date()
    };
    db.catalog.listSchemas.mockResolvedValue([existingSchema]);

    const idMapping = {
      schemas: new Map([['source-schema', existingSchema.id]]),
      shared_field_groups: new Map([['source-group', 'target-group']]),
      relation_schemas: new Map(),
      entities: new Map(),
      relations: new Map(),
      teams: new Map([['source-team', 'target-team']]),
      lifecycle_states: new Map(),
      projects: new Map(),
      content_nodes: new Map()
    };
    const groups = [
      { id: 'source-group', name: 'Restricted', accessControl: { teamIds: ['source-team'] } }
    ];
    const sharedFieldGroupLinks = [{ groupId: 'source-group', teamIds: ['source-team'] }];

    await importSchemas(
      db,
      'workspace-1',
      [
        {
          id: 'source-schema',
          name: 'Service',
          fields: [],
          groups,
          shared_field_group_links: sharedFieldGroupLinks,
          color: null,
          icon: null,
          default_owner: null,
          key_prefix: null
        }
      ],
      false,
      { 'source-schema': { action: 'merge' } },
      idMapping
    );

    expect(db.catalog.updateSchema).toHaveBeenCalledWith(
      'workspace-1',
      existingSchema.id,
      expect.objectContaining({
        category_id: 'category-existing',
        groups: [
          {
            id: 'target-group',
            name: 'Restricted',
            accessControl: { teamIds: ['target-team'] }
          }
        ],
        shared_field_group_links: [{ groupId: 'target-group', teamIds: ['target-team'] }]
      })
    );
  });

  it('rejects an imported schema that references a missing field group', async () => {
    const db = makeDb();
    const idMapping = {
      schemas: new Map(),
      shared_field_groups: new Map(),
      relation_schemas: new Map(),
      entities: new Map(),
      relations: new Map(),
      teams: new Map(),
      lifecycle_states: new Map(),
      projects: new Map(),
      content_nodes: new Map()
    };

    await expect(
      importSchemas(
        db,
        'workspace-1',
        [
          {
            id: 'source-schema',
            name: 'Service',
            fields: [{ id: 'secret', name: 'Secret', type: 'text', groupId: 'deleted-group' }],
            groups: [],
            color: null,
            icon: null,
            default_owner: null,
            key_prefix: null
          }
        ],
        false,
        {},
        idMapping
      )
    ).rejects.toThrow("Field 'Secret' references missing field group 'deleted-group'");

    expect(db.catalog.createSchema).not.toHaveBeenCalled();
    expect(db.catalog.updateSchema).not.toHaveBeenCalled();
  });

  it('compensates staged storage when the database transaction fails', async () => {
    hasWorkspaceCapability.mockReturnValue(true);
    const db = makeDb();
    const staged = {
      commit: vi.fn(async () => {}),
      rollback: vi.fn(async () => {}),
      finalize: vi.fn(async () => {})
    };
    db.core = {
      transaction: vi.fn(async () => {
        throw new Error('database failed');
      })
    };
    const storage = {
      write: vi.fn(),
      read: vi.fn(),
      delete: vi.fn(),
      deleteAll: vi.fn(),
      stageWrite: vi.fn(async () => staged)
    };

    const result = await executeImport(
      db,
      storage as any,
      makeAuthCtx(),
      'workspace-1',
      {
        import_id: 'import-1',
        include: ['projects', 'content_nodes'],
        conflict_resolutions: {},
        preserve_ids: false
      },
      {
        projects: [
          {
            id: 'project-old',
            name: 'Imported project',
            description: '',
            owner: null,
            status: 'active',
            color: null
          }
        ],
        content_nodes: [
          {
            id: 'node-old',
            project_id: 'project-old',
            entity_id: null,
            parent_id: null,
            path: 'diagram.json',
            name: 'diagram',
            type: 'diagram',
            size_bytes: 1,
            is_template: false,
            is_workspace_template: false,
            content_file: 'content/diagrams/node-old.json'
          }
        ]
      },
      new Map([['content/diagrams/node-old.json', Buffer.from('x')]])
    );

    expect(result.success).toBe(false);
    expect(result.failure?.compensation).toBe('completed');
    expect(staged.commit).toHaveBeenCalledOnce();
    expect(staged.rollback).toHaveBeenCalledOnce();
    expect(db.project.projects.createProject).not.toHaveBeenCalled();
  });
});

describe('workspace entity import field-group authorization', () => {
  it('rejects restricted values before writing them', async () => {
    const db = makeDb();
    const schema = {
      id: 'schema-1',
      workspace: 'workspace-1',
      name: 'Restricted schema',
      fields: [{ id: 'secret', name: 'Secret', type: 'text', groupId: 'restricted' }],
      groups: [{ id: 'restricted', name: 'Restricted', accessControl: { teamIds: ['team-1'] } }],
      templates: [],
      color: null,
      icon: null,
      default_owner: null,
      key_prefix: 'RST',
      created_at: new Date(),
      updated_at: new Date()
    } as any;
    db.catalog.getSchema.mockResolvedValue(schema);
    const authCtx = buildAuthorizationContext({
      userId: 'user-1',
      globalRoles: [],
      workspaceRole: 'viewer',
      teamAssignments: [],
      schemas: [],
      entities: [],
      grants: []
    });
    const mapping = {
      schemas: new Map([['source-schema', 'schema-1']]),
      shared_field_groups: new Map(),
      relation_schemas: new Map(),
      entities: new Map(),
      relations: new Map(),
      teams: new Map(),
      lifecycle_states: new Map(),
      projects: new Map(),
      content_nodes: new Map()
    };

    await expect(
      importEntities(
        db,
        authCtx,
        'workspace-1',
        [
          {
            id: 'entity-1',
            public_id: null,
            schema_id: 'source-schema',
            name: 'Restricted entity',
            slug: 'restricted-entity',
            namespace: 'default',
            description: '',
            owner: null,
            lifecycle: null,
            target_lifecycle: null,
            target_lifecycle_date: null,
            tags: [],
            links: [],
            data: { secret: 'must-not-write' },
            project_id: null
          }
        ],
        false,
        {},
        mapping
      )
    ).rejects.toMatchObject({ status: 403 });
    expect(db.catalog.createEntity).not.toHaveBeenCalled();
  });

  describe('overwriting an existing entity from an archive with redacted values', () => {
    const setup = (existingData: Record<string, unknown>) => {
      const db = makeDb();
      (db.governanceCaseConfig as any).getCaseConfig = vi.fn(async () => null);
      db.catalog.getSchema.mockResolvedValue({
        id: 'schema-1',
        workspace: 'workspace-1',
        name: 'Restricted schema',
        fields: [
          { id: 'secret', name: 'Secret', type: 'text', groupId: 'restricted' },
          { id: 'open', name: 'Open', type: 'text' }
        ],
        groups: [{ id: 'restricted', name: 'Restricted', accessControl: { teamIds: ['team-1'] } }],
        templates: [],
        color: null,
        icon: null,
        default_owner: null,
        key_prefix: 'RST',
        created_at: new Date(),
        updated_at: new Date()
      } as any);
      db.catalog.listEntities.mockResolvedValue([
        {
          id: 'entity-1',
          public_id: 'RST-9',
          schema_id: 'schema-1',
          data: existingData,
          created_at: new Date()
        }
      ] as any);
      const authCtx = buildAuthorizationContext({
        userId: 'user-1',
        globalRoles: [],
        workspaceRole: 'editor',
        teamAssignments: [],
        schemas: [],
        entities: [],
        grants: []
      });
      const run = (data: Record<string, unknown>) =>
        importEntities(
          db,
          authCtx,
          'workspace-1',
          [
            {
              id: 'entity-1',
              public_id: 'RST-1',
              schema_id: 'schema-1',
              name: 'Entity',
              slug: 'entity',
              namespace: 'default',
              description: '',
              owner: null,
              lifecycle: null,
              target_lifecycle: null,
              target_lifecycle_date: null,
              tags: [],
              links: [],
              data,
              project_id: null
            }
          ],
          true,
          {},
          {
            schemas: new Map([['schema-1', 'schema-1']]),
            shared_field_groups: new Map(),
            relation_schemas: new Map(),
            entities: new Map(),
            relations: new Map(),
            teams: new Map(),
            lifecycle_states: new Map(),
            projects: new Map(),
            content_nodes: new Map()
          }
        );
      return { db, run };
    };

    it('preserves restricted values omitted from the archive', async () => {
      const { db, run } = setup({ secret: 'keep-me', open: 'old' });
      await run({ open: 'new' });
      expect(db.catalog.updateEntity).toHaveBeenCalledWith(
        'workspace-1',
        'entity-1',
        expect.objectContaining({ data: { secret: 'keep-me', open: 'new' } })
      );
    });

    it('rejects an explicit change to a restricted value', async () => {
      const { db, run } = setup({ secret: 'keep-me', open: 'old' });
      await expect(run({ secret: 'changed', open: 'old' })).rejects.toMatchObject({
        status: 403
      });
      expect(db.catalog.updateEntity).not.toHaveBeenCalled();
    });

    it('still allows clearing unrestricted values', async () => {
      const { db, run } = setup({ secret: 'keep-me', open: 'old' });
      await run({});
      expect(db.catalog.updateEntity).toHaveBeenCalledWith(
        'workspace-1',
        'entity-1',
        expect.objectContaining({ data: { secret: 'keep-me' } })
      );
    });
  });

  it('rejects an unavailable schema before writing any entities', async () => {
    const db = makeDb();
    const mapping = {
      schemas: new Map([['missing-schema', 'missing-schema']]),
      shared_field_groups: new Map(),
      relation_schemas: new Map(),
      entities: new Map(),
      relations: new Map(),
      teams: new Map(),
      lifecycle_states: new Map(),
      projects: new Map(),
      content_nodes: new Map()
    };

    await expect(
      importEntities(
        db,
        makeAuthCtx(),
        'workspace-1',
        [
          {
            id: 'entity-1',
            public_id: 'WS-1',
            schema_id: 'missing-schema',
            name: 'Missing schema entity',
            slug: 'missing-schema-entity',
            namespace: 'default',
            description: '',
            owner: null,
            lifecycle: null,
            target_lifecycle: null,
            target_lifecycle_date: null,
            tags: [],
            links: [],
            data: {},
            project_id: null
          }
        ],
        true,
        {},
        mapping
      )
    ).rejects.toMatchObject({ status: 409 });
    expect(db.catalog.createEntity).not.toHaveBeenCalled();
    expect(db.catalog.updateEntity).not.toHaveBeenCalled();
  });
});

describe('workspace entity import link remapping', () => {
  const schema = {
    id: 'schema-1',
    workspace: 'workspace-1',
    name: 'Component',
    fields: [
      {
        id: 'uses',
        name: 'Uses',
        type: 'reference',
        schemaId: 'schema-1',
        minCount: 0,
        maxCount: -1,
        groupId: 'restricted'
      }
    ],
    groups: [{ id: 'restricted', name: 'Restricted', accessControl: { teamIds: ['team-1'] } }],
    templates: [],
    color: null,
    icon: null,
    default_owner: null,
    key_prefix: 'CMP',
    created_at: new Date(),
    updated_at: new Date()
  } as any;

  const archiveEntity = (data: Record<string, unknown>, projectId: string | null = null) => ({
    id: 'source-entity',
    public_id: null,
    schema_id: 'schema-1',
    name: 'Entity',
    slug: 'entity',
    namespace: 'default',
    description: '',
    owner: null,
    lifecycle: null,
    target_lifecycle: null,
    target_lifecycle_date: null,
    tags: [],
    links: [],
    data,
    project_id: projectId
  });

  const setup = (existing: Array<Record<string, unknown>>, mapped: Array<[string, string]>) => {
    const db = makeDb();
    (db.governanceCaseConfig as any).getCaseConfig = vi.fn(async () => null);
    db.catalog.getSchema.mockResolvedValue(schema);
    db.catalog.listEntities.mockResolvedValue(existing as any);
    const authCtx = buildAuthorizationContext({
      userId: 'user-1',
      globalRoles: [],
      workspaceRole: 'editor',
      teamAssignments: [],
      schemas: [],
      entities: [],
      grants: []
    });
    const run = (entity: ReturnType<typeof archiveEntity>) =>
      importEntities(
        db,
        authCtx,
        'workspace-1',
        [entity],
        false,
        {},
        {
          schemas: new Map(),
          shared_field_groups: new Map(),
          relation_schemas: new Map(),
          entities: new Map(mapped),
          relations: new Map(),
          teams: new Map(),
          lifecycle_states: new Map(),
          projects: new Map(),
          content_nodes: new Map()
        }
      );
    return { db, run };
  };

  const existingEntity = (id: string, data: Record<string, unknown>) => ({
    id,
    public_id: `CMP-${id}`,
    schema_id: 'schema-1',
    data,
    project_id: 'existing-project',
    created_at: new Date()
  });

  it('keeps the existing project and reports links that cannot be resolved', async () => {
    const { db, run } = setup(
      [existingEntity('target-entity', {})],
      [['source-entity', 'target-entity']]
    );

    const result = await run(archiveEntity({}, 'source-project'));

    expect(db.catalog.updateEntity).toHaveBeenCalledWith(
      'workspace-1',
      'target-entity',
      expect.objectContaining({ project_id: 'existing-project' })
    );
    expect(result.warnings).toEqual([expect.stringContaining('project was not imported')]);
  });

  it('overwrites an entity whose restricted links are unchanged once remapped', async () => {
    const { db, run } = setup(
      [
        existingEntity('target-entity', { uses: ['target-used'] }),
        existingEntity('target-used', {})
      ],
      [
        ['source-entity', 'target-entity'],
        ['source-used', 'target-used']
      ]
    );

    const result = await run(archiveEntity({ uses: ['source-used'] }));

    expect(db.catalog.updateEntity).toHaveBeenCalledWith(
      'workspace-1',
      'target-entity',
      expect.objectContaining({ data: { uses: ['target-used'] } })
    );
    expect(result.warnings).toEqual([]);
  });

  it('removes links to entities that were not imported', async () => {
    const { db, run } = setup([], []);
    db.catalog.getSchema.mockResolvedValue({
      ...schema,
      fields: [{ ...schema.fields[0], groupId: undefined }],
      groups: []
    });

    const dropped = await run(archiveEntity({ uses: ['source-skipped'] }));

    expect(db.catalog.createEntity).toHaveBeenCalledWith(
      expect.objectContaining({ data: { uses: [] } })
    );
    expect(dropped.warnings).toEqual([expect.stringContaining("links in field 'Uses'")]);
  });
});

describe('workspace archive import conflict previews', () => {
  it('redacts restricted entity and relation values from conflict items', async () => {
    hasWorkspaceCapability.mockReturnValue(true);
    const db = makeDb();
    const entitySchema = {
      id: 'schema-1',
      workspace: 'workspace-1',
      name: 'Restricted schema',
      fields: [
        { id: 'name_field', name: 'Name field', type: 'text' },
        { id: 'secret', name: 'Secret', type: 'text', groupId: 'restricted' }
      ],
      groups: [{ id: 'restricted', name: 'Restricted', accessControl: { teamIds: ['team-1'] } }],
      templates: [],
      color: null,
      icon: null,
      default_owner: null,
      key_prefix: 'RST',
      created_at: new Date(),
      updated_at: new Date()
    };
    const existingEntity = {
      id: 'entity-1',
      name: 'Existing entity',
      slug: 'existing-entity',
      schema_id: 'schema-1'
    };
    db.catalog.listSchemas.mockResolvedValue([entitySchema]);
    db.catalog.listEntities.mockResolvedValue([
      existingEntity,
      { id: 'entity-2', name: 'Endpoint', slug: 'endpoint', schema_id: 'schema-1' }
    ]);
    const relationSchema = {
      id: 'relation-schema-1',
      workspace: 'workspace-1',
      name: 'Depends on',
      description: '',
      in_schema_ids: 'any' as const,
      out_schema_ids: 'any' as const,
      fields: [{ id: 'secret', name: 'Secret', type: 'text', groupId: 'restricted' }],
      groups: [{ id: 'restricted', name: 'Restricted', accessControl: { teamIds: ['team-1'] } }],
      color: null,
      icon: null,
      relation_approval_policy: 'disabled' as const,
      version: 1,
      created_at: new Date(),
      updated_at: new Date()
    };
    const existingRelation = {
      id: 'relation-1',
      schema_id: relationSchema.id,
      in_entity_id: 'entity-1',
      out_entity_id: 'entity-2',
      data: { secret: 'stored' }
    };
    db.relation = {
      listRelations: vi
        .fn()
        .mockResolvedValueOnce({ items: [existingRelation], total: 1 })
        .mockResolvedValueOnce({ items: [], total: 1 }),
      listRelationSchemas: vi.fn(async () => [relationSchema])
    };
    const authCtx = buildAuthorizationContext({
      userId: 'user-1',
      globalRoles: [],
      workspaceRole: 'viewer',
      teamAssignments: [],
      schemas: [],
      entities: [],
      grants: []
    });

    const result = await parseImport(
      db,
      authCtx,
      'workspace-1',
      {
        version: '1.0',
        format: 'zip-multi-file',
        exported_at: '2026-01-01T00:00:00.000Z',
        exported_by: 'User',
        source_workspace: { id: 'source', name: 'Source', url_slug: 'source' },
        export_options: ['entities', 'relations'],
        files: {},
        statistics: {
          entity_count: 1,
          project_count: 0,
          schema_count: 0,
          relation_count: 1,
          content_node_count: 0,
          total_content_size_bytes: 0
        },
        checksums: {}
      },
      {
        entities: [
          {
            id: 'entity-1',
            public_id: null,
            schema_id: 'schema-1',
            name: 'Imported entity',
            slug: 'imported-entity',
            namespace: 'default',
            description: '',
            owner: null,
            lifecycle: null,
            target_lifecycle: null,
            target_lifecycle_date: null,
            tags: [],
            links: [],
            data: { name_field: 'safe', secret: 'must-not-preview' },
            project_id: null
          }
        ],
        relations: [
          {
            id: 'relation-1',
            schema_id: relationSchema.id,
            in_entity_id: 'entity-1',
            out_entity_id: 'entity-2',
            data: { secret: 'must-not-preview' },
            version: 1,
            approval_policy_override: null,
            created_at: '2026-01-01T00:00:00.000Z',
            updated_at: '2026-01-01T00:00:00.000Z'
          }
        ]
      }
    );

    const entityConflict = result.conflicts.find(
      conflict => conflict.type === 'entities' && conflict.item_id === 'entity-1'
    );
    const relationConflict = result.conflicts.find(
      conflict => conflict.type === 'relations' && conflict.item_id === 'relation-1'
    );
    expect(entityConflict?.import_item).toMatchObject({ data: { name_field: 'safe' } });
    expect(entityConflict?.import_item).not.toHaveProperty('data.secret');
    expect(relationConflict?.import_item).toEqual(expect.objectContaining({ data: {} }));
    expect(relationConflict?.import_item).not.toHaveProperty('data.secret');
  });
});

describe('workspace relation import', () => {
  it('remaps both relation endpoints when entity IDs change', async () => {
    const db = makeDb();
    const relationSchema = {
      id: 'target-relation-schema',
      workspace: 'workspace-1',
      name: 'Depends on',
      description: '',
      in_schema_ids: ['target-in-schema'],
      out_schema_ids: ['target-out-schema'],
      fields: [{ id: 'strength', name: 'Strength', type: 'text' }],
      groups: [],
      shared_field_group_links: [],
      color: null,
      icon: null,
      relation_approval_policy: 'disabled' as const,
      version: 1,
      created_at: new Date(),
      updated_at: new Date()
    };
    const entities = new Map([
      ['target-in', { id: 'target-in', schema_id: 'target-in-schema' }],
      ['target-out', { id: 'target-out', schema_id: 'target-out-schema' }]
    ]);
    const createRelation = vi.fn(async input => input);
    db.relation = {
      listRelations: vi.fn(async () => ({ items: [], total: 0 })),
      getRelationSchema: vi.fn(async () => relationSchema),
      createRelation,
      updateRelation: vi.fn(),
      deleteRelation: vi.fn()
    };
    db.catalog.getEntity.mockImplementation(
      async (_workspace: string, id: string) => entities.get(id) ?? null
    );

    const authCtx = buildAuthorizationContext({
      userId: 'user-1',
      globalRoles: [],
      workspaceRole: 'owner',
      teamAssignments: [],
      schemas: [],
      entities: [],
      grants: []
    });
    const result = await importRelations(
      db,
      authCtx,
      'workspace-1',
      [
        {
          id: 'source-relation',
          schema_id: 'source-relation-schema',
          in_entity_id: 'source-in',
          out_entity_id: 'source-out',
          data: { strength: 'strong' },
          version: 2,
          approval_policy_override: null,
          created_at: '2026-01-01T00:00:00.000Z',
          updated_at: '2026-01-02T00:00:00.000Z'
        }
      ],
      false,
      {},
      {
        schemas: new Map(),
        shared_field_groups: new Map(),
        relation_schemas: new Map([['source-relation-schema', 'target-relation-schema']]),
        entities: new Map([
          ['source-in', 'target-in'],
          ['source-out', 'target-out']
        ]),
        relations: new Map(),
        teams: new Map(),
        lifecycle_states: new Map(),
        projects: new Map(),
        content_nodes: new Map()
      }
    );

    expect(result).toEqual({ created: 1, updated: 0, skipped: 0 });
    expect(createRelation).toHaveBeenCalledWith(
      expect.objectContaining({
        schema_id: 'target-relation-schema',
        in_entity_id: 'target-in',
        out_entity_id: 'target-out',
        data: { strength: 'strong' }
      })
    );
    expect(db.catalog.createEntityVersion).toHaveBeenCalledWith(
      expect.objectContaining({
        record_id: createRelation.mock.calls[0]![0].id,
        version_number: 2,
        created_by: 'user-1',
        created_at: expect.any(Date),
        state: expect.objectContaining({
          schema_id: 'target-relation-schema',
          in_entity_id: 'target-in',
          out_entity_id: 'target-out',
          data: { strength: 'strong' }
        })
      })
    );
  });

  it('rejects relation imports when no owner field is editable', async () => {
    const db = makeDb();
    const relationSchema = {
      id: 'target-relation-schema',
      workspace: 'workspace-1',
      name: 'Depends on',
      description: '',
      in_schema_ids: ['target-in-schema'],
      out_schema_ids: ['target-out-schema'],
      fields: [],
      groups: [],
      shared_field_group_links: [],
      color: null,
      icon: null,
      relation_approval_policy: 'disabled' as const,
      version: 1,
      created_at: new Date(),
      updated_at: new Date()
    };
    const entities = new Map([
      ['target-in', { id: 'target-in', schema_id: 'target-in-schema' }],
      ['target-out', { id: 'target-out', schema_id: 'target-out-schema' }]
    ]);
    db.relation = {
      listRelations: vi.fn(async () => ({ items: [], total: 0 })),
      getRelationSchema: vi.fn(async () => relationSchema),
      createRelation: vi.fn(),
      updateRelation: vi.fn(),
      deleteRelation: vi.fn()
    };
    db.catalog.getEntity.mockImplementation(
      async (_workspace: string, id: string) => entities.get(id) ?? null
    );
    db.catalog.getSchema.mockImplementation(async (_workspace: string, id: string) => ({
      id,
      workspace: 'workspace-1',
      name: id,
      description: '',
      fields: [
        {
          id: `owner-${id}`,
          name: 'Owner relation',
          type: 'typedRelation',
          relationSchemaId: relationSchema.id,
          direction: id === 'target-in-schema' ? 'in' : 'out',
          requirementLevel: null,
          groupId: 'restricted'
        }
      ],
      groups: [{ id: 'restricted', name: 'Restricted', accessControl: { teamIds: ['team-1'] } }],
      templates: [],
      color: null,
      icon: null,
      default_owner: null,
      key_prefix: 'OWN',
      created_at: new Date(),
      updated_at: new Date()
    }));

    const authCtx = buildAuthorizationContext({
      userId: 'user-1',
      globalRoles: [],
      workspaceRole: 'editor',
      teamAssignments: [],
      schemas: [],
      entities: [],
      grants: []
    });

    await expect(
      importRelations(
        db,
        authCtx,
        'workspace-1',
        [
          {
            id: 'source-relation',
            schema_id: 'source-relation-schema',
            in_entity_id: 'source-in',
            out_entity_id: 'source-out',
            data: {},
            version: 1,
            approval_policy_override: null,
            created_at: '2026-01-01T00:00:00.000Z',
            updated_at: '2026-01-01T00:00:00.000Z'
          }
        ],
        false,
        {},
        {
          schemas: new Map(),
          shared_field_groups: new Map(),
          relation_schemas: new Map([['source-relation-schema', relationSchema.id]]),
          entities: new Map([
            ['source-in', 'target-in'],
            ['source-out', 'target-out']
          ]),
          relations: new Map(),
          teams: new Map(),
          lifecycle_states: new Map(),
          projects: new Map(),
          content_nodes: new Map()
        }
      )
    ).rejects.toMatchObject({ status: 403 });
    expect(db.relation.createRelation).not.toHaveBeenCalled();
  });
});

describe('workspace config import preserves destination items', () => {
  const emptyMapping = () => ({
    schemas: new Map<string, string>(),
    shared_field_groups: new Map<string, string>(),
    relation_schemas: new Map<string, string>(),
    entities: new Map<string, string>(),
    relations: new Map<string, string>(),
    teams: new Map<string, string>(),
    lifecycle_states: new Map<string, string>(),
    projects: new Map<string, string>(),
    content_nodes: new Map<string, string>()
  });
  const created = new Date('2020-01-01T00:00:00Z');
  const team = (id: string, name: string) => ({
    id,
    workspace: 'workspace-1',
    name,
    sort_order: 0,
    color: null,
    description: '',
    created_at: created
  });
  const state = (id: string, label: string, deprecated = false) => ({
    id,
    workspace: 'workspace-1',
    label,
    color: '#000',
    sort_order: 0,
    created_at: created,
    is_deprecated_state: deprecated
  });
  const config = (partial: Record<string, unknown>) =>
    ({
      lifecycle_states: [],
      teams: [],
      roles: [],
      capability_configurations: [],
      ...partial
    }) as never;

  it('keeps matched and destination-only teams when merging alongside a new team', async () => {
    const db = makeDb();
    db.workspace.listTeams.mockResolvedValue([
      team('t-match', 'Platform'),
      team('t-only', 'Only here')
    ]);
    const mapping = emptyMapping();
    mapping.teams.set('s-match', 't-match');

    const result = await importConfig(
      db,
      'workspace-1',
      config({
        teams: [
          { id: 's-match', name: 'Platform', sort_order: 1, color: null, description: 'x' },
          { id: 's-new', name: 'New', sort_order: 2, color: null, description: '' }
        ]
      }),
      false,
      { 's-match': { action: 'merge' } },
      mapping
    );

    const rows = db.workspace.replaceTeams.mock.calls[0]![1];
    expect(rows.map((r: { name: string }) => r.name).sort()).toEqual([
      'New',
      'Only here',
      'Platform'
    ]);
    expect(rows.find((r: { id: string }) => r.id === 't-match').description).toBe('');
    expect(result.teams).toBe(1);
  });

  it('keeps destination-only lifecycle states and applies overwrites', async () => {
    const db = makeDb();
    db.workspace.listLifecycleStates.mockResolvedValue([
      state('l-match', 'Live', true),
      state('l-only', 'Only here'),
      state('l-skip', 'Skipped')
    ]);
    const mapping = emptyMapping();
    mapping.lifecycle_states.set('s-match', 'l-match');
    mapping.lifecycle_states.set('s-skip', 'l-skip');

    await importConfig(
      db,
      'workspace-1',
      config({
        lifecycle_states: [
          { id: 's-match', label: 'Live', color: '#fff', sort_order: 5 },
          { id: 's-skip', label: 'Skipped', color: '#fff', sort_order: 6 },
          { id: 's-new', label: 'Fresh', color: '#fff', sort_order: 7 }
        ]
      }),
      false,
      { 's-match': { action: 'overwrite' }, 's-skip': { action: 'skip' } },
      mapping
    );

    const rows = db.workspace.replaceLifecycleStates.mock.calls[0]![1];
    expect(rows).toHaveLength(4);
    const matched = rows.find((r: { id: string }) => r.id === 'l-match');
    expect(matched.color).toBe('#fff');
    expect(matched.is_deprecated_state).toBe(true);
    expect(matched.created_at).toBe(created);
    expect(rows.find((r: { id: string }) => r.id === 'l-skip').color).toBe('#000');
    expect(rows.some((r: { id: string }) => r.id === 'l-only')).toBe(true);
  });

  it('does not touch teams or lifecycle states when everything is merged', async () => {
    const db = makeDb();
    db.workspace.listTeams.mockResolvedValue([team('t-match', 'Platform')]);
    const mapping = emptyMapping();
    mapping.teams.set('s-match', 't-match');

    await importConfig(
      db,
      'workspace-1',
      config({
        teams: [{ id: 's-match', name: 'Platform', sort_order: 1, color: null, description: '' }]
      }),
      false,
      { 's-match': { action: 'merge' } },
      mapping
    );

    expect(db.workspace.replaceTeams).not.toHaveBeenCalled();
    expect(db.workspace.replaceLifecycleStates).not.toHaveBeenCalled();
  });
});
