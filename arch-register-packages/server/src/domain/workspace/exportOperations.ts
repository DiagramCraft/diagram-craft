import { createHash } from 'node:crypto';
import type { DatabaseAdapter } from '../../db/database';
import type { StorageAdapter } from '../../storage/storage';
import type { WorkspaceAuthorizationContext } from '@arch-register/permissions';
import { PermissionChecker } from '@arch-register/permissions';
import { httpAssert } from '../../utils/httpAssert';
import { filterKnownRestrictedFieldGroups } from '../auth/fieldGroupAccessControl';
import { filterRelationFieldData } from '../catalog/relationHelpers';
import { canViewTypedRelation } from '../catalog/relationAccessControl';
import { listAllRelations } from '../catalog/relationOperations';
import type {
  ExportOptions,
  ExportManifest,
  ExportConfig,
  ExportGovernanceConfig,
  ExportSchema,
  ExportRelationSchema,
  ExportEntity,
  ExportRelation,
  ExportDiagnostic,
  ExportProject,
  ExportContentNode,
  ExportApplicationData,
  ExportDocumentData,
  ExportSharedFieldGroup,
  ExportDashboard
} from './exportTypes';
import type { WorkspaceDashboardDbResult } from '../dashboard/db/dashboardDatabase';
import type { SharedFieldGroupLink } from '@arch-register/api-types/schemaContract';
import type { SharedFieldGroupDbResult } from '../catalog/db/catalogDatabase';
import { DOCUMENT_STATUS_CASE_KIND } from '../document/documentWorkflowOperations';
import { parseGovernanceWorkflowConfig } from '../governance/governanceWorkflowConfig';
import {
  ENTITY_CHANGE_POLICY_CASE_KIND,
  RELATION_CHANGE_POLICY_CASE_KIND,
  ENTITY_DEPRECATION_POLICY_CASE_KIND,
  getRelationApprovalPoliciesBySchema,
  getSchemaGovernancePoliciesBySchema
} from '../governance/schemaGovernancePolicy';
import { entityDrawerConfigurationSchema } from '@arch-register/api-types/entityDrawerConfiguration';

const checker = new PermissionChecker();

// Shared by exportSchemas and exportRelationSchemas: both resolve a schema's
// `shared_field_group_links` into the full `ExportSharedFieldGroup` definitions the archive embeds
// alongside the schema, so an import can recreate the groups without a separate lookup pass.
const resolveSharedFieldGroups = (
  links: SharedFieldGroupLink[] | undefined,
  sharedGroupsById: Map<string, SharedFieldGroupDbResult>
): ExportSharedFieldGroup[] =>
  (links ?? []).flatMap(link => {
    const group = sharedGroupsById.get(link.groupId);
    return group
      ? [
          {
            id: group.id,
            name: group.name,
            description: group.description,
            fields: group.fields,
            sort_order: group.sort_order
          }
        ]
      : [];
  });

export const exportWorkspace = async (
  db: DatabaseAdapter,
  storage: StorageAdapter | undefined,
  authCtx: WorkspaceAuthorizationContext,
  workspace: string,
  options: ExportOptions
): Promise<{
  manifest: ExportManifest;
  data: {
    config?: ExportConfig;
    schemas?: ExportSchema[];
    relation_schemas?: ExportRelationSchema[];
    entities?: ExportEntity[];
    relations?: ExportRelation[];
    projects?: ExportProject[];
    content_nodes?: ExportContentNode[];
    documents?: ExportDocumentData;
    applications?: ExportApplicationData;
  };
  contentFiles?: Map<string, Buffer>;
}> => {
  // Check export permission
  httpAssert.true(checker.hasWorkspaceCapability(authCtx, 'ws.settings'), {
    status: 403,
    message: 'You do not have permission to export this workspace'
  });

  const workspaceData = await db.workspace.getWorkspace(workspace);
  httpAssert.present(workspaceData, { status: 404, message: 'Workspace not found' });

  const exportedAt = new Date().toISOString();
  const user = await db.auth.getUser(authCtx.userId);
  const exportedBy = user?.email ?? user?.display_name ?? authCtx.userId;

  const data: {
    config?: ExportConfig;
    schemas?: ExportSchema[];
    relation_schemas?: ExportRelationSchema[];
    entities?: ExportEntity[];
    relations?: ExportRelation[];
    projects?: ExportProject[];
    content_nodes?: ExportContentNode[];
    documents?: ExportDocumentData;
    applications?: ExportApplicationData;
  } = {};

  const statistics = {
    entity_count: 0,
    project_count: 0,
    schema_count: 0,
    relation_schema_count: 0,
    relation_count: 0,
    content_node_count: 0,
    total_content_size_bytes: 0,
    document_type_count: 0,
    document_template_count: 0,
    document_revision_count: 0,
    application_count: 0
  };

  // Export configuration
  if (options.include.includes('config')) {
    data.config = await exportConfig(db, workspace);
  }

  // Export schemas
  if (options.include.includes('schemas')) {
    data.schemas = await exportSchemas(db, workspace);
    statistics.schema_count = data.schemas.length;
  }

  const exportDiagnostics: ExportDiagnostic[] = [];

  // Export typed relation schemas. Relation schemas may be useful on their own, but their
  // endpoint schema dependencies are recorded when entity schemas are not part of the archive.
  if (options.include.includes('relation_schemas')) {
    data.relation_schemas = await exportRelationSchemas(db, workspace);
    statistics.relation_schema_count = data.relation_schemas.length;
    const entitySchemaIds = new Set(data.schemas?.map(schema => schema.id) ?? []);
    for (const relationSchema of data.relation_schemas) {
      const referencedEntitySchemaIds = new Set([
        ...(relationSchema.in_schema_ids === 'any' ? [] : relationSchema.in_schema_ids),
        ...(relationSchema.out_schema_ids === 'any' ? [] : relationSchema.out_schema_ids)
      ]);
      for (const entitySchemaId of referencedEntitySchemaIds) {
        if (entitySchemaIds.has(entitySchemaId)) continue;
        exportDiagnostics.push({
          code: 'missing_reference',
          item_type: 'relation_schemas',
          item_id: relationSchema.id,
          message: `Relation schema '${relationSchema.name}' references entity schema '${entitySchemaId}', which is not included in the export`
        });
      }
    }
  }

  // Export entities
  if (options.include.includes('entities')) {
    const result = await exportEntities(
      db,
      authCtx,
      workspace,
      options.entity_filters,
      options.include_grants ?? false
    );
    data.entities = result.entities;
    exportDiagnostics.push(...result.diagnostics);
    statistics.entity_count = data.entities.length;
  }

  if (options.include.includes('relations')) {
    const result = await exportRelations(
      db,
      authCtx,
      workspace,
      data.relation_schemas,
      data.entities
    );
    data.relations = result.relations;
    exportDiagnostics.push(...result.diagnostics);
    statistics.relation_count = data.relations.length;
  }

  // Export projects
  if (options.include.includes('projects')) {
    data.projects = await exportProjects(db, workspace, options.project_ids);
    statistics.project_count = data.projects.length;
  }

  // Export content nodes
  const includeContent = options.include_content ?? true;
  let contentFiles: Map<string, Buffer> | undefined;
  if (options.include.includes('content_nodes')) {
    const result = await exportContentNodes(
      db,
      storage,
      workspace,
      options.project_ids,
      includeContent
    );
    data.content_nodes = result.nodes;
    contentFiles = result.contentFiles;
    statistics.content_node_count = result.nodes.length;
    statistics.total_content_size_bytes = result.nodes.reduce(
      (sum, node) => sum + node.size_bytes,
      0
    );
  }

  if (options.include.includes('documents')) {
    data.documents = await exportDocuments(db, workspace, options.project_ids);
    statistics.document_type_count = data.documents.types.length;
    statistics.document_template_count = data.documents.templates.length;
    statistics.document_revision_count = data.documents.revisions.length;
  }

  if (options.include.includes('applications')) {
    data.applications = await exportApplications(db, workspace);
    statistics.application_count = data.applications.applications.length;
  }

  const manifest: ExportManifest = {
    version: '1.0',
    format: 'zip-multi-file',
    exported_at: exportedAt,
    exported_by: exportedBy,
    source_workspace: {
      id: workspaceData.id,
      name: workspaceData.name,
      url_slug: workspaceData.url_slug
    },
    export_options: options.include,
    files: {
      ...(data.config && { config: 'config.json' }),
      ...(data.schemas && { schemas: 'schemas.json' }),
      ...(data.relation_schemas && { relation_schemas: 'relation-schemas.json' }),
      ...(data.entities && { entities: 'entities.json' }),
      ...(data.relations && { relations: 'relations.json' }),
      ...(data.projects && { projects: 'projects.json' }),
      ...(data.content_nodes && { content_nodes: 'content-nodes.json' }),
      ...(data.documents && { documents: 'documents.json' }),
      ...(data.applications && { applications: 'applications.json' }),
      ...(data.content_nodes && includeContent && { content_directory: 'content/' })
    },
    statistics,
    checksums: {},
    ...(exportDiagnostics.length > 0 && { export_diagnostics: exportDiagnostics })
  };

  return { manifest, data, contentFiles };
};

const exportConfig = async (db: DatabaseAdapter, workspace: string): Promise<ExportConfig> => {
  const [lifecycleStates, teams, customRoles, capabilityConfigurations, entityDrawerConfiguration] =
    await Promise.all([
      db.workspace.listLifecycleStates(workspace),
      db.workspace.listTeams(workspace),
      db.workspace.listCustomWorkspaceRoles(workspace),
      db.workspace.listWorkspaceCapabilityConfigurations(workspace),
      db.workspace.getWorkspaceEntityDrawerConfiguration(workspace)
    ]);
  const parsedEntityDrawerConfiguration = entityDrawerConfigurationSchema.safeParse(
    entityDrawerConfiguration?.configuration
  );

  return {
    lifecycle_states: lifecycleStates.map(state => ({
      id: state.id,
      label: state.label,
      color: state.color,
      sort_order: state.sort_order
    })),
    teams: teams.map(team => ({
      id: team.id,
      name: team.name,
      sort_order: team.sort_order,
      color: team.color,
      description: team.description
    })),
    roles: customRoles.map(role => ({
      id: role.id,
      name: role.name,
      description: role.description,
      tone: role.tone,
      capabilities: role.capabilities
    })),
    ...(capabilityConfigurations.length > 0 && {
      capability_configurations: capabilityConfigurations.map(configuration => ({
        id: configuration.id,
        type: configuration.type,
        bindings: configuration.bindings
      }))
    }),
    ...(parsedEntityDrawerConfiguration.success && {
      entity_drawer_configuration: parsedEntityDrawerConfiguration.data
    })
  };
};

/** One entry per covered schema; workflows shared by several schemas list the others in `shared_with`. */
const groupGovernanceConfigsBySchema = (
  rows: Awaited<ReturnType<DatabaseAdapter['governanceCaseConfig']['listCaseConfig']>>
) => {
  const bySchema = new Map<string, ExportGovernanceConfig[]>();
  for (const row of rows) {
    for (const schemaId of row.case_subkinds) {
      const others = row.case_subkinds.filter(other => other !== schemaId);
      const entries = bySchema.get(schemaId) ?? [];
      entries.push({
        case_kind: row.case_kind,
        name: row.name,
        description: row.description,
        enabled: row.enabled,
        config: parseGovernanceWorkflowConfig(row.config, row.enabled),
        ...(others.length > 0 && { shared_with: others })
      });
      bySchema.set(schemaId, entries);
    }
  }
  return bySchema;
};

const exportSchemas = async (db: DatabaseAdapter, workspace: string): Promise<ExportSchema[]> => {
  const [schemas, policiesBySchema, governanceRows, categories] = await Promise.all([
    db.catalog.listSchemas(workspace),
    getSchemaGovernancePoliciesBySchema(db, workspace),
    db.governanceCaseConfig?.listCaseConfig(workspace) ?? Promise.resolve([]),
    db.catalog.listCategories(workspace)
  ]);
  const categoryNamesById = new Map(categories.map(category => [category.id, category.name]));
  const sharedGroups = await db.catalog.listSharedFieldGroups(workspace);
  const sharedGroupsById = new Map(sharedGroups.map(group => [group.id, group]));
  const governanceRowsBySchema = groupGovernanceConfigsBySchema(
    governanceRows.filter(
      row =>
        row.case_kind === ENTITY_CHANGE_POLICY_CASE_KIND ||
        row.case_kind === ENTITY_DEPRECATION_POLICY_CASE_KIND
    )
  );

  return schemas.map(schema => ({
    id: schema.id,
    name: schema.name,
    category: (schema.category_id && categoryNamesById.get(schema.category_id)) ?? null,
    fields: schema.fields,
    groups: schema.groups ?? [],
    shared_field_group_links: schema.shared_field_group_links ?? [],
    shared_field_groups: resolveSharedFieldGroups(
      schema.shared_field_group_links,
      sharedGroupsById
    ),
    templates: schema.templates ?? [],
    color: schema.color,
    icon: schema.icon,
    default_owner: schema.default_owner,
    key_prefix: schema.key_prefix,
    entity_approval_policy: policiesBySchema.get(schema.id)?.entity_approval_policy ?? 'disabled',
    deprecation_policy: policiesBySchema.get(schema.id)?.deprecation_policy ?? 'disabled',
    governance_configs: governanceRowsBySchema.get(schema.id) ?? []
  }));
};

const exportRelationSchemas = async (
  db: DatabaseAdapter,
  workspace: string
): Promise<ExportRelationSchema[]> => {
  const [schemas, sharedGroups, categories, policiesBySchema, governanceRows] = await Promise.all([
    db.relation.listRelationSchemas(workspace),
    db.catalog.listSharedFieldGroups(workspace),
    db.catalog.listCategories(workspace),
    getRelationApprovalPoliciesBySchema(db, workspace),
    db.governanceCaseConfig?.listCaseConfigForKind(workspace, RELATION_CHANGE_POLICY_CASE_KIND) ??
      Promise.resolve([])
  ]);
  const governanceRowsBySchema = groupGovernanceConfigsBySchema(governanceRows);
  const sharedGroupsById = new Map(sharedGroups.map(group => [group.id, group]));
  const categoryNamesById = new Map(categories.map(category => [category.id, category.name]));

  return schemas.map(schema => ({
    id: schema.id,
    name: schema.name,
    category: (schema.category_id && categoryNamesById.get(schema.category_id)) ?? null,
    description: schema.description,
    in_schema_ids: schema.in_schema_ids,
    out_schema_ids: schema.out_schema_ids,
    in_label: schema.in_label ?? null,
    out_label: schema.out_label ?? null,
    fields: schema.fields,
    groups: schema.groups ?? [],
    shared_field_group_links: schema.shared_field_group_links ?? [],
    shared_field_groups: resolveSharedFieldGroups(
      schema.shared_field_group_links,
      sharedGroupsById
    ),
    color: schema.color,
    icon: schema.icon,
    relation_approval_policy: policiesBySchema.get(schema.id) ?? 'disabled',
    governance_configs: governanceRowsBySchema.get(schema.id) ?? [],
    unique_endpoint_pair: schema.unique_endpoint_pair ?? false,
    version: schema.version ?? 1
  }));
};

const exportRelations = async (
  db: DatabaseAdapter,
  authCtx: WorkspaceAuthorizationContext,
  workspace: string,
  relationSchemas?: ExportRelationSchema[],
  entities?: ExportEntity[]
): Promise<{ relations: ExportRelation[]; diagnostics: ExportDiagnostic[] }> => {
  const rows = await listAllRelations(db, workspace, {});

  const relationSchemaIds = new Set(relationSchemas?.map(schema => schema.id) ?? []);
  const entityIds = new Set(entities?.map(entity => entity.id) ?? []);
  const entitySchemas = await db.catalog.listSchemas(workspace);
  const entitySchemaById = new Map(entitySchemas.map(schema => [schema.id, schema]));
  const exportedEntitySchemaByEntityId = new Map(
    (entities ?? []).map(entity => [entity.id, entitySchemaById.get(entity.schema_id)])
  );
  const diagnostics: ExportDiagnostic[] = [];
  const relations: ExportRelation[] = [];

  for (const row of rows) {
    if (!relationSchemaIds.has(row.schema_id)) {
      diagnostics.push({
        code: 'missing_reference',
        item_type: 'relations',
        item_id: row.id,
        message: `Relation '${row.id}' references relation schema '${row.schema_id}', which is not included in the export`
      });
      continue;
    }
    if (!entityIds.has(row.in_entity_id) || !entityIds.has(row.out_entity_id)) {
      diagnostics.push({
        code: 'filtered_reference',
        item_type: 'relations',
        item_id: row.id,
        message: `Relation '${row.id}' was omitted because both endpoint entities must be included in the export`
      });
      continue;
    }
    if (
      !canViewTypedRelation(
        authCtx,
        [
          {
            schema: exportedEntitySchemaByEntityId.get(row.in_entity_id),
            direction: 'in'
          },
          {
            schema: exportedEntitySchemaByEntityId.get(row.out_entity_id),
            direction: 'out'
          }
        ],
        row.schema_id
      )
    ) {
      diagnostics.push({
        code: 'filtered_reference',
        item_type: 'relations',
        item_id: row.id,
        message: `Relation '${row.id}' was omitted because its typed relation owner field is not visible to the exporter`
      });
      continue;
    }
    const schema = relationSchemas?.find(item => item.id === row.schema_id);
    const filteredData = filterRelationFieldData(
      authCtx,
      schema as Parameters<typeof filterRelationFieldData>[1],
      row.data
    );
    if (Object.keys(filteredData).length !== Object.keys(row.data).length) {
      diagnostics.push({
        code: 'filtered_field',
        item_type: 'relations',
        item_id: row.id,
        message: `Restricted relation field values were omitted from relation '${row.id}'`
      });
    }
    relations.push({
      id: row.id,
      schema_id: row.schema_id,
      in_entity_id: row.in_entity_id,
      out_entity_id: row.out_entity_id,
      data: filteredData,
      version: row.version,
      approval_policy_override: row.approval_policy_override,
      created_at: row.created_at.toISOString(),
      updated_at: row.updated_at.toISOString()
    });
  }

  return { relations, diagnostics };
};

const exportEntities = async (
  db: DatabaseAdapter,
  authCtx: WorkspaceAuthorizationContext,
  workspace: string,
  filters?: {
    schema_ids?: string[];
    owner_ids?: string[];
    lifecycle_ids?: string[];
    include_subtrees?: boolean;
  },
  includeGrants = false
): Promise<{ entities: ExportEntity[]; diagnostics: ExportDiagnostic[] }> => {
  const schemas = await db.catalog.listSchemas(workspace);
  const schemaById = new Map(schemas.map(schema => [schema.id, schema]));

  let entities = await db.catalog.listEntities(workspace);

  if (filters?.schema_ids?.length) {
    entities = entities.filter(e => filters.schema_ids!.includes(e.schema_id));
  }
  if (filters?.owner_ids?.length) {
    entities = entities.filter(e => e.owner !== null && filters.owner_ids!.includes(e.owner));
  }
  if (filters?.lifecycle_ids?.length) {
    entities = entities.filter(
      e => e.lifecycle !== null && filters.lifecycle_ids!.includes(e.lifecycle)
    );
  }

  const grantsMap = new Map<string, Awaited<ReturnType<typeof db.catalog.getEntityGrants>>>();
  if (includeGrants) {
    await Promise.all(
      entities.map(async e => {
        grantsMap.set(e.id, await db.catalog.getEntityGrants(workspace, e.id));
      })
    );
  }

  const diagnostics: ExportDiagnostic[] = [];
  const exportedEntities = entities.map(e => {
    const filteredData = filterKnownRestrictedFieldGroups(
      authCtx,
      schemaById.get(e.schema_id) ?? null,
      e.data
    );
    if (Object.keys(filteredData).length !== Object.keys(e.data).length) {
      diagnostics.push({
        code: 'filtered_field',
        item_type: 'entities',
        item_id: e.id,
        message: `Restricted entity field values were omitted from entity '${e.id}'`
      });
    }

    return {
      id: e.id,
      public_id: e.public_id,
      schema_id: e.schema_id,
      name: e.name,
      slug: e.slug,
      namespace: e.namespace,
      description: e.description,
      owner: e.owner,
      lifecycle: e.lifecycle,
      target_lifecycle: e.target_lifecycle,
      target_lifecycle_date: e.target_lifecycle_date,
      tags: e.tags,
      links: e.links,
      data: filteredData,
      project_id: e.project_id,
      ...(includeGrants && {
        grants: (grantsMap.get(e.id) ?? []).map(g => ({
          id: g.id,
          principal_type: g.principal_type,
          principal_id: g.principal_id,
          role: g.role,
          applies_to: g.applies_to
        }))
      })
    };
  });

  return { entities: exportedEntities, diagnostics };
};

const toExportDashboard = (row: WorkspaceDashboardDbResult): ExportDashboard => ({
  id: row.id,
  name: row.name,
  key: row.key,
  description: row.description,
  icon: row.icon,
  rail_label: row.rail_label,
  app_key: row.app_key,
  widgets: row.layout,
  sidebar: row.sidebar
});

const exportApplications = async (
  db: DatabaseAdapter,
  workspace: string
): Promise<ExportApplicationData> => {
  // `dashboard.list` returns only workspace home dashboards; application dashboards are fetched
  // per application.
  const [applications, homeDashboards, policies] = await Promise.all([
    db.application.list(workspace),
    db.dashboard.list(workspace),
    db.workspace.listWorkspaceApplicationAccessPolicies(workspace)
  ]);
  const applicationDashboards = new Map(
    await Promise.all(
      applications.map(
        async application =>
          [application.id, await db.dashboard.listByApplication(workspace, application.id)] as const
      )
    )
  );
  const policyByKey = new Map(policies.map(policy => [policy.application_id, policy]));
  const byOrder = (a: WorkspaceDashboardDbResult, b: WorkspaceDashboardDbResult) =>
    (a.application_order ?? a.sort_order) - (b.application_order ?? b.sort_order);

  return {
    applications: [...applications]
      .sort((a, b) => a.sort_order - b.sort_order)
      .map(application => {
        const policy = policyByKey.get(application.key);
        return {
          id: application.key,
          key: application.key,
          name: application.name,
          description: application.description,
          accent_color: application.accent_color,
          dashboards: [...(applicationDashboards.get(application.id) ?? [])]
            .sort(byOrder)
            .map(toExportDashboard),
          access_policy: policy ? { mode: policy.mode, team_ids: policy.team_ids } : null
        };
      }),
    home_dashboards: [...homeDashboards]
      .filter(dashboard => dashboard.application_id == null)
      .sort((a, b) => a.sort_order - b.sort_order)
      .map(toExportDashboard)
  };
};

const exportProjects = async (
  db: DatabaseAdapter,
  workspace: string,
  projectIds?: string[]
): Promise<ExportProject[]> => {
  let projects = await db.project.projects.listProjects(workspace);

  // Filter by project IDs if specified
  if (projectIds && projectIds.length > 0) {
    projects = projects.filter(p => projectIds.includes(p.id));
  }

  return projects.map(project => ({
    id: project.id,
    name: project.name,
    description: project.description,
    owner: project.owner,
    status: project.status,
    pinned: project.pinned,
    start_date: project.start_date,
    target_date: project.target_date,
    color: project.color
  }));
};

const exportContentNodes = async (
  db: DatabaseAdapter,
  storage: StorageAdapter | undefined,
  workspace: string,
  projectIds?: string[],
  includeContent = true
): Promise<{ nodes: ExportContentNode[]; contentFiles: Map<string, Buffer> }> => {
  let contentNodes = await db.project.contentNodes.listAllContentNodes(workspace);

  // Filter by project IDs if specified
  if (projectIds && projectIds.length > 0) {
    contentNodes = contentNodes.filter(
      node => node.project_id && projectIds.includes(node.project_id)
    );
  }

  const nodes: ExportContentNode[] = [];
  const contentFiles = new Map<string, Buffer>();

  for (const node of contentNodes) {
    const exportNode: ExportContentNode = {
      id: node.id,
      project_id: node.project_id,
      entity_id: node.entity_id,
      parent_id: node.parent_id,
      path: node.path,
      name: node.name,
      type: node.type,
      size_bytes: node.size_bytes,
      is_template: node.is_template,
      is_workspace_template: node.is_workspace_template,
      is_folder_default: node.is_folder_default ?? false
    };

    // Add content file references and read actual content if requested
    if (includeContent && node.type !== 'folder' && storage) {
      try {
        const fileExt = node.type === 'diagram' ? 'json' : node.type === 'markdown' ? 'md' : 'bin';
        const contentPath = `content/${node.type}s/${node.id}.${fileExt}`;

        // Read actual file content from storage; only reference it once the read succeeded
        const storageScope = node.project_id ?? node.entity_id ?? workspace;
        const content = await storage.read(workspace, storageScope, node.id);
        contentFiles.set(contentPath, content);
        exportNode.content_file = contentPath;

        // Handle preview SVG if available
        if (node.preview_svg) {
          const previewPath = `content/${node.type}s/${node.id}.svg`;
          exportNode.preview_file = previewPath;
          contentFiles.set(previewPath, Buffer.from(node.preview_svg, 'utf-8'));
        }
      } catch (error) {
        // If file cannot be read, skip it but keep the node metadata
        console.warn(`Failed to read content for node ${node.id}:`, error);
      }
    }

    nodes.push(exportNode);
  }

  return { nodes, contentFiles };
};

const exportDocuments = async (
  db: DatabaseAdapter,
  workspace: string,
  projectIds?: string[]
): Promise<ExportDocumentData> => {
  const nodes = await db.project.contentNodes.listAllContentNodes(workspace);
  const includedNodes = projectIds?.length
    ? nodes.filter(node => node.project_id != null && projectIds.includes(node.project_id))
    : nodes;
  const metadata = [] as ExportDocumentData['metadata'];
  const revisions = [] as ExportDocumentData['revisions'];
  for (const node of includedNodes.filter(item => item.type === 'markdown')) {
    const state = await db.document.getDocumentMetadata(workspace, node.id);
    if (state)
      metadata.push({
        node_id: node.id,
        document_type_id: state.document_type_id,
        values: state.values,
        generated_metadata: state.generated_metadata,
        links: (await db.document.listDocumentLinks(workspace, node.id)).map(link => ({
          field_id: link.field_id,
          target_type: link.target_type,
          target_id: link.target_id,
          position: link.position
        }))
      });
    for (const revision of await db.project.markdownRevisions.listMarkdownRevisions(
      workspace,
      node.id
    )) {
      revisions.push({
        id: revision.id,
        node_id: revision.node_id,
        revision_number: revision.revision_number,
        title: revision.title,
        body: revision.body,
        created_at: revision.created_at.toISOString(),
        created_by: revision.created_by,
        restored_from_revision_id: revision.restored_from_revision_id,
        document_type_id: revision.document_type_id,
        metadata: revision.metadata
      });
    }
  }
  const workflowConfigs = (
    await db.governanceCaseConfig.listCaseConfigForKind(workspace, DOCUMENT_STATUS_CASE_KIND)
  ).flatMap(row =>
    row.case_subkinds[0]
      ? [
          {
            case_kind: row.case_kind,
            case_subkind: row.case_subkinds[0],
            name: row.name,
            description: row.description,
            enabled: row.enabled,
            config: parseGovernanceWorkflowConfig(row.config, row.enabled)
          }
        ]
      : []
  );
  return {
    types: (await db.document.listDocumentTypes(workspace, true)).map(type => ({
      ...type,
      created_at: type.created_at.toISOString(),
      updated_at: type.updated_at.toISOString()
    })),
    templates: (await db.document.listDocumentTemplates(workspace, undefined, true))
      .filter(
        template =>
          !projectIds?.length ||
          template.project_id == null ||
          projectIds.includes(template.project_id)
      )
      .map(template => ({
        ...template,
        created_at: template.created_at.toISOString(),
        updated_at: template.updated_at.toISOString()
      })),
    metadata,
    revisions,
    workflow_configs: workflowConfigs
  };
};

export const calculateChecksum = (content: string): string => {
  return createHash('sha256').update(content).digest('hex');
};
