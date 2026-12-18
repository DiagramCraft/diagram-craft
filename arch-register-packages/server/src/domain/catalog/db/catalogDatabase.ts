import {
  BrowserView,
  FilterCondition,
  SavedViewConfig
} from '@arch-register/api-types/viewContract';
import type { EntityQuery } from '@arch-register/api-types/entityQueryIR';
import {
  DetailLayoutConfig,
  EntityTemplate,
  SchemaField,
  SchemaGroup,
  SharedFieldGroupLink,
  ValidationRule
} from '@arch-register/api-types/schemaContract';
import { EntityLink } from '@arch-register/api-types/entityContract';
import type { EntityRole } from '@arch-register/permissions';
import type { ExternalMetadata } from '@arch-register/api-types/common';
import type { EntityConformanceStatus } from '@arch-register/api-types/conformanceContract';
import {
  databaseDate,
  databaseDateOnly,
  parseDatabaseJson,
  type DatabaseRow
} from '../../../db/rowMappers';
import { ENTITY_DEFAULTS } from '../../../constants';
import type { EntityViewPermissionScope } from './entityPermissionScope';
import { normalizeWorkspaceEnumOptions } from '../enumOptions';

export const ENTITY_SELECT_SQL = `
  SELECT e.*,
    wo.name   AS owner_name,
    ls.label  AS lifecycle_label,
    tls.label AS target_lifecycle_label,
    es.name   AS schema_name
  FROM catalog_record e
  LEFT JOIN workspace_owner wo            ON wo.id  = e.owner
  LEFT JOIN workspace_lifecycle_state ls  ON ls.id  = e.lifecycle
  LEFT JOIN workspace_lifecycle_state tls ON tls.id = e.target_lifecycle
  JOIN entity_schema es ON es.id = e.schema_id AND e.kind = 'entity'
`;

export type EntityListDbFilters = {
  schemaId?: string | null;
  owner?: string | null;
  lifecycle?: string | null;
  q?: string | null;
  conditions?: FilterCondition[];
  /** Schema-aware custom scalar field shapes used by SQL filtering and free-text search. */
  customFieldKinds?: ReadonlyMap<
    string,
    'scalar' | 'currency' | 'duration' | 'array' | 'currency-array' | 'duration-array'
  >;
  // With a projectId, 'project' returns project-owned or project_entity-linked entities, while
  // 'all' returns global entities plus entities owned by the selected project. Without a projectId,
  // both modes retain global-listing semantics and return only project_id IS NULL rows.
  projectId?: string | null;
  projectScope?: 'project' | 'all';
  /** SQL-backed entity visibility scope for bulk reads. */
  permissionScope?: EntityViewPermissionScope | null;
};

export type EntityListDbPagination = {
  limit?: number | null;
  offset?: number | null;
};

export const resolveEntityListPagination = (pagination?: EntityListDbPagination) => {
  const limit = pagination?.limit ?? ENTITY_DEFAULTS.PAGE_SIZE;
  const offset = pagination?.offset ?? 0;
  if (!Number.isInteger(limit) || limit <= 0) {
    throw new Error(`Invalid pagination limit: ${limit}`);
  }
  if (!Number.isInteger(offset) || offset < 0) {
    throw new Error(`Invalid pagination offset: ${offset}`);
  }
  return { limit, offset };
};

// -- Entity Schema

export type SchemaDbResult = {
  id: string;
  workspace: string;
  name: string;
  category_id?: string | null;
  description: string;
  fields: SchemaField[];
  templates?: EntityTemplate[];
  groups?: SchemaGroup[];
  shared_field_group_links?: SharedFieldGroupLink[];
  validation_rules?: ValidationRule[];
  detail_layout?: DetailLayoutConfig;
  color: string | null;
  icon: string | null;
  default_owner: string | null;
  key_prefix: string;
  /** Defaults to 1 on create; omit on update to leave the current version unchanged. */
  version?: number;
  /** @deprecated Compatibility-only API shape; policy is stored in governanceCaseConfig. */
  entity_approval_policy?: 'required' | 'disabled';
  /** @deprecated Compatibility-only API shape; policy is stored in governanceCaseConfig. */
  deprecation_policy?: 'required' | 'disabled';
  created_at: Date;
  updated_at: Date;
};

export type SchemaDbCreate = SchemaDbResult;

export type SchemaDbUpdate = Omit<SchemaDbResult, 'id' | 'workspace' | 'created_at'>;

// -- Entity Schema Version

export type SchemaVersionDbResult = {
  id: string;
  workspace: string;
  schema_id: string;
  version: number;
  name: string;
  category?: string | null;
  description: string;
  fields: SchemaField[];
  templates: EntityTemplate[];
  groups: SchemaGroup[];
  shared_field_group_links: SharedFieldGroupLink[];
  validation_rules?: ValidationRule[];
  color: string | null;
  icon: string | null;
  change_summary: Record<string, unknown>;
  publication_id?: string | null;
  created_by: string | null;
  created_at: Date;
};

export type SchemaVersionDbCreate = Omit<SchemaVersionDbResult, 'shared_field_group_links'> & {
  shared_field_group_links?: SharedFieldGroupLink[];
};

// -- Workspace Enum

export type WorkspaceEnumDbResult = {
  id: string;
  workspace: string;
  name: string;
  category_id?: string | null;
  options: Array<{
    value: string;
    label: string;
    description?: string | null;
    retired?: boolean;
    restricted?: boolean;
  }>;
  sort_order: number;
  created_at: Date;
  updated_at: Date;
};

export type WorkspaceEnumDbCreate = WorkspaceEnumDbResult;

export type WorkspaceEnumDbUpdate = Omit<WorkspaceEnumDbResult, 'id' | 'workspace' | 'created_at'>;

export type SharedFieldGroupDbResult = {
  id: string;
  workspace: string;
  name: string;
  category_id?: string | null;
  description: string | null;
  fields: SchemaField[];
  sort_order: number;
  created_at: Date;
  updated_at: Date;
};

export type SharedFieldGroupDbCreate = SharedFieldGroupDbResult;
export type SharedFieldGroupDbUpdate = Omit<
  SharedFieldGroupDbResult,
  'id' | 'workspace' | 'created_at'
>;

// -- Workspace Category

export type CategoryDbResult = {
  id: string;
  workspace: string;
  name: string;
  created_at: Date;
  updated_at: Date;
};

export type CategoryDbCreate = CategoryDbResult;
export type CategoryDbUpdate = { name: string; updated_at: Date };

// -- Entity Grant

export type EntityGrantDbResult = {
  id: string;
  workspace: string;
  entity_id: string;
  principal_type: 'user' | 'team';
  principal_id: string;
  role: EntityRole;
  applies_to: EntityGrantScope;
  created_at: Date;
};

type EntityGrantScope = 'self' | 'subtree';

export type EntityGrantDbCretae = EntityGrantDbResult;

// -- User Pinned Entity

export type PinnedEntityDbResult = {
  user_id: string;
  workspace: string;
  entity_id: string;
  created_at: Date;
};

export type PinnedEntityDbCreate = PinnedEntityDbResult;

// -- Entity

export type Entity = {
  id: string;
  workspace: string;
  public_id: string;
  slug: string;
  namespace: string;
  name: string;
  description: string;
  owner: string | null;
  lifecycle: string | null;
  target_lifecycle: string | null;
  target_lifecycle_date: string | null;
  tags: string[];
  links: EntityLink[];
  schema_id: string;
  data: Record<string, unknown>;
  // Latest external-update result per field id, for fields whose schema definition carries
  // `external_kind`. Keyed by field id; latest result only, no history. Always populated (as
  // `{}` if empty) when read from the database; optional here mainly so existing in-memory
  // fixtures/constructors that predate this field don't all need updating.
  generated_metadata?: ExternalMetadata;
  // Set only when this entity was created solely for one project — it should not appear outside
  // that project's context. Distinct from project_entity, which associates an existing,
  // otherwise-normal entity with a project without restricting its general visibility.
  project_id: string | null;
  created_at: Date;
  updated_at: Date;
  version?: number;
  approval_policy_override?: 'required' | 'disabled' | null;
  // System-maintained score (0-100) derived from computeEntityCompleteness(entity, schema),
  // recomputed at write time and kept alongside the entity so it's queryable in SQL without a
  // per-row schema lookup (see #2346).
  completeness: number;
  // Timestamp of the most recent confirm-mode assessment response ("confirmed accurate")
  // recorded against this entity, stamped by touchEntityAttestation. Independent of updated_at
  // so it can clear stale-entity status without implying the entity's own fields changed
  // (see #2410). Optional/system-maintained like `version`/`approval_policy_override` — absent
  // on freshly constructed entities, always populated (possibly null) when read from the DB.
  last_attested_at?: Date | null;
};

export type EntityRedirect = {
  from: string;
  to: string;
};

export type CatalogRecordMergeIdentifier =
  | { kind: 'id'; value: string }
  | { kind: 'public_id'; value: string };

export type CatalogRecordMergeDbResult = {
  merged_record_id: string;
  workspace: string;
  canonical_record_id: string;
  merged_public_id: string | null;
  merged_slug: string;
  merged_namespace: string;
  merged_schema_id: string;
  merged_at: Date;
  merged_by: string | null;
  merge_id: string;
};

export type CatalogRecordMergeDbCreate = CatalogRecordMergeDbResult;

// Entity enriched with resolved names from joined tables (owner, lifecycle, schema).
// Returned by listEntities / getEntity; used by helpers that build API responses.
export type EntityDbResult = Entity & {
  owner_name: string | null;
  lifecycle_label: string | null;
  target_lifecycle_label: string | null;
  schema_name: string;
  redirect?: EntityRedirect;
};

export type EntityQueryDbResult = EntityDbResult & {
  projections: Record<string, unknown>;
  conformance_status?: EntityConformanceStatus;
  conformance_evaluated_at?: Date | null;
  conformance_stale?: boolean;
};

export type EntityDbCreate = Omit<
  Entity,
  'version' | 'approval_policy_override' | 'last_attested_at'
> & {
  version?: number;
  approval_policy_override?: 'required' | 'disabled' | null;
  // Defaults to {} (a newly created entity starts with no external metadata).
  generated_metadata?: ExternalMetadata;
};

export type EntityDbUpdate = Omit<
  Entity,
  'id' | 'workspace' | 'public_id' | 'created_at' | 'version' | 'last_attested_at'
> & {
  version?: number;
  // Omit to leave the stored value untouched (the common case for a plain field update);
  // pass explicitly to write a new value (e.g. when outdating or applying an external update).
  generated_metadata?: ExternalMetadata;
};

// -- Entity versions and compatibility projections

export type EntityVersionKind =
  | 'autosave'
  | 'saved_version'
  | 'deleted'
  | 'restored'
  | 'direct_edit'
  | 'case_applied'
  | 'bypass';

export type EntityVersionDbResult = {
  id: string;
  workspace: string;
  record_id: string;
  schema_version_id: string | null;
  version_number: number;
  kind: EntityVersionKind;
  commit_message: string | null;
  created_at: Date;
  created_by: string | null;
  created_by_name: string | null;
  state: Record<string, unknown>;
  applied_case_revision_id: string | null;
};

export type EntityVersionDbCreate = Omit<
  EntityVersionDbResult,
  'created_by_name' | 'schema_version_id'
> & {
  schema_version_id?: string | null;
};

export type EntityVersionSummaryDbResult = Omit<EntityVersionDbResult, 'state'>;

// A single member of an active (not yet applied) change-case revision, as of a point in time.
// Represents a planned future edit to one entity, coordinated with other entities under the same
// `case_revision_id`.
export type PlannedEntityChangeDbResult = {
  id: string;
  workspace: string;
  entity_id: string;
  case_id: string;
  case_revision_id: string;
  revision_number: number;
  project_id: string | null;
  target_date: string | null;
  milestone_id: string | null;
  commit_message: string | null;
  created_at: Date;
  created_by: string;
  created_by_name: string | null;
  proposed_state: Record<string, unknown>;
};

export type TimelineMarkerDbResult = {
  date: string;
  type: 'future_update' | 'saved_version' | 'applied';
  count: number;
};

export type TimelineMarkerScope = {
  entityIds: string[];
  relationIds: string[];
  projectIds: string[];
};

export const catalogMappers = {
  enrichedEntity: (row: DatabaseRow): EntityDbResult => ({
    id: String(row['id']),
    workspace: String(row['workspace']),
    public_id: String(row['public_id']),
    slug: String(row['slug']),
    namespace: String(row['namespace']),
    name: String(row['name']),
    description: String(row['description']),
    owner: row['owner'] == null ? null : String(row['owner']),
    lifecycle: row['lifecycle'] == null ? null : String(row['lifecycle']),
    target_lifecycle: row['target_lifecycle'] == null ? null : String(row['target_lifecycle']),
    target_lifecycle_date:
      row['target_lifecycle_date'] == null ? null : String(row['target_lifecycle_date']),
    tags: parseDatabaseJson<string[]>(row['tags'], [], 'entity.tags'),
    links: parseDatabaseJson<EntityLink[]>(row['links'], [], 'entity.links'),
    schema_id: String(row['schema_id']),
    data: parseDatabaseJson<Record<string, unknown>>(row['data'], {}, 'entity.data'),
    generated_metadata: parseDatabaseJson<ExternalMetadata>(
      row['generated_metadata'],
      {},
      'entity.generated_metadata'
    ),
    project_id: row['project_id'] == null ? null : String(row['project_id']),
    created_at: databaseDate(row['created_at']),
    updated_at: databaseDate(row['updated_at']),
    owner_name: row['owner_name'] == null ? null : String(row['owner_name']),
    lifecycle_label: row['lifecycle_label'] == null ? null : String(row['lifecycle_label']),
    target_lifecycle_label:
      row['target_lifecycle_label'] == null ? null : String(row['target_lifecycle_label']),
    schema_name: String(row['schema_name']),
    version: Number(row['version'] ?? 1),
    approval_policy_override:
      row['approval_policy_override'] == null
        ? null
        : (String(row['approval_policy_override']) as Entity['approval_policy_override']),
    completeness: Number(row['completeness'] ?? 0),
    last_attested_at: row['last_attested_at'] == null ? null : databaseDate(row['last_attested_at'])
  }),
  entityQuery: (row: DatabaseRow): EntityQueryDbResult => ({
    ...catalogMappers.enrichedEntity(row),
    ...(row['conformance_status'] == null
      ? {}
      : {
          conformance_status: String(row['conformance_status']) as EntityConformanceStatus,
          conformance_evaluated_at:
            row['conformance_evaluated_at'] == null
              ? null
              : databaseDate(row['conformance_evaluated_at']),
          conformance_stale: Boolean(Number(row['conformance_stale'] ?? 0))
        }),
    projections: parseDatabaseJson<Record<string, unknown>>(
      row['projections'],
      {},
      'entity_query.projections'
    )
  }),
  catalogRecordMerge: (row: DatabaseRow): CatalogRecordMergeDbResult => ({
    merged_record_id: String(row['merged_record_id']),
    workspace: String(row['workspace']),
    canonical_record_id: String(row['canonical_record_id']),
    merged_public_id: row['merged_public_id'] == null ? null : String(row['merged_public_id']),
    merged_slug: String(row['merged_slug']),
    merged_namespace: String(row['merged_namespace']),
    merged_schema_id: String(row['merged_schema_id']),
    merged_at: databaseDate(row['merged_at']),
    merged_by: row['merged_by'] == null ? null : String(row['merged_by']),
    merge_id: String(row['merge_id'])
  }),
  plannedEntityChange: (row: DatabaseRow): PlannedEntityChangeDbResult => ({
    id: String(row['id']),
    workspace: String(row['workspace']),
    entity_id: String(row['entity_id']),
    case_id: String(row['case_id']),
    case_revision_id: String(row['case_revision_id']),
    revision_number: Number(row['revision_number']),
    project_id: row['project_id'] == null ? null : String(row['project_id']),
    target_date: row['target_date'] == null ? null : databaseDateOnly(row['target_date']),
    milestone_id: row['milestone_id'] == null ? null : String(row['milestone_id']),
    commit_message: row['commit_message'] == null ? null : String(row['commit_message']),
    created_at: databaseDate(row['created_at']),
    created_by: String(row['created_by']),
    created_by_name: row['created_by_name'] == null ? null : String(row['created_by_name']),
    proposed_state: parseDatabaseJson<Record<string, unknown>>(
      row['proposed_state'],
      {},
      'entity_change_case_entity_version.proposed_state'
    )
  }),
  entityVersion: (row: DatabaseRow): EntityVersionDbResult => ({
    id: String(row['id']),
    workspace: String(row['workspace']),
    record_id: String(row['record_id']),
    schema_version_id: row['schema_version_id'] == null ? null : String(row['schema_version_id']),
    version_number: Number(row['version_number']),
    kind: row['kind'] as EntityVersionKind,
    commit_message: row['commit_message'] == null ? null : String(row['commit_message']),
    created_at: databaseDate(row['created_at']),
    created_by: row['created_by'] == null ? null : String(row['created_by']),
    created_by_name: row['created_by_name'] == null ? null : String(row['created_by_name']),
    state: parseDatabaseJson<Record<string, unknown>>(row['state'], {}, 'entity_version.state'),
    applied_case_revision_id:
      row['applied_case_revision_id'] == null ? null : String(row['applied_case_revision_id'])
  }),
  entityVersionSummary: (row: DatabaseRow): EntityVersionSummaryDbResult => ({
    id: String(row['id']),
    workspace: String(row['workspace']),
    record_id: String(row['record_id']),
    schema_version_id: row['schema_version_id'] == null ? null : String(row['schema_version_id']),
    version_number: Number(row['version_number']),
    kind: row['kind'] as EntityVersionKind,
    commit_message: row['commit_message'] == null ? null : String(row['commit_message']),
    created_at: databaseDate(row['created_at']),
    created_by: row['created_by'] == null ? null : String(row['created_by']),
    created_by_name: row['created_by_name'] == null ? null : String(row['created_by_name']),
    applied_case_revision_id:
      row['applied_case_revision_id'] == null ? null : String(row['applied_case_revision_id'])
  }),
  pinnedEntity: (row: DatabaseRow): PinnedEntityDbResult => ({
    user_id: String(row['user_id']),
    workspace: String(row['workspace']),
    entity_id: String(row['entity_id']),
    created_at: databaseDate(row['created_at'])
  }),
  schema: (row: DatabaseRow): SchemaDbResult => ({
    id: String(row['id']),
    workspace: String(row['workspace']),
    name: String(row['name']),
    category_id: row['category_id'] == null ? null : String(row['category_id']),
    description: String(row['description'] ?? ''),
    fields: parseDatabaseJson(row['fields'], [], 'entity_schema.fields'),
    templates: parseDatabaseJson(row['templates'], [], 'entity_schema.templates'),
    groups: parseDatabaseJson(row['groups'], [], 'entity_schema.groups'),
    shared_field_group_links: parseDatabaseJson(
      row['shared_field_group_links'],
      [],
      'entity_schema.shared_field_group_links'
    ),
    validation_rules: parseDatabaseJson(
      row['validation_rules'],
      [],
      'entity_schema.validation_rules'
    ),
    detail_layout: parseDatabaseJson(
      row['detail_layout'],
      undefined,
      'entity_schema.detail_layout'
    ),
    color: row['color'] == null ? null : String(row['color']),
    icon: row['icon'] == null ? null : String(row['icon']),
    default_owner: row['default_owner'] == null ? null : String(row['default_owner']),
    key_prefix: String(row['key_prefix']),
    version: Number(row['version'] ?? 1),
    entity_approval_policy: 'disabled',
    deprecation_policy: 'disabled',
    created_at: databaseDate(row['created_at']),
    updated_at: databaseDate(row['updated_at'])
  }),
  schemaVersion: (row: DatabaseRow): SchemaVersionDbResult => ({
    id: String(row['id']),
    workspace: String(row['workspace']),
    schema_id: String(row['schema_id']),
    version: Number(row['version']),
    name: String(row['name']),
    category: row['category'] == null ? null : String(row['category']),
    description: String(row['description'] ?? ''),
    fields: parseDatabaseJson(row['fields'], [], 'entity_schema_version.fields'),
    templates: parseDatabaseJson(row['templates'], [], 'entity_schema_version.templates'),
    groups: parseDatabaseJson(row['groups'], [], 'entity_schema_version.groups'),
    shared_field_group_links: parseDatabaseJson(
      row['shared_field_group_links'],
      [],
      'entity_schema_version.shared_field_group_links'
    ),
    validation_rules: parseDatabaseJson(
      row['validation_rules'],
      [],
      'entity_schema_version.validation_rules'
    ),
    color: row['color'] == null ? null : String(row['color']),
    icon: row['icon'] == null ? null : String(row['icon']),
    change_summary: parseDatabaseJson(
      row['change_summary'],
      {},
      'entity_schema_version.change_summary'
    ),
    publication_id: row['publication_id'] == null ? null : String(row['publication_id']),
    created_by: row['created_by'] == null ? null : String(row['created_by']),
    created_at: databaseDate(row['created_at'])
  }),
  workspaceEnum: (row: DatabaseRow): WorkspaceEnumDbResult => ({
    id: String(row['id']),
    workspace: String(row['workspace']),
    name: String(row['name']),
    category_id: row['category_id'] == null ? null : String(row['category_id']),
    options: normalizeWorkspaceEnumOptions(
      parseDatabaseJson(row['options'], [], 'workspace_enum.options')
    ),
    sort_order: Number(row['sort_order'] ?? 0),
    created_at: databaseDate(row['created_at']),
    updated_at: databaseDate(row['updated_at'])
  }),
  sharedFieldGroup: (row: DatabaseRow): SharedFieldGroupDbResult => ({
    id: String(row['id']),
    workspace: String(row['workspace']),
    name: String(row['name']),
    category_id: row['category_id'] == null ? null : String(row['category_id']),
    description: row['description'] == null ? null : String(row['description']),
    fields: parseDatabaseJson(row['fields'], [], 'workspace_field_group.fields'),
    sort_order: Number(row['sort_order'] ?? 0),
    created_at: databaseDate(row['created_at']),
    updated_at: databaseDate(row['updated_at'])
  }),
  entityGrant: (row: DatabaseRow): EntityGrantDbResult => ({
    id: String(row['id']),
    workspace: String(row['workspace']),
    entity_id: String(row['entity_id']),
    principal_type: String(row['principal_type']) as EntityGrantDbResult['principal_type'],
    principal_id: String(row['principal_id']),
    role: String(row['role']) as EntityGrantDbResult['role'],
    applies_to: String(row['applies_to']) as EntityGrantDbResult['applies_to'],
    created_at: databaseDate(row['created_at'])
  }),
  category: (row: DatabaseRow): CategoryDbResult => ({
    id: String(row['id']),
    workspace: String(row['workspace']),
    name: String(row['name']),
    created_at: databaseDate(row['created_at']),
    updated_at: databaseDate(row['updated_at'])
  }),
  collection: (row: DatabaseRow): CollectionDbResult => ({
    id: String(row['id']),
    workspace: String(row['workspace']),
    user_id: String(row['user_id']),
    name: String(row['name']),
    entity_count: Number(row['entity_count'] ?? 0),
    is_member:
      row['is_member'] == null
        ? undefined
        : row['is_member'] === true || row['is_member'] === 1 || row['is_member'] === '1',
    created_at: databaseDate(row['created_at']),
    updated_at: databaseDate(row['updated_at'])
  }),
  collectionEntity: (row: DatabaseRow): CollectionEntityDbResult => ({
    collection_id: String(row['collection_id']),
    entity_id: String(row['entity_id']),
    created_at: databaseDate(row['created_at'])
  }),
  savedView: (row: DatabaseRow): SavedViewDbResult => ({
    id: String(row['id']),
    workspace: String(row['workspace']),
    project_id: row['project_id'] == null ? null : String(row['project_id']),
    project_scope:
      row['project_scope'] == null ? null : (String(row['project_scope']) as 'project' | 'all'),
    name: String(row['name']),
    description: row['description'] == null ? null : String(row['description']),
    is_admin_view:
      row['is_admin_view'] === true || row['is_admin_view'] === 1 || row['is_admin_view'] === '1',
    view_mode: String(row['view_mode']) as SavedViewDbResult['view_mode'],
    filters: parseDatabaseJson(
      row['filters'],
      { root: { kind: 'and', children: [] } },
      'saved_view.filters'
    ),
    config: parseDatabaseJson(row['config'], null, 'saved_view.config'),
    created_at: databaseDate(row['created_at']),
    updated_at: databaseDate(row['updated_at'])
  })
};

export type DerivedFieldsWriteOptions = {
  /** Only these keys of `data` are persisted; every other stored key is left untouched. */
  derivedKeys?: string[];
  /** The write is skipped (returns false) unless the row is still at this version. */
  expectedVersion?: number;
};

export const pickDerivedKeys = (data: Record<string, unknown>, keys: string[]) =>
  Object.fromEntries(keys.filter(key => key in data).map(key => [key, data[key]]));

/** Replaces the derived keys of `stored` with those of `derived`, leaving all other keys intact. */
export const mergeDerivedKeys = (
  stored: Record<string, unknown>,
  derived: Record<string, unknown>,
  keys: string[]
) => {
  const next = { ...stored };
  for (const key of keys) delete next[key];
  return { ...next, ...pickDerivedKeys(derived, keys) };
};

export type CatalogDatabase = {
  resolveWorkspaceSlug(slug: string): Promise<string | null>;

  listSchemas(ws: string): Promise<SchemaDbResult[]>;
  getSchema(ws: string, id: string): Promise<SchemaDbResult | null>;
  getSchemaByKeyPrefix(prefix: string): Promise<SchemaDbResult | null>;
  createSchema(input: SchemaDbCreate): Promise<SchemaDbResult>;
  updateSchema(ws: string, id: string, input: SchemaDbUpdate): Promise<SchemaDbResult | null>;
  deleteSchema(ws: string, id: string): Promise<SchemaDbResult | null>;

  listSchemaVersions(ws: string, schemaId: string): Promise<SchemaVersionDbResult[]>;
  createSchemaVersion(input: SchemaVersionDbCreate): Promise<SchemaVersionDbResult>;

  renameEntityDataField(
    ws: string,
    schemaId: string,
    oldFieldId: string,
    newFieldId: string
  ): Promise<number>;
  removeEntityDataField(ws: string, schemaId: string, fieldId: string): Promise<number>;

  listEnums(ws: string): Promise<WorkspaceEnumDbResult[]>;
  getEnum(ws: string, id: string): Promise<WorkspaceEnumDbResult | null>;
  createEnum(input: WorkspaceEnumDbCreate): Promise<WorkspaceEnumDbResult>;
  updateEnum(
    ws: string,
    id: string,
    input: WorkspaceEnumDbUpdate
  ): Promise<WorkspaceEnumDbResult | null>;
  deleteEnum(ws: string, id: string): Promise<WorkspaceEnumDbResult | null>;

  listSharedFieldGroups(ws: string): Promise<SharedFieldGroupDbResult[]>;
  getSharedFieldGroup(ws: string, id: string): Promise<SharedFieldGroupDbResult | null>;
  createSharedFieldGroup(input: SharedFieldGroupDbCreate): Promise<SharedFieldGroupDbResult>;
  updateSharedFieldGroup(
    ws: string,
    id: string,
    input: SharedFieldGroupDbUpdate
  ): Promise<SharedFieldGroupDbResult | null>;
  deleteSharedFieldGroup(ws: string, id: string): Promise<SharedFieldGroupDbResult | null>;

  listCategories(ws: string): Promise<CategoryDbResult[]>;
  getCategory(ws: string, id: string): Promise<CategoryDbResult | null>;
  getCategoryByName(ws: string, name: string): Promise<CategoryDbResult | null>;
  createCategory(input: CategoryDbCreate): Promise<CategoryDbResult>;
  updateCategory(ws: string, id: string, input: CategoryDbUpdate): Promise<CategoryDbResult | null>;
  deleteCategory(ws: string, id: string): Promise<CategoryDbResult | null>;
  /** Count of entity_schema/relation_schema/workspace_enum/workspace_field_group rows referencing this category. */
  countCategoryUsage(ws: string, id: string): Promise<number>;

  listEntitiesPaginated(
    ws: string,
    filters?: EntityListDbFilters,
    pagination?: EntityListDbPagination
  ): Promise<EntityDbResult[]>;
  // Runs a pre-compiled structured EntityQuery (see entityQueryIRCompiler.ts), returning the
  // matched entity plus any requested projection values. The method is also the cross-driver
  // execution seam used by compiler contract tests before endpoint wiring lands.
  runCompiledEntityQuery(sql: string, params: unknown[]): Promise<EntityQueryDbResult[]>;
  // Runs a SELECT COUNT(*) compiled by entityQueryIRCompiler.ts for entity-query totals.
  runCompiledEntityCountQuery(sql: string, params: unknown[]): Promise<number>;
  listEntities(ws: string): Promise<EntityDbResult[]>;
  listEntitiesByIds(ws: string, ids: string[]): Promise<EntityDbResult[]>;
  // Includes soft-deleted records, which still occupy their slug.
  listEntitySlugs(ws: string, schemaId: string, namespace: string): Promise<string[]>;
  // Request a row lock only inside a mutation transaction. SQLite serializes writers already.
  getEntity(
    ws: string,
    identifier: string,
    options?: { forUpdate?: boolean }
  ): Promise<EntityDbResult | null>;
  getEntityById(ws: string, id: string): Promise<EntityDbResult | null>;
  listIncomingReferenceCandidates(
    ws: string,
    targetIdentifiers: string[]
  ): Promise<{ sourceId: string; fieldId: string }[]>;
  listRetiredEntityIdentifiers(ws: string, canonicalId: string): Promise<string[]>;
  createCatalogRecordMerge(input: CatalogRecordMergeDbCreate): Promise<CatalogRecordMergeDbResult>;
  resolveCatalogRecordMerge(
    ws: string,
    identifier: CatalogRecordMergeIdentifier
  ): Promise<CatalogRecordMergeDbResult | null>;
  repointCatalogRecordMerges(
    ws: string,
    fromCanonicalRecordId: string,
    toCanonicalRecordId: string
  ): Promise<number>;
  createEntity(input: EntityDbCreate): Promise<EntityDbResult>;
  updateEntity(ws: string, id: string, input: EntityDbUpdate): Promise<EntityDbResult | null>;
  updateEntityIfVersion(
    ws: string,
    id: string,
    input: EntityDbUpdate,
    expectedVersion: number
  ): Promise<EntityDbResult | null>;
  setEntityApprovalPolicyOverride(
    ws: string,
    id: string,
    override: 'required' | 'disabled' | null
  ): Promise<EntityDbResult | null>;
  updateEntityCompleteness(ws: string, id: string, completeness: number): Promise<void>;
  updateEntityDerivedFields(
    ws: string,
    id: string,
    data: Record<string, unknown>,
    options?: DerivedFieldsWriteOptions
  ): Promise<boolean>;
  touchEntityAttestation(ws: string, id: string, attestedAt: Date): Promise<void>;
  deleteEntity(ws: string, id: string): Promise<Entity | null>;

  createEntityVersion(input: EntityVersionDbCreate): Promise<EntityVersionDbResult>;
  getEntityVersionById(ws: string, id: string): Promise<EntityVersionDbResult | null>;
  listEntityVersions(ws: string, entityId: string): Promise<EntityVersionDbResult[]>;
  listEntityVersionsByVersionIds(
    ws: string,
    versionIds: string[]
  ): Promise<EntityVersionDbResult[]>;
  listEntityVersionsByIds(ws: string, entityIds: string[]): Promise<EntityVersionSummaryDbResult[]>;
  listEntityVersionsAsOf(
    ws: string,
    asOf: Date,
    entityIds?: string[]
  ): Promise<EntityVersionDbResult[]>;
  /**
   * Latest relation version per relation at or before `asOf`, for relation snapshot
   * reconstruction (relationSnapshotReconstruction.ts). Returns at most one row per relation,
   * ordered by record_id: the latest by created_at, ties broken by version_number then id.
   * Deletion markers are returned like any other version. Shares the `record_version` table and
   * `EntityVersionDbResult` shape with entities but must independently filter to
   * `catalog_record.kind = 'relation'`.
   */
  listLatestRelationVersionsAsOf(
    ws: string,
    asOf: Date,
    relationIds?: string[]
  ): Promise<EntityVersionDbResult[]>;
  updateEntityVersionKind(
    ws: string,
    versionId: string,
    kind: EntityVersionKind,
    commitMessage: string | null
  ): Promise<EntityVersionDbResult | null>;

  listEntityGrants(ws: string): Promise<EntityGrantDbResult[]>;
  getEntityGrants(ws: string, entityId: string): Promise<EntityGrantDbResult[]>;
  replaceEntityGrants(
    ws: string,
    entityId: string,
    grants: EntityGrantDbCretae[]
  ): Promise<EntityGrantDbResult[]>;

  listPinnedEntities(userId: string, workspace: string): Promise<PinnedEntityDbResult[]>;
  getPinnedEntity(
    userId: string,
    workspace: string,
    entityId: string
  ): Promise<PinnedEntityDbResult | null>;
  createPinnedEntity(input: PinnedEntityDbCreate): Promise<PinnedEntityDbResult>;
  deletePinnedEntity(
    userId: string,
    workspace: string,
    entityId: string
  ): Promise<PinnedEntityDbResult | null>;

  listPlannedEntityChangesAsOf(
    ws: string,
    asOf: Date,
    entityIds?: string[],
    candidateRevisionId?: string
  ): Promise<PlannedEntityChangeDbResult[]>;
  /** Relation counterpart of listPlannedEntityChangesAsOf — see listLatestRelationVersionsAsOf. */
  listPlannedRelationChangesAsOf(
    ws: string,
    asOf: Date,
    relationIds?: string[],
    candidateRevisionId?: string
  ): Promise<PlannedEntityChangeDbResult[]>;
  listTimelineMarkers(ws: string, scope: TimelineMarkerScope): Promise<TimelineMarkerDbResult[]>;
  listEntityIdsWithVersionHistory(ws: string, entityIds?: string[]): Promise<string[]>;
  pruneAutosaveVersions(ws: string, entityId: string, keepCount: number): Promise<void>;
  reassignSnapshotsFromMilestone(
    ws: string,
    milestoneId: string,
    backfillTargetDate: string | null
  ): Promise<void>;
  updateChangeCaseEffectiveDateForMilestone(
    ws: string,
    milestoneId: string,
    effectiveDate: string | null
  ): Promise<void>;
};

// -- Saved View

export type SavedViewDbResult = {
  id: string;
  workspace: string;
  project_id: string | null;
  project_scope: 'project' | 'all' | null;
  name: string;
  description: string | null;
  is_admin_view: boolean;
  view_mode: BrowserView;
  filters: EntityQuery;
  config: SavedViewConfig | null;
  created_at: Date;
  updated_at: Date;
};

export type SavedViewDbCreate = SavedViewDbResult;

export type SavedViewDbUpdate = Partial<
  Omit<SavedViewDbResult, 'id' | 'workspace' | 'created_at' | 'updated_at'>
> & {
  updated_at: Date;
};

// -- Personal Collection

export type CollectionDbResult = {
  id: string;
  workspace: string;
  user_id: string;
  name: string;
  entity_count: number;
  is_member?: boolean;
  created_at: Date;
  updated_at: Date;
};

export type CollectionDbCreate = Omit<CollectionDbResult, 'entity_count' | 'is_member'>;
export type CollectionDbUpdate = { name: string; updated_at: Date };

export type CollectionEntityDbResult = {
  collection_id: string;
  entity_id: string;
  created_at: Date;
};

export type ViewDatabase = {
  listSavedViews(
    ws: string,
    options?: {
      projectId?: string | null;
      includeWorkspace?: boolean;
    }
  ): Promise<SavedViewDbResult[]>;
  getSavedView(ws: string, id: string): Promise<SavedViewDbResult | null>;
  createSavedView(input: SavedViewDbCreate): Promise<SavedViewDbResult>;
  updateSavedView(
    ws: string,
    id: string,
    input: SavedViewDbUpdate
  ): Promise<SavedViewDbResult | null>;
  deleteSavedView(ws: string, id: string): Promise<SavedViewDbResult | null>;

  listCollections(userId: string, ws: string, entityId?: string): Promise<CollectionDbResult[]>;
  getCollection(userId: string, ws: string, id: string): Promise<CollectionDbResult | null>;
  createCollection(input: CollectionDbCreate): Promise<CollectionDbResult>;
  updateCollection(
    userId: string,
    ws: string,
    id: string,
    input: CollectionDbUpdate
  ): Promise<CollectionDbResult | null>;
  deleteCollection(userId: string, ws: string, id: string): Promise<CollectionDbResult | null>;
  addCollectionEntity(
    userId: string,
    ws: string,
    collectionId: string,
    entityId: string,
    createdAt: Date
  ): Promise<CollectionEntityDbResult>;
  removeCollectionEntity(
    userId: string,
    ws: string,
    collectionId: string,
    entityId: string
  ): Promise<CollectionEntityDbResult | null>;
  listCollectionEntityIds(userId: string, ws: string, collectionId: string): Promise<string[]>;
};
