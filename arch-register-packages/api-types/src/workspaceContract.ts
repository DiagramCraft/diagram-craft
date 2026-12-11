import { oc } from '@orpc/contract';
import { z } from 'zod';
import { ws, type WorkspaceCapability } from '@arch-register/api-types/common';
import { dashboardWidgetSchema } from '@arch-register/api-types/dashboardContract';

// ── Shared sub-schemas ────────────────────────────────────────

const templateDependencyKindSchema = z.enum([
  'schema',
  'enum',
  'fieldGroup',
  'relationSchema',
  'documentType'
]);

const templateDefinitionSummarySchema = z.object({
  kind: templateDependencyKindSchema,
  id: z.string(),
  name: z.string(),
  template_id: z.string(),
  symbolic_id: z.string()
});

const templateDependencyDescriptorSchema = z.object({
  id: z.string().describe('Stable dependency identifier'),
  owner_id: z.string().describe('Template or composition extension that owns the dependency'),
  name: z.string(),
  description: z.string(),
  target_kind: templateDependencyKindSchema,
  min_targets: z.number().int().positive(),
  max_targets: z.number().int().positive().optional(),
  required_template_ids: z.array(z.string()),
  required_template_categories: z.array(z.enum(['full', 'cross-cutting'])),
  required_by: z.array(templateDefinitionSummarySchema)
});

const definitionImportDependencyMappingSchema = z.object({
  dependencyId: z.string().min(1),
  targetIds: z.array(z.string().min(1)).min(1)
});

const definitionImportSchemaPatchSchema = z.object({
  targetSchemaId: z.string(),
  targetSchemaName: z.string(),
  fields: z.array(z.record(z.string(), z.unknown()))
});

// Strict enums: used to validate input (create/update requests) so an invalid
// value is rejected with a 400 rather than silently coerced.
const workspaceDateFormatEnum = z.enum(['iso', 'month-name', 'md-slash', 'dmy-slash', 'dmy-dot']);
const workspaceTimeFormatEnum = z.enum(['12h', '24h']);
export type WorkspaceDateFormat = z.infer<typeof workspaceDateFormatEnum>;
export type WorkspaceTimeFormat = z.infer<typeof workspaceTimeFormatEnum>;

// Lenient variants: used to parse values read back from the database, so a
// legacy/unrecognized stored value falls back to the default instead of
// breaking the whole workspace fetch.
export const workspaceDateFormatSchema = workspaceDateFormatEnum.catch('iso');
export const workspaceTimeFormatSchema = workspaceTimeFormatEnum.catch('24h');

export const workspaceSchema = z.object({
  id: z.string().describe('Unique workspace identifier'),
  name: z.string().describe('Workspace name'),
  url_slug: z.string().describe('URL-safe workspace identifier'),
  short_code: z.string().describe('Short code for workspace identification'),
  color: z.string().describe('Workspace color (hex format)'),
  description: z.string().describe('Workspace description'),
  date_format: workspaceDateFormatSchema.describe('Preferred date display format'),
  time_format: workspaceTimeFormatSchema.describe('Preferred time display format'),
  created_at: z.string().describe('ISO 8601 creation timestamp'),
  updated_at: z.string().describe('ISO 8601 last update timestamp')
});

// ── Request schemas ───────────────────────────────────────────

const deleteWorkspaceResponseSchema = z.object({
  success: z.boolean().describe('Whether the deletion was successful'),
  message: z.string().describe('Status message or error details')
});

const workspaceTemplateSchema = z.object({
  id: z.string().describe('Template identifier'),
  name: z.string().describe('Template name'),
  description: z.string().describe('Template description'),
  category: z.enum(['full', 'cross-cutting']).describe('Template category'),
  template_object_count: z
    .number()
    .int()
    .nonnegative()
    .describe(
      'Number of schemas, enums, typed relation schemas, and field groups included in the template'
    ),
  entity_types: z.array(z.string()).describe('Entity types included in the template'),
  definitions: z.array(templateDefinitionSummarySchema),
  dependencies: z.array(templateDependencyDescriptorSchema)
});

const definitionImportSourceSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('builtin'), id: z.string().min(1) }),
  z.object({ kind: z.literal('workspace'), id: z.string().min(1) })
]);

const definitionImportSelectionSchema = z.object({
  schemas: z.array(z.string()),
  enums: z.array(z.string()),
  documentTypes: z.array(z.string()),
  relationSchemas: z.array(z.string()),
  fieldGroups: z.array(z.string()),
  dashboard: z
    .boolean()
    .default(false)
    .describe('Whether to apply the source template dashboard layout to the default dashboard')
});

const definitionImportRenameSchema = z.object({
  kind: z.enum(['schema', 'enum', 'documentType', 'relationSchema', 'fieldGroup']),
  id: z.string().min(1),
  name: z.string().trim().min(1)
});

const definitionImportDefinitionSchema = z.object({
  id: z.string(),
  name: z.string(),
  dependency: z.boolean(),
  definition: z.record(z.string(), z.unknown())
});

const definitionImportSourceOptionSchema = z.object({
  kind: z.enum(['builtin', 'workspace']),
  id: z.string(),
  name: z.string(),
  description: z.string(),
  category: z.enum(['full', 'cross-cutting']).nullable(),
  schemas: z.array(z.object({ id: z.string(), name: z.string() })),
  enums: z.array(z.object({ id: z.string(), name: z.string() })),
  documentTypes: z.array(z.object({ id: z.string(), name: z.string() })),
  relationSchemas: z.array(z.object({ id: z.string(), name: z.string() })),
  fieldGroups: z.array(z.object({ id: z.string(), name: z.string() })),
  dashboardWidgets: z.array(dashboardWidgetSchema),
  dependencies: z.array(templateDependencyDescriptorSchema)
});

const definitionImportConflictSchema = z.object({
  kind: z.enum(['schema', 'enum', 'documentType', 'relationSchema', 'fieldGroup']),
  id: z.string(),
  name: z.string(),
  existingName: z.string()
});

const definitionImportPreviewSchema = z.object({
  source: definitionImportSourceSchema,
  selection: definitionImportSelectionSchema,
  renames: z.array(definitionImportRenameSchema),
  schemas: z.array(definitionImportDefinitionSchema),
  enums: z.array(definitionImportDefinitionSchema),
  documentTypes: z.array(definitionImportDefinitionSchema),
  relationSchemas: z.array(definitionImportDefinitionSchema),
  fieldGroups: z.array(definitionImportDefinitionSchema),
  dashboardWidgets: z.array(dashboardWidgetSchema),
  dependencyMappings: z.array(definitionImportDependencyMappingSchema).default([]),
  schemaPatches: z.array(definitionImportSchemaPatchSchema).default([]),
  conflicts: z.array(definitionImportConflictSchema),
  keyPrefixRemaps: z.array(
    z.object({ sourceId: z.string(), name: z.string(), from: z.string(), to: z.string() })
  ),
  errors: z.array(z.string()),
  fingerprint: z.string()
});

const definitionImportPreviewRequestSchema = z.object({
  source: definitionImportSourceSchema,
  selection: definitionImportSelectionSchema,
  renames: z.array(definitionImportRenameSchema).default([]),
  dependencyMappings: z.array(definitionImportDependencyMappingSchema).default([])
});

const definitionImportExecuteRequestSchema = z.object({
  source: definitionImportSourceSchema,
  selection: definitionImportSelectionSchema,
  renames: z.array(definitionImportRenameSchema).default([]),
  schemas: z.array(definitionImportDefinitionSchema),
  enums: z.array(definitionImportDefinitionSchema),
  documentTypes: z.array(definitionImportDefinitionSchema),
  relationSchemas: z.array(definitionImportDefinitionSchema),
  fieldGroups: z.array(definitionImportDefinitionSchema),
  dashboardWidgets: z.array(dashboardWidgetSchema),
  dependencyMappings: z.array(definitionImportDependencyMappingSchema).default([]),
  schemaPatches: z.array(definitionImportSchemaPatchSchema).default([]),
  keyPrefixRemaps: z.array(
    z.object({ sourceId: z.string(), name: z.string(), from: z.string(), to: z.string() })
  ),
  fingerprint: z.string(),
  confirmed: z.literal(true)
});

const definitionImportExecuteResponseSchema = z.object({
  schemas: z.number().int(),
  enums: z.number().int(),
  documentTypes: z.number().int(),
  relationSchemas: z.number().int(),
  fieldGroups: z.number().int(),
  dashboardWidgets: z.number().int(),
  updatedSchemas: z.number().int()
});

// ── Export/Import schemas ─────────────────────────────────────

const exportDataTypeSchema = z
  .enum([
    'config',
    'schemas',
    'relation_schemas',
    'entities',
    'relations',
    'projects',
    'content_nodes',
    'documents',
    'applications'
  ])
  .describe('Type of data to export/import');

const exportRequestSchema = z.object({
  include: z.array(exportDataTypeSchema).describe('Data types to include in the export'),
  options: z
    .object({
      entity_filters: z
        .object({
          schema_ids: z.array(z.string()).optional().describe('Filter entities by schema IDs'),
          owner_ids: z.array(z.string()).optional().describe('Filter entities by owner IDs'),
          lifecycle_ids: z
            .array(z.string())
            .optional()
            .describe('Filter entities by lifecycle state IDs'),
          include_subtrees: z.boolean().optional().describe('Include entity relationship subtrees')
        })
        .optional()
        .describe('Entity filtering options'),
      project_ids: z.array(z.string()).optional().describe('Specific project IDs to export'),
      include_grants: z.boolean().optional().describe('Include permission grants in export'),
      include_content: z.boolean().optional().describe('Include file content in export')
    })
    .optional()
    .describe('Export options')
});

const importParseResponseSchema = z.object({
  valid: z.boolean().describe('Whether the import file is valid'),
  version: z.string().describe('Export format version'),
  import_id: z.string().optional().describe('Unique identifier for a valid import session'),
  source_workspace: z
    .object({
      id: z.string().describe('Source workspace identifier'),
      name: z.string().describe('Source workspace name'),
      url_slug: z.string().describe('Source workspace URL slug')
    })
    .describe('Information about the source workspace'),
  available_data_types: z
    .array(exportDataTypeSchema)
    .describe('Data types available in the import file'),
  summary: z
    .object({
      config: z
        .object({
          lifecycle_states: z.number().int().describe('Number of lifecycle states'),
          teams: z.number().int().describe('Number of teams'),
          roles: z.number().int().describe('Number of roles'),
          capability_configurations: z
            .number()
            .int()
            .optional()
            .describe('Number of workspace capability configurations'),
          entity_drawer_profiles: z
            .number()
            .int()
            .optional()
            .describe('Number of entity drawer profiles')
        })
        .optional()
        .describe('Configuration summary'),
      schemas: z
        .object({
          count: z.number().int().describe('Total number of schemas'),
          conflicts: z.number().int().describe('Number of conflicting schemas')
        })
        .optional()
        .describe('Schema summary'),
      relation_schemas: z
        .object({
          count: z.number().int().describe('Total number of relation schemas'),
          conflicts: z.number().int().describe('Number of conflicting relation schemas')
        })
        .optional()
        .describe('Typed relation schema summary'),
      entities: z
        .object({
          count: z.number().int().describe('Total number of entities'),
          conflicts: z.number().int().describe('Number of conflicting entities')
        })
        .optional()
        .describe('Entity summary'),
      relations: z
        .object({
          count: z.number().int().describe('Total number of relation instances'),
          conflicts: z.number().int().describe('Number of conflicting relation instances')
        })
        .optional()
        .describe('Typed relation instance summary'),
      projects: z
        .object({
          count: z.number().int().describe('Total number of projects'),
          conflicts: z.number().int().describe('Number of conflicting projects')
        })
        .optional()
        .describe('Project summary'),
      content_nodes: z
        .object({
          count: z.number().int().describe('Total number of content nodes'),
          conflicts: z.number().int().describe('Number of conflicting content nodes')
        })
        .optional()
        .describe('Content node summary'),
      documents: z
        .object({
          count: z.number().int(),
          templates: z.number().int(),
          revisions: z.number().int(),
          conflicts: z.number().int()
        })
        .optional()
        .describe('Typed document summary'),
      applications: z
        .object({
          count: z.number().int(),
          dashboards: z.number().int(),
          conflicts: z.number().int()
        })
        .optional()
        .describe('Application and dashboard summary')
    })
    .describe('Summary of import data'),
  conflicts: z
    .array(
      z.object({
        type: exportDataTypeSchema.describe('Type of conflicting item'),
        item_id: z.string().describe('Item identifier'),
        item_name: z.string().describe('Item name'),
        conflict_reason: z
          .enum([
            'duplicate_name',
            'duplicate_slug',
            'duplicate_identity',
            'missing_dependency',
            'schema_mismatch'
          ])
          .describe('Reason for conflict'),
        existing_item: z.record(z.string(), z.unknown()).optional().describe('Existing item data'),
        import_item: z.record(z.string(), z.unknown()).describe('Import item data'),
        suggested_resolution: z
          .enum(['skip', 'merge', 'overwrite', 'rename'])
          .describe('Suggested resolution strategy')
      })
    )
    .describe('List of conflicts that need resolution'),
  errors: z.array(z.string()).describe('Import validation errors'),
  warnings: z.array(z.string()).describe('Import validation warnings'),
  diagnostics: z
    .array(
      z.object({
        code: z.enum([
          'invalid_archive',
          'invalid_manifest',
          'checksum_mismatch',
          'duplicate_import_item',
          'missing_reference',
          'filtered_field',
          'missing_content_file',
          'unresolved_conflict'
        ]),
        item_type: exportDataTypeSchema.optional(),
        item_id: z.string().optional(),
        message: z.string()
      })
    )
    .optional()
});

const importExecuteRequestSchema = z.object({
  import_id: z.string().describe('Import session identifier from parse response'),
  include: z.array(exportDataTypeSchema).describe('Data types to import'),
  conflict_resolutions: z
    .record(
      z.string(),
      z.object({
        action: z.enum(['skip', 'merge', 'overwrite', 'rename']).describe('Resolution action'),
        new_name: z.string().optional().describe('New name for rename action')
      })
    )
    .describe('Resolutions for conflicts (keyed by item_id)'),
  options: z
    .object({
      preserve_ids: z.boolean().optional().describe('Preserve original IDs from source workspace'),
      update_references: z.boolean().optional().describe('Update references to match new IDs')
    })
    .optional()
    .describe('Import execution options')
});

const importExecuteResponseSchema = z.object({
  success: z.boolean().describe('Whether the import was successful'),
  imported: z
    .object({
      config: z
        .object({
          lifecycle_states: z.number().int().describe('Number of lifecycle states imported'),
          teams: z.number().int().describe('Number of teams imported'),
          roles: z.number().int().describe('Number of roles imported'),
          capability_configurations: z
            .number()
            .int()
            .optional()
            .describe('Number of workspace capability configurations imported'),
          entity_drawer_profiles: z
            .number()
            .int()
            .optional()
            .describe('Number of entity drawer profiles imported')
        })
        .optional()
        .describe('Configuration import results'),
      schemas: z
        .object({
          created: z.number().int().describe('Number of schemas created'),
          updated: z.number().int().describe('Number of schemas updated')
        })
        .optional()
        .describe('Schema import results'),
      relation_schemas: z
        .object({
          created: z.number().int().describe('Number of relation schemas created'),
          updated: z.number().int().describe('Number of relation schemas updated')
        })
        .optional()
        .describe('Relation schema import results'),
      entities: z
        .object({
          created: z.number().int().describe('Number of entities created'),
          updated: z.number().int().describe('Number of entities updated'),
          skipped: z.number().int().describe('Number of entities skipped')
        })
        .optional()
        .describe('Entity import results'),
      relations: z
        .object({
          created: z.number().int().describe('Number of relation instances created'),
          updated: z.number().int().describe('Number of relation instances updated'),
          skipped: z.number().int().describe('Number of relation instances skipped')
        })
        .optional()
        .describe('Relation instance import results'),
      projects: z
        .object({
          created: z.number().int().describe('Number of projects created'),
          updated: z.number().int().describe('Number of projects updated')
        })
        .optional()
        .describe('Project import results'),
      content_nodes: z
        .object({
          created: z.number().int().describe('Number of content nodes created'),
          updated: z.number().int().describe('Number of content nodes updated')
        })
        .optional()
        .describe('Content node import results'),
      documents: z
        .object({
          created: z.number().int(),
          templates: z.number().int(),
          metadata: z.number().int(),
          revisions: z.number().int()
        })
        .optional()
        .describe('Typed document import results'),
      applications: z
        .object({
          created: z.number().int(),
          updated: z.number().int(),
          dashboards: z.number().int()
        })
        .optional()
        .describe('Application and dashboard import results')
    })
    .describe('Summary of imported items'),
  errors: z.array(z.string()).describe('Import execution errors'),
  warnings: z.array(z.string()).describe('Import execution warnings'),
  failure: z
    .object({
      stage: z.enum(['validation', 'planning', 'storage', 'persistence']),
      message: z.string(),
      affected_items: z.array(z.string()),
      compensation: z.enum(['not_required', 'completed', 'failed']),
      recovery: z.literal('reupload_archive')
    })
    .optional()
});

// ── Contract ──────────────────────────────────────────────────

export const workspaceManagementContract = oc.tag('Workspaces').router({
  workspaces: {
    list: oc
      .route({
        method: 'GET',
        path: '/workspaces',
        inputStructure: 'detailed',
        summary: 'List all workspaces',
        description:
          'Retrieves all workspaces the authenticated user has access to. Results include workspace metadata and configuration.',
        tags: ['Workspaces']
      })
      .output(z.array(workspaceSchema)),
    create: oc
      .route({
        method: 'POST',
        path: '/workspaces',
        inputStructure: 'detailed',
        summary: 'Create new workspace',
        description:
          'Creates a new workspace with the specified configuration. Can optionally create from a template or replicate from an existing workspace.',
        tags: ['Workspaces']
      })
      .input(
        z.object({
          body: z.object({
            name: z.string().describe('Workspace name'),
            description: z.string().optional().describe('Workspace description'),
            color: z.string().optional().describe('Workspace color (hex format)'),
            date_format: workspaceDateFormatEnum
              .optional()
              .describe('Preferred date display format'),
            time_format: workspaceTimeFormatEnum
              .optional()
              .describe('Preferred time display format'),
            slug: z
              .string()
              .optional()
              .describe('Custom URL slug (auto-generated if not provided)'),
            badge: z.string().optional().describe('Workspace badge/icon'),
            template: z.string().optional().describe('Template ID to create from'),
            cross_cutting_templates: z
              .array(z.string())
              .optional()
              .describe('Cross-cutting template IDs to add to the workspace'),
            template_dependency_mappings: z
              .array(
                z.object({
                  dependency_id: z.string().min(1),
                  targets: z
                    .array(
                      z.object({
                        template_id: z.string().min(1),
                        sym_id: z.string().min(1)
                      })
                    )
                    .min(1)
                })
              )
              .optional()
              .describe('Mappings for dependencies required by selected templates'),
            replicate_from: z.string().optional().describe('Workspace ID to replicate from'),
            include: z
              .array(z.string())
              .optional()
              .describe('Data types to include when replicating')
          })
        })
      )
      .output(workspaceSchema),
    update: oc
      .route({
        method: 'PUT',
        path: '/workspaces/{workspace}',
        inputStructure: 'detailed',
        summary: 'Update workspace',
        description:
          'Updates workspace metadata and configuration. Requires workspace admin permissions.',
        tags: ['Workspaces']
      })
      .input(
        z.object({
          params: ws,
          body: z.object({
            name: z.string().describe('Workspace name'),
            description: z.string().optional().describe('Workspace description'),
            url_slug: z.string().optional().describe('URL slug'),
            short_code: z.string().optional().describe('Short code'),
            color: z.string().optional().describe('Workspace color (hex format)'),
            date_format: workspaceDateFormatEnum
              .optional()
              .describe('Preferred date display format'),
            time_format: workspaceTimeFormatEnum
              .optional()
              .describe('Preferred time display format')
          })
        })
      )
      .output(workspaceSchema),
    remove: oc
      .route({
        method: 'DELETE',
        path: '/workspaces/{workspace}',
        inputStructure: 'detailed',
        summary: 'Delete workspace',
        description:
          'Permanently deletes a workspace and all its data. This operation cannot be undone. Requires workspace admin permissions.',
        tags: ['Workspaces']
      })
      .input(
        z.object({
          params: ws
        })
      )
      .output(deleteWorkspaceResponseSchema),
    templates: oc
      .route({
        method: 'GET',
        path: '/workspaces/templates',
        inputStructure: 'detailed',
        summary: 'List workspace templates',
        description:
          'Retrieves available workspace templates that can be used to create new workspaces with pre-configured schemas and settings.',
        tags: ['Workspaces']
      })
      .output(z.array(workspaceTemplateSchema)),
    definitionImportSources: oc
      .route({
        method: 'GET',
        path: '/{workspace}/definition-import/sources',
        inputStructure: 'detailed',
        summary: 'List definition import sources',
        description:
          'Lists built-in templates and workspaces available as definition import sources.',
        tags: ['Workspaces']
      })
      .input(z.object({ params: ws }))
      .output(z.array(definitionImportSourceOptionSchema)),
    definitionImportPreview: oc
      .route({
        method: 'POST',
        path: '/{workspace}/definition-import/preview',
        inputStructure: 'detailed',
        summary: 'Preview definition import',
        description:
          'Resolves selected schema, enum, document-type, relation-schema, and field-group dependencies and conflicts.',
        tags: ['Workspaces']
      })
      .input(z.object({ params: ws, body: definitionImportPreviewRequestSchema }))
      .output(definitionImportPreviewSchema),
    definitionImportExecute: oc
      .route({
        method: 'POST',
        path: '/{workspace}/definition-import/execute',
        inputStructure: 'detailed',
        summary: 'Execute definition import',
        description:
          'Creates the confirmed definition set atomically in the destination workspace. Returns 409 when the workspace has staged schema draft items (regardless of schema change mode; publish or discard the draft first), when the import plan has errors, or when the selection conflicts with existing definitions.',
        tags: ['Workspaces']
      })
      .input(z.object({ params: ws, body: definitionImportExecuteRequestSchema }))
      .output(definitionImportExecuteResponseSchema),
    export: oc
      .route({
        method: 'POST',
        path: '/{workspace}/export',
        inputStructure: 'detailed',
        outputStructure: 'detailed',
        summary: 'Export workspace data',
        description:
          'Exports workspace data including configuration, schemas, entities, projects, and content. Returns a downloadable file with the exported data.',
        tags: ['Workspaces']
      })
      .input(
        z.object({
          params: ws,
          body: exportRequestSchema
        })
      )
      .output(
        z.object({
          headers: z
            .record(z.string(), z.string())
            .describe('Response headers including Content-Disposition'),
          body: z.instanceof(Blob).describe('Export file as binary blob')
        })
      ),
    importParse: oc
      .route({
        method: 'POST',
        path: '/{workspace}/import/parse',
        inputStructure: 'detailed',
        summary: 'Parse import file',
        description:
          'Validates and analyzes an import file, identifying conflicts and providing a summary. This is the first step in the import process.',
        tags: ['Workspaces']
      })
      .input(
        z.object({
          params: ws,
          body: z.object({
            file: z.union([z.instanceof(File), z.instanceof(Blob)]).describe('Import file to parse')
          })
        })
      )
      .output(importParseResponseSchema),
    importExecute: oc
      .route({
        method: 'POST',
        path: '/{workspace}/import/execute',
        inputStructure: 'detailed',
        summary: 'Execute import',
        description:
          'Executes the import with the specified conflict resolutions. This is the second step after parsing the import file.',
        tags: ['Workspaces']
      })
      .input(
        z.object({
          params: ws,
          body: importExecuteRequestSchema
        })
      )
      .output(importExecuteResponseSchema)
  }
});

// ── Workspace Types ───────────────────────────────────────────

export type Workspace = z.infer<typeof workspaceSchema>;

// ── Request Types ─────────────────────────────────────────────

// ── Workspace Configuration ───────────────────────────────────

export type WorkspaceLifecycleState = {
  id: string;
  label: string;
  color: string;
  sort_order: number;
  /** Whether this is the workspace's configured "deprecated" lifecycle state (#1718). */
  is_deprecated_state?: boolean;
};

export type WorkspaceOwnerOption = {
  id: string;
  name: string;
  sort_order: number;
  color?: string | null;
  description?: string;
};

export type WorkspaceRoleCapability = WorkspaceCapability;

export type WorkspaceRoleDefinition = {
  id: string;
  name: string;
  description: string;
  tone: string;
  builtin: boolean;
  capabilities: WorkspaceRoleCapability[];
  created_at?: string;
  updated_at?: string;
};

export type CreateWorkspaceRoleRequest = {
  name: string;
  description: string;
  tone?: string;
  capabilities: WorkspaceRoleCapability[];
};

export type UpdateWorkspaceRoleRequest = CreateWorkspaceRoleRequest;

// ── Workspace Members ─────────────────────────────────────────

export type WorkspaceUserInfo = {
  id: string;
  email: string | null;
  display_name: string;
  auth_provider: 'local' | 'oidc';
  is_active: boolean;
  color?: string | null;
};

// ── Export/Import Types ───────────────────────────────────────

export type ExportDataType = z.infer<typeof exportDataTypeSchema>;
export type ExportRequest = z.infer<typeof exportRequestSchema>;
export type ImportParseResponse = z.infer<typeof importParseResponseSchema>;
export type ImportExecuteRequest = z.infer<typeof importExecuteRequestSchema>;
export type ImportExecuteResponse = z.infer<typeof importExecuteResponseSchema>;
export type DefinitionImportSource = z.infer<typeof definitionImportSourceSchema>;
export type DefinitionImportSelection = z.infer<typeof definitionImportSelectionSchema>;
export type DefinitionImportRename = z.infer<typeof definitionImportRenameSchema>;
export type DefinitionImportPreview = z.infer<typeof definitionImportPreviewSchema>;
export type DefinitionImportPreviewRequest = z.infer<typeof definitionImportPreviewRequestSchema>;
export type DefinitionImportExecuteRequest = z.infer<typeof definitionImportExecuteRequestSchema>;
export type DefinitionImportExecuteResponse = z.infer<typeof definitionImportExecuteResponseSchema>;
export type WorkspaceTemplate = z.infer<typeof workspaceTemplateSchema>;
export type TemplateDependencyDescriptor = z.infer<typeof templateDependencyDescriptorSchema>;
export type TemplateDefinitionSummary = z.infer<typeof templateDefinitionSummarySchema>;
export type DefinitionImportDependencyMapping = z.infer<
  typeof definitionImportDependencyMappingSchema
>;
export type DefinitionImportSchemaPatch = z.infer<typeof definitionImportSchemaPatchSchema>;
