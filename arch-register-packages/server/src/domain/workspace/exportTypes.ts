// Export/Import type definitions for workspace data

import type {
  DocumentAiAction,
  DocumentField,
  DocumentGeneratedMetadata,
  DocumentMetadata
} from '@arch-register/api-types/documentContract';
import type { GovernanceWorkflowConfig } from '@arch-register/api-types/governanceCaseConfigSchemas';
import type { WorkspaceCapabilityBindings } from '@arch-register/api-types/workspaceCapabilityContract';
import type { EntityDrawerConfiguration } from '@arch-register/api-types/entityDrawerConfiguration';
import type {
  EntityTemplate,
  SchemaField,
  SchemaGroup,
  SharedFieldGroupLink
} from '@arch-register/api-types/schemaContract';
import type {
  DashboardSidebarConfig,
  DashboardWidget
} from '@arch-register/api-types/dashboardContract';
import type { EntityLink } from '@arch-register/api-types/entityContract';
import type {
  RelationField,
  RelationSchemaGroup
} from '@arch-register/api-types/relationSchemaContract';

export type ExportDataType =
  | 'config'
  | 'schemas'
  | 'relation_schemas'
  | 'entities'
  | 'relations'
  | 'projects'
  | 'content_nodes'
  | 'documents'
  | 'applications';

export type ExportManifest = {
  version: string;
  format: 'zip-multi-file';
  exported_at: string;
  exported_by: string;
  source_workspace: {
    id: string;
    name: string;
    url_slug: string;
  };
  export_options: ExportDataType[];
  files: {
    config?: string;
    schemas?: string;
    relation_schemas?: string;
    entities?: string;
    relations?: string;
    projects?: string;
    content_nodes?: string;
    documents?: string;
    applications?: string;
    content_directory?: string;
  };
  statistics: {
    entity_count: number;
    project_count: number;
    schema_count: number;
    relation_schema_count?: number;
    relation_count?: number;
    content_node_count: number;
    total_content_size_bytes: number;
    document_type_count?: number;
    document_template_count?: number;
    document_revision_count?: number;
    application_count?: number;
  };
  checksums: Record<string, string>;
  export_diagnostics?: ExportDiagnostic[];
};

export type ExportConfig = {
  lifecycle_states: Array<{
    id: string;
    label: string;
    color: string;
    sort_order: number;
  }>;
  teams: Array<{
    id: string;
    name: string;
    sort_order: number;
    color: string | null;
    description: string;
  }>;
  roles: Array<{
    id: string;
    name: string;
    description: string;
    tone: string;
    capabilities: string[];
  }>;
  project_entity_types?: Array<{
    id: string;
    label: string;
    sort_order: number;
  }>;
  capability_configurations?: Array<{
    id: string;
    type: string;
    bindings: WorkspaceCapabilityBindings;
  }>;
  entity_drawer_configuration?: EntityDrawerConfiguration;
};

export type ExportSchema = {
  id: string;
  name: string;
  category?: string | null;
  fields: SchemaField[];
  groups?: SchemaGroup[];
  shared_field_group_links?: SharedFieldGroupLink[];
  shared_field_groups?: ExportSharedFieldGroup[];
  templates?: EntityTemplate[];
  color: string | null;
  icon: string | null;
  default_owner: string | null;
  key_prefix: string | null;
  entity_approval_policy?: 'required' | 'disabled';
  deprecation_policy?: 'required' | 'disabled';
  governance_configs?: ExportGovernanceConfig[];
};

/**
 * A workflow configuration attached to a schema or relation schema. A workflow shared by several
 * schemas is written once per schema, each listing the other (source) schema ids in `shared_with`
 * so import can recreate a single workflow with the whole scope.
 */
export type ExportGovernanceConfig = {
  case_kind: string;
  name: string;
  description?: string | null;
  enabled: boolean;
  config: GovernanceWorkflowConfig;
  shared_with?: string[];
};

export type ExportRelationSchema = {
  id: string;
  name: string;
  category?: string | null;
  description: string;
  in_schema_ids: string[] | 'any';
  out_schema_ids: string[] | 'any';
  in_label?: string | null;
  out_label?: string | null;
  fields: RelationField[];
  groups?: RelationSchemaGroup[];
  shared_field_group_links?: SharedFieldGroupLink[];
  shared_field_groups?: ExportSharedFieldGroup[];
  color: string | null;
  icon: string | null;
  relation_approval_policy?: 'required' | 'disabled';
  governance_configs?: ExportGovernanceConfig[];
  unique_endpoint_pair?: boolean;
  version?: number;
};

export type ExportSharedFieldGroup = {
  id: string;
  name: string;
  description: string | null;
  fields: SchemaField[];
  sort_order: number;
};

export type ExportEntity = {
  id: string;
  public_id: string | null;
  schema_id: string;
  name: string;
  slug: string;
  namespace: string;
  description: string;
  owner: string | null;
  lifecycle: string | null;
  target_lifecycle: string | null;
  target_lifecycle_date: string | null;
  tags: string[];
  links: EntityLink[];
  data: Record<string, unknown>;
  project_id: string | null;
  grants?: Array<{
    id: string;
    principal_type: 'user' | 'team';
    principal_id: string;
    role: string;
    applies_to: 'self' | 'subtree';
  }>;
};

export type ExportRelation = {
  id: string;
  schema_id: string;
  in_entity_id: string;
  out_entity_id: string;
  data: Record<string, unknown>;
  version: number;
  approval_policy_override: 'required' | 'disabled' | null;
  created_at: string;
  updated_at: string;
};

export type ExportProject = {
  id: string;
  name: string;
  description: string;
  owner: string | null;
  // 'pinned' and 'archived' are legacy values, only read from older archives
  status: 'draft' | 'active' | 'complete' | 'cancelled' | 'pinned' | 'archived';
  pinned?: boolean;
  start_date?: string | null;
  target_date?: string | null;
  color: string | null;
};

export type ExportContentNode = {
  id: string;
  project_id: string | null;
  entity_id: string | null;
  parent_id: string | null;
  path: string;
  name: string;
  type: 'diagram' | 'folder' | 'markdown' | 'file';
  size_bytes: number;
  is_template: boolean;
  is_workspace_template: boolean;
  is_folder_default?: boolean;
  content_file?: string;
  preview_file?: string;
};

export type ExportDocumentData = {
  types: Array<{
    id: string;
    workspace: string;
    name: string;
    description: string;
    fields: DocumentField[];
    aiActions?: DocumentAiAction[];
    color: string | null;
    icon: string | null;
    archived: boolean;
    created_at: string;
    updated_at: string;
  }>;
  templates: Array<{
    id: string;
    workspace: string;
    project_id: string | null;
    name: string;
    body: string;
    document_type_id: string | null;
    metadata_defaults: DocumentMetadata;
    archived: boolean;
    created_at: string;
    updated_at: string;
  }>;
  metadata: Array<{
    node_id: string;
    document_type_id: string | null;
    values: DocumentMetadata;
    generated_metadata?: DocumentGeneratedMetadata;
    links: Array<{
      field_id: string;
      target_type: 'entity' | 'document';
      target_id: string;
      position: number;
    }>;
  }>;
  revisions: Array<{
    id: string;
    node_id: string;
    revision_number: number;
    title: string | null;
    body: string;
    created_at: string;
    created_by: string | null;
    restored_from_revision_id: string | null;
    document_type_id: string | null;
    metadata: DocumentMetadata;
  }>;
  workflow_configs?: Array<{
    case_kind: string;
    case_subkind: string;
    name: string;
    description?: string | null;
    enabled: boolean;
    config: GovernanceWorkflowConfig;
  }>;
};

export type ExportDashboard = {
  id: string;
  name: string;
  /** Absent in archives written before dashboard keys existed. */
  key?: string;
  description: string;
  icon: string | null;
  rail_label: string | null;
  app_key: string | null;
  widgets: DashboardWidget[];
  sidebar: DashboardSidebarConfig | null;
};

/** `id` equals `key`: applications are matched across workspaces by key. */
export type ExportApplication = {
  id: string;
  key: string;
  name: string;
  description: string;
  accent_color: string | null;
  /** Dashboards in application order. */
  dashboards: ExportDashboard[];
  /** User ids are not portable, so only the mode and teams are exported. */
  access_policy: { mode: 'all_members' | 'selected'; team_ids: string[] } | null;
};

export type ExportApplicationData = {
  /** Applications in display order. */
  applications: ExportApplication[];
  /** Workspace home dashboards (not bound to an application), in display order. */
  home_dashboards: ExportDashboard[];
};

export type ExportOptions = {
  include: ExportDataType[];
  entity_filters?: {
    schema_ids?: string[];
    owner_ids?: string[];
    lifecycle_ids?: string[];
    include_subtrees?: boolean;
  };
  project_ids?: string[];
  include_grants?: boolean;
  include_content?: boolean;
};

export type ExportDiagnostic = {
  code: 'missing_reference' | 'filtered_reference' | 'filtered_field' | 'unsupported_data';
  item_type?: ExportDataType;
  item_id?: string;
  message: string;
};

export type ImportConflict = {
  type: ExportDataType;
  item_id: string;
  item_name: string;
  conflict_reason:
    | 'duplicate_name'
    | 'duplicate_slug'
    | 'duplicate_identity'
    | 'missing_dependency'
    | 'schema_mismatch';
  existing_item?: Record<string, unknown>;
  import_item: Record<string, unknown>;
  suggested_resolution: 'skip' | 'merge' | 'overwrite' | 'rename';
};

export type ImportDiagnostic = {
  code:
    | 'invalid_archive'
    | 'invalid_manifest'
    | 'checksum_mismatch'
    | 'duplicate_import_item'
    | 'missing_reference'
    | 'filtered_field'
    | 'missing_content_file'
    | 'unresolved_conflict';
  item_type?: ExportDataType;
  item_id?: string;
  message: string;
};

export type ImportFailureReport = {
  stage: 'validation' | 'planning' | 'storage' | 'persistence';
  message: string;
  affected_items: string[];
  compensation: 'not_required' | 'completed' | 'failed';
  recovery: 'reupload_archive';
};

export type ImportParseResult = {
  valid: boolean;
  version: string;
  source_workspace: {
    id: string;
    name: string;
    url_slug: string;
  };
  available_data_types: ExportDataType[];
  summary: {
    config?: {
      lifecycle_states: number;
      teams: number;
      roles: number;
      capability_configurations?: number;
      entity_drawer_profiles?: number;
    };
    schemas?: {
      count: number;
      conflicts: number;
    };
    relation_schemas?: {
      count: number;
      conflicts: number;
    };
    entities?: {
      count: number;
      conflicts: number;
    };
    relations?: {
      count: number;
      conflicts: number;
    };
    projects?: {
      count: number;
      conflicts: number;
    };
    content_nodes?: {
      count: number;
      conflicts: number;
    };
    documents?: {
      count: number;
      templates: number;
      revisions: number;
      conflicts: number;
    };
    applications?: {
      count: number;
      dashboards: number;
      conflicts: number;
    };
  };
  conflicts: ImportConflict[];
  errors: string[];
  warnings: string[];
  diagnostics?: ImportDiagnostic[];
};

export type ConflictResolution = {
  action: 'skip' | 'merge' | 'overwrite' | 'rename';
  new_name?: string;
};

export type ImportExecuteOptions = {
  import_id: string;
  include: ExportDataType[];
  conflict_resolutions: Record<string, ConflictResolution>;
  preserve_ids?: boolean;
  update_references?: boolean;
};

export type ImportExecuteResult = {
  success: boolean;
  imported: {
    config?: {
      lifecycle_states: number;
      teams: number;
      roles: number;
      capability_configurations?: number;
      entity_drawer_profiles?: number;
    };
    schemas?: {
      created: number;
      updated: number;
    };
    relation_schemas?: {
      created: number;
      updated: number;
    };
    entities?: {
      created: number;
      updated: number;
      skipped: number;
    };
    relations?: {
      created: number;
      updated: number;
      skipped: number;
    };
    projects?: {
      created: number;
      updated: number;
    };
    content_nodes?: {
      created: number;
      updated: number;
    };
    documents?: {
      created: number;
      templates: number;
      metadata: number;
      revisions: number;
    };
    applications?: {
      created: number;
      updated: number;
      dashboards: number;
    };
  };
  errors: string[];
  warnings: string[];
  failure?: ImportFailureReport;
};

export type IdMapping = {
  schemas: Map<string, string>;
  shared_field_groups: Map<string, string>;
  relation_schemas: Map<string, string>;
  entities: Map<string, string>;
  relations: Map<string, string>;
  teams: Map<string, string>;
  lifecycle_states: Map<string, string>;
  projects: Map<string, string>;
  content_nodes: Map<string, string>;
  document_types?: Map<string, string>;
};

export type WorkspaceImportPlan = {
  include: ExportDataType[];
  id_mapping: Omit<Record<keyof IdMapping, Record<string, string>>, 'document_types'> & {
    document_types?: Record<string, string>;
  };
  storage_writes: Array<{
    workspace: string;
    storage_id: string;
    node_id: string;
    source_path: string;
  }>;
  conflicts: ImportConflict[];
  diagnostics: ImportDiagnostic[];
};
