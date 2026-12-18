import type {
  CatalogDatabase,
  CatalogRecordMergeDbCreate,
  CatalogRecordMergeDbResult,
  CatalogRecordMergeIdentifier,
  EntityGrantDbCretae,
  EntityDbCreate,
  EntityListDbFilters,
  EntityListDbPagination,
  WorkspaceEnumDbCreate,
  SchemaDbCreate,
  EntityDbUpdate,
  WorkspaceEnumDbUpdate,
  SharedFieldGroupDbCreate,
  SharedFieldGroupDbUpdate,
  SchemaDbUpdate,
  SchemaVersionDbCreate,
  CategoryDbCreate,
  CategoryDbUpdate,
  PinnedEntityDbCreate,
  EntityVersionDbCreate,
  EntityVersionKind,
  TimelineMarkerDbResult,
  TimelineMarkerScope,
  EntityDbResult
} from './catalogDatabase';
import {
  ENTITY_SELECT_SQL,
  catalogMappers,
  mergeDerivedKeys,
  resolveEntityListPagination,
  type DerivedFieldsWriteOptions
} from './catalogDatabase';
import { compileEntityViewPermissionScope } from './entityPermissionScope';
import { DatabaseError } from '../../../db/database';
import { SqliteDatabaseBase } from '../../../db/sqliteBase';
import {
  catalogReferenceFieldIds,
  catalogReferenceKey,
  refreshSqliteCatalogReferences
} from './catalogReferenceIndex';
import { isUuidLike } from '../../../utils/publicIds';
import {
  ENTITY_BUILTIN_COLUMNS,
  ENTITY_ARRAY_COLUMNS,
  isValidFieldId,
  escapeLike,
  buildConditionClause
} from './filterBuilder';
import { createEntityQueryDialectAdapter } from '../entityQueryIRDialect';

const ENTITY_JOINS_SQL = ENTITY_SELECT_SQL;
const ENTITY_JOIN_SQL = `${ENTITY_SELECT_SQL}  WHERE e.deleted_at IS NULL\n`;

export class SqliteCatalogDatabase extends SqliteDatabaseBase implements CatalogDatabase {
  private writeReferenceSource<T>(workspace: string, entityId: string, write: () => T) {
    return this.db.transaction(() => {
      const result = write();
      refreshSqliteCatalogReferences(this.db, { workspace, entityId });
      return result;
    })();
  }

  async resolveWorkspaceSlug(slug: string) {
    const row = this.get<{ id: string }>('SELECT id FROM workspace WHERE url_slug = ?', [slug]);
    return row?.id ?? null;
  }

  async listSchemas(workspace: string) {
    return this.all(
      'SELECT * FROM entity_schema WHERE workspace = ? ORDER BY name',
      [workspace],
      catalogMappers.schema
    );
  }

  async getSchema(workspace: string, id: string) {
    return this.get(
      'SELECT * FROM entity_schema WHERE workspace = ? AND id = ?',
      [workspace, id],
      catalogMappers.schema
    );
  }

  async getSchemaByKeyPrefix(prefix: string) {
    return this.get(
      'SELECT * FROM entity_schema WHERE key_prefix = ?',
      [prefix],
      catalogMappers.schema
    );
  }

  async createSchema(input: SchemaDbCreate) {
    this.run(
      'INSERT INTO entity_schema (id, workspace, name, category_id, description, fields, templates, groups, shared_field_group_links, validation_rules, detail_layout, color, icon, default_owner, key_prefix, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [
        input.id,
        input.workspace,
        input.name,
        input.category_id ?? null,
        input.description,
        JSON.stringify(input.fields),
        JSON.stringify(input.templates ?? []),
        JSON.stringify(input.groups ?? []),
        JSON.stringify(input.shared_field_group_links ?? []),
        JSON.stringify(input.validation_rules ?? []),
        input.detail_layout ? JSON.stringify(input.detail_layout) : null,
        input.color,
        input.icon,
        input.default_owner,
        input.key_prefix,
        input.created_at.toISOString(),
        input.updated_at.toISOString()
      ]
    );
    return (await this.getSchema(input.workspace, input.id))!;
  }

  async updateSchema(workspace: string, id: string, input: SchemaDbUpdate) {
    return this.db.transaction(() => {
      const previous = this.get(
        'SELECT * FROM entity_schema WHERE workspace = ? AND id = ?',
        [workspace, id],
        catalogMappers.schema
      );
      this.run(
        'UPDATE entity_schema SET name = ?, category_id = CASE WHEN ? THEN category_id ELSE ? END, description = ?, fields = ?, templates = ?, groups = ?, shared_field_group_links = ?, validation_rules = ?, detail_layout = ?, color = ?, icon = ?, default_owner = ?, key_prefix = ?, version = COALESCE(?, version), updated_at = ? WHERE workspace = ? AND id = ?',
        [
          input.name,
          input.category_id === undefined ? 1 : 0,
          input.category_id ?? null,
          input.description,
          JSON.stringify(input.fields),
          JSON.stringify(input.templates ?? []),
          JSON.stringify(input.groups ?? []),
          JSON.stringify(input.shared_field_group_links ?? []),
          JSON.stringify(input.validation_rules ?? []),
          input.detail_layout ? JSON.stringify(input.detail_layout) : null,
          input.color,
          input.icon,
          input.default_owner,
          input.key_prefix,
          input.version ?? null,
          input.updated_at.toISOString(),
          workspace,
          id
        ]
      );
      const updated = this.get(
        'SELECT * FROM entity_schema WHERE workspace = ? AND id = ?',
        [workspace, id],
        catalogMappers.schema
      );
      if (
        previous &&
        updated &&
        JSON.stringify(catalogReferenceFieldIds(previous.fields)) !==
          JSON.stringify(catalogReferenceFieldIds(updated.fields))
      ) {
        refreshSqliteCatalogReferences(this.db, { workspace, schemaId: id });
      }
      return updated;
    })();
  }

  async deleteSchema(workspace: string, id: string) {
    const row = await this.getSchema(workspace, id);
    if (!row) return null;
    this.run('DELETE FROM entity_schema WHERE workspace = ? AND id = ?', [workspace, id]);
    return row;
  }

  async listSchemaVersions(workspace: string, schemaId: string) {
    return this.all(
      'SELECT * FROM entity_schema_version WHERE workspace = ? AND schema_id = ? ORDER BY version DESC',
      [workspace, schemaId],
      catalogMappers.schemaVersion
    );
  }

  async createSchemaVersion(input: SchemaVersionDbCreate) {
    this.run(
      'INSERT INTO entity_schema_version (id, workspace, schema_id, version, name, category, description, fields, templates, groups, shared_field_group_links, validation_rules, color, icon, change_summary, publication_id, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [
        input.id,
        input.workspace,
        input.schema_id,
        input.version,
        input.name,
        input.category ?? null,
        input.description,
        JSON.stringify(input.fields),
        JSON.stringify(input.templates),
        JSON.stringify(input.groups),
        JSON.stringify(input.shared_field_group_links ?? []),
        JSON.stringify(input.validation_rules ?? []),
        input.color,
        input.icon,
        JSON.stringify(input.change_summary),
        input.publication_id ?? null,
        input.created_by,
        input.created_at.toISOString()
      ]
    );
    return (await this.get(
      'SELECT * FROM entity_schema_version WHERE workspace = ? AND schema_id = ? AND version = ?',
      [input.workspace, input.schema_id, input.version],
      catalogMappers.schemaVersion
    ))!;
  }

  async renameEntityDataField(
    workspace: string,
    schemaId: string,
    oldFieldId: string,
    newFieldId: string
  ) {
    return this.db.transaction(() => {
      const result = this.run(
        `UPDATE catalog_record
       SET data = json_set(json_remove(data, '$."' || ? || '"'), '$."' || ? || '"', json_extract(data, '$."' || ? || '"'))
       WHERE kind = 'entity' AND workspace = ? AND schema_id = ? AND json_extract(data, '$."' || ? || '"') IS NOT NULL`,
        [oldFieldId, newFieldId, oldFieldId, workspace, schemaId, oldFieldId]
      );
      if (result.changes > 0) {
        refreshSqliteCatalogReferences(this.db, { workspace, schemaId });
      }
      return result.changes;
    })();
  }

  async removeEntityDataField(workspace: string, schemaId: string, fieldId: string) {
    return this.db.transaction(() => {
      const result = this.run(
        `UPDATE catalog_record
       SET data = json_remove(data, '$."' || ? || '"')
       WHERE kind = 'entity' AND workspace = ? AND schema_id = ? AND json_extract(data, '$."' || ? || '"') IS NOT NULL`,
        [fieldId, workspace, schemaId, fieldId]
      );
      if (result.changes > 0) {
        refreshSqliteCatalogReferences(this.db, { workspace, schemaId });
      }
      return result.changes;
    })();
  }

  async listEnums(workspace: string) {
    return this.all(
      'SELECT * FROM workspace_enum WHERE workspace = ? ORDER BY sort_order, name',
      [workspace],
      catalogMappers.workspaceEnum
    );
  }

  async getEnum(workspace: string, id: string) {
    return this.get(
      'SELECT * FROM workspace_enum WHERE workspace = ? AND id = ?',
      [workspace, id],
      catalogMappers.workspaceEnum
    );
  }

  async createEnum(input: WorkspaceEnumDbCreate) {
    this.run(
      'INSERT INTO workspace_enum (id, workspace, name, category_id, options, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [
        input.id,
        input.workspace,
        input.name,
        input.category_id ?? null,
        JSON.stringify(input.options),
        input.sort_order,
        input.created_at.toISOString(),
        input.updated_at.toISOString()
      ]
    );
    return (await this.getEnum(input.workspace, input.id))!;
  }

  async updateEnum(workspace: string, id: string, input: WorkspaceEnumDbUpdate) {
    this.run(
      'UPDATE workspace_enum SET name = ?, category_id = ?, options = ?, sort_order = ?, updated_at = ? WHERE workspace = ? AND id = ?',
      [
        input.name,
        input.category_id ?? null,
        JSON.stringify(input.options),
        input.sort_order,
        input.updated_at.toISOString(),
        workspace,
        id
      ]
    );
    return await this.getEnum(workspace, id);
  }

  async deleteEnum(workspace: string, id: string) {
    const row = await this.getEnum(workspace, id);
    if (!row) return null;
    this.run('DELETE FROM workspace_enum WHERE workspace = ? AND id = ?', [workspace, id]);
    return row;
  }

  async listSharedFieldGroups(workspace: string) {
    return this.all(
      'SELECT * FROM workspace_field_group WHERE workspace = ? ORDER BY sort_order, name',
      [workspace],
      catalogMappers.sharedFieldGroup
    );
  }

  async getSharedFieldGroup(workspace: string, id: string) {
    return this.get(
      'SELECT * FROM workspace_field_group WHERE workspace = ? AND id = ?',
      [workspace, id],
      catalogMappers.sharedFieldGroup
    );
  }

  async createSharedFieldGroup(input: SharedFieldGroupDbCreate) {
    this.run(
      'INSERT INTO workspace_field_group (id, workspace, name, category_id, description, fields, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [
        input.id,
        input.workspace,
        input.name,
        input.category_id ?? null,
        input.description,
        JSON.stringify(input.fields),
        input.sort_order,
        input.created_at.toISOString(),
        input.updated_at.toISOString()
      ]
    );
    return (await this.getSharedFieldGroup(input.workspace, input.id))!;
  }

  async updateSharedFieldGroup(workspace: string, id: string, input: SharedFieldGroupDbUpdate) {
    this.run(
      'UPDATE workspace_field_group SET name = ?, category_id = ?, description = ?, fields = ?, sort_order = ?, updated_at = ? WHERE workspace = ? AND id = ?',
      [
        input.name,
        input.category_id ?? null,
        input.description,
        JSON.stringify(input.fields),
        input.sort_order,
        input.updated_at.toISOString(),
        workspace,
        id
      ]
    );
    return await this.getSharedFieldGroup(workspace, id);
  }

  async deleteSharedFieldGroup(workspace: string, id: string) {
    const row = await this.getSharedFieldGroup(workspace, id);
    if (!row) return null;
    this.run('DELETE FROM workspace_field_group WHERE workspace = ? AND id = ?', [workspace, id]);
    return row;
  }

  async listCategories(workspace: string) {
    return this.all(
      'SELECT * FROM workspace_category WHERE workspace = ? ORDER BY name',
      [workspace],
      catalogMappers.category
    );
  }

  async getCategory(workspace: string, id: string) {
    return this.get(
      'SELECT * FROM workspace_category WHERE workspace = ? AND id = ?',
      [workspace, id],
      catalogMappers.category
    );
  }

  async getCategoryByName(workspace: string, name: string) {
    return this.get(
      'SELECT * FROM workspace_category WHERE workspace = ? AND LOWER(name) = LOWER(?)',
      [workspace, name],
      catalogMappers.category
    );
  }

  async createCategory(input: CategoryDbCreate) {
    this.run(
      'INSERT INTO workspace_category (id, workspace, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
      [
        input.id,
        input.workspace,
        input.name,
        input.created_at.toISOString(),
        input.updated_at.toISOString()
      ]
    );
    return (await this.getCategory(input.workspace, input.id))!;
  }

  async updateCategory(workspace: string, id: string, input: CategoryDbUpdate) {
    this.run(
      'UPDATE workspace_category SET name = ?, updated_at = ? WHERE workspace = ? AND id = ?',
      [input.name, input.updated_at.toISOString(), workspace, id]
    );
    return await this.getCategory(workspace, id);
  }

  async deleteCategory(workspace: string, id: string) {
    const row = await this.getCategory(workspace, id);
    if (!row) return null;
    this.run('DELETE FROM workspace_category WHERE workspace = ? AND id = ?', [workspace, id]);
    return row;
  }

  async countCategoryUsage(workspace: string, id: string) {
    const row = this.get<{ count: number }>(
      `SELECT (
         (SELECT COUNT(*) FROM entity_schema WHERE workspace = ? AND category_id = ?) +
         (SELECT COUNT(*) FROM relation_schema WHERE workspace = ? AND category_id = ?) +
         (SELECT COUNT(*) FROM workspace_enum WHERE workspace = ? AND category_id = ?) +
         (SELECT COUNT(*) FROM workspace_field_group WHERE workspace = ? AND category_id = ?)
       ) AS count`,
      [workspace, id, workspace, id, workspace, id, workspace, id]
    );
    return Number(row?.count ?? 0);
  }

  async listEntitySlugs(workspace: string, schemaId: string, namespace: string) {
    return this.all<string>(
      `SELECT slug FROM catalog_record WHERE workspace = ? AND schema_id = ? AND namespace = ?`,
      [workspace, schemaId, namespace],
      row => String(row['slug'])
    );
  }

  async listEntities(workspace: string) {
    return this.all(
      `${ENTITY_JOINS_SQL} WHERE e.workspace = ? AND e.deleted_at IS NULL ORDER BY e.name, e.id`,
      [workspace],
      catalogMappers.enrichedEntity
    );
  }

  async listEntitiesByIds(workspace: string, ids: string[]) {
    // Chunked so each statement stays under SQLite's host-parameter limit
    // (SQLITE_MAX_VARIABLE_NUMBER, 999 on older builds), including the workspace parameter.
    const ENTITY_ID_LOOKUP_CHUNK_SIZE = 500;
    const uniqueIds = [...new Set(ids)];
    const results: EntityDbResult[] = [];
    for (let offset = 0; offset < uniqueIds.length; offset += ENTITY_ID_LOOKUP_CHUNK_SIZE) {
      const chunk = uniqueIds.slice(offset, offset + ENTITY_ID_LOOKUP_CHUNK_SIZE);
      const placeholders = chunk.map(() => '?').join(', ');
      results.push(
        ...this.all(
          `${ENTITY_JOINS_SQL}
           WHERE e.workspace = ? AND e.deleted_at IS NULL AND e.id IN (${placeholders})`,
          [workspace, ...chunk],
          catalogMappers.enrichedEntity
        )
      );
    }
    return results;
  }

  async runCompiledEntityQuery(sql: string, params: unknown[]) {
    return this.all(sql, params, catalogMappers.entityQuery);
  }

  async runCompiledEntityCountQuery(sql: string, params: unknown[]) {
    const row = this.get<{ count: number }>(sql, params);
    return Number(row?.count ?? 0);
  }

  async listEntitiesPaginated(
    workspace: string,
    filters?: EntityListDbFilters,
    pagination?: EntityListDbPagination
  ) {
    const { limit, offset } = resolveEntityListPagination(pagination);
    const whereParts: string[] = ['e.workspace = ? AND e.deleted_at IS NULL'];
    const params: unknown[] = [workspace];
    const addParam = (v: unknown) => {
      params.push(v);
      return '?';
    };

    if (filters?.schemaId) whereParts.push(`e.schema_id = ${addParam(filters.schemaId)}`);
    if (filters?.owner) whereParts.push(`e.owner = ${addParam(filters.owner)}`);
    if (filters?.lifecycle) whereParts.push(`e.lifecycle = ${addParam(filters.lifecycle)}`);
    if (filters?.projectId) {
      const projectIdParam = addParam(filters.projectId);
      if (filters.projectScope === 'project') {
        whereParts.push(
          `(e.project_id = ${projectIdParam} OR e.id IN (SELECT entity_id FROM project_entity WHERE workspace = e.workspace AND project_id = ${addParam(filters.projectId)}))`
        );
      } else {
        whereParts.push(`(e.project_id IS NULL OR e.project_id = ${projectIdParam})`);
      }
    } else {
      whereParts.push('e.project_id IS NULL');
    }
    if (filters?.q?.trim()) {
      const pat = `%${escapeLike(filters.q.trim())}%`;
      const qParts = [
        `LOWER(e.name) LIKE LOWER(${addParam(pat)})`,
        `LOWER(e.slug) LIKE LOWER(${addParam(pat)})`,
        `LOWER(e.description) LIKE LOWER(${addParam(pat)})`
      ];
      for (const [fieldId, kind] of filters.customFieldKinds ?? []) {
        // Durations are not free-text searchable (the stored value is an amount and a unit).
        if (kind === 'duration' || kind === 'duration-array') continue;
        const col =
          kind === 'currency'
            ? `json_extract(e.data, '$.${fieldId}.amount')`
            : `json_extract(e.data, '$.${fieldId}')`;
        const clause = buildConditionClause(
          col,
          { fieldId, op: 'contains', value: filters.q.trim() },
          addParam,
          'sqlite',
          kind
        );
        if (clause) qParts.push(clause);
      }
      whereParts.push(`(${qParts.join(' OR ')})`);
    }
    for (const cond of filters?.conditions ?? []) {
      // Guard against prototype pollution: only accept own properties from ENTITY_BUILTIN_COLUMNS
      // For custom fields, also verify they don't match Object.prototype property names
      let col: string | null = null;
      let kind: 'scalar' | 'currency' | 'duration' | 'array' | 'currency-array' | 'duration-array' =
        filters?.customFieldKinds?.get(cond.fieldId) ?? 'scalar';
      if (Object.hasOwn(ENTITY_BUILTIN_COLUMNS, cond.fieldId)) {
        col = ENTITY_BUILTIN_COLUMNS[cond.fieldId] ?? null;
      } else if (Object.hasOwn(ENTITY_ARRAY_COLUMNS, cond.fieldId)) {
        col = ENTITY_ARRAY_COLUMNS[cond.fieldId] ?? null;
        kind = 'array';
      } else if (filters?.customFieldKinds && !filters.customFieldKinds.has(cond.fieldId)) {
        continue;
      } else if (isValidFieldId(cond.fieldId) && !Object.hasOwn(Object.prototype, cond.fieldId)) {
        col =
          kind === 'currency'
            ? `json_extract(e.data, '$.${cond.fieldId}.amount')`
            : kind === 'duration'
              ? createEntityQueryDialectAdapter('sqlite').durationDays('e.data', cond.fieldId)
              : `json_extract(e.data, '$.${cond.fieldId}')`;
      }
      if (!col) continue;
      const clause = buildConditionClause(col, cond, addParam, 'sqlite', kind);
      if (clause) whereParts.push(clause);
    }

    const permissionScope = compileEntityViewPermissionScope(
      workspace,
      filters?.permissionScope ?? null,
      'sqlite',
      addParam
    );
    whereParts.push(permissionScope.predicate);

    return this.all(
      `${permissionScope.cte ? `WITH RECURSIVE ${permissionScope.cte}` : ''}
       ${ENTITY_JOINS_SQL} WHERE ${whereParts.join(' AND ')} ORDER BY e.name, e.id LIMIT ? OFFSET ?`,
      [...params, limit, offset],
      catalogMappers.enrichedEntity
    );
  }

  async getEntity(workspace: string, identifier: string) {
    const direct = isUuidLike(identifier)
      ? ((await this.getEntityById(workspace, identifier)) ??
        (await this.getEntityByPublicId(workspace, identifier)))
      : await this.getEntityByPublicId(workspace, identifier);
    if (direct) return direct;

    const identifiers: CatalogRecordMergeIdentifier[] = isUuidLike(identifier)
      ? [
          { kind: 'id', value: identifier },
          { kind: 'public_id', value: identifier }
        ]
      : [{ kind: 'public_id', value: identifier }];
    for (const mergeIdentifier of identifiers) {
      const merge = await this.resolveCatalogRecordMerge(workspace, mergeIdentifier);
      if (!merge) continue;
      const canonical = await this.getEntityById(workspace, merge.canonical_record_id);
      if (!canonical) return null;
      return {
        ...canonical,
        redirect: { from: identifier, to: canonical.public_id }
      };
    }
    return null;
  }

  async getEntityById(workspace: string, id: string) {
    return this.get(
      `${ENTITY_JOIN_SQL} AND e.workspace = ? AND e.id = ?`,
      [workspace, id],
      catalogMappers.enrichedEntity
    );
  }

  private async getEntityByPublicId(workspace: string, publicId: string) {
    return this.get(
      `${ENTITY_JOIN_SQL} AND e.public_id = ? AND e.workspace = ?`,
      [publicId, workspace],
      catalogMappers.enrichedEntity
    );
  }

  async listIncomingReferenceCandidates(workspace: string, targetIdentifiers: string[]) {
    const keys = [...new Set(targetIdentifiers.map(catalogReferenceKey))];
    if (keys.length === 0) return [];
    return this.all<{ sourceId: string; fieldId: string }>(
      `SELECT DISTINCT source_record_id AS sourceId, field_id AS fieldId
       FROM json_each(?) keys
       CROSS JOIN catalog_record_reference r ON r.workspace = ? AND r.target_key = keys.value`,
      [JSON.stringify(keys), workspace]
    );
  }

  async listRetiredEntityIdentifiers(workspace: string, canonicalId: string) {
    const rows = this.all<{ id: string; public_id: string | null }>(
      `WITH RECURSIVE aliases(id, public_id) AS (
        SELECT merged_record_id, merged_public_id FROM catalog_record_merge
        WHERE workspace = ? AND canonical_record_id = ?
        UNION
        SELECT m.merged_record_id, m.merged_public_id FROM aliases a
        JOIN catalog_record_merge m ON m.workspace = ? AND m.canonical_record_id = a.id
      )
      SELECT id, public_id FROM aliases`,
      [workspace, canonicalId, workspace]
    );
    return rows.flatMap(row => (row.public_id == null ? [row.id] : [row.id, row.public_id]));
  }

  private async getCatalogRecordMergeById(workspace: string, id: string) {
    return this.get(
      'SELECT * FROM catalog_record_merge WHERE workspace = ? AND merged_record_id = ?',
      [workspace, id],
      catalogMappers.catalogRecordMerge
    );
  }

  private async getCatalogRecordMergeByPublicId(workspace: string, publicId: string) {
    return this.get(
      'SELECT * FROM catalog_record_merge WHERE workspace = ? AND merged_public_id = ?',
      [workspace, publicId],
      catalogMappers.catalogRecordMerge
    );
  }

  async resolveCatalogRecordMerge(
    workspace: string,
    identifier: CatalogRecordMergeIdentifier
  ): Promise<CatalogRecordMergeDbResult | null> {
    const initial =
      identifier.kind === 'id'
        ? await this.getCatalogRecordMergeById(workspace, identifier.value)
        : await this.getCatalogRecordMergeByPublicId(workspace, identifier.value);
    if (!initial) return null;

    const visited = new Set<string>([initial.merged_record_id]);
    let canonicalRecordId = initial.canonical_record_id;
    while (true) {
      if (visited.has(canonicalRecordId)) {
        throw new DatabaseError('check', 'Catalog record merge alias cycle detected');
      }
      const next = await this.getCatalogRecordMergeById(workspace, canonicalRecordId);
      if (!next) {
        return { ...initial, canonical_record_id: canonicalRecordId };
      }
      visited.add(canonicalRecordId);
      canonicalRecordId = next.canonical_record_id;
    }
  }

  async createCatalogRecordMerge(input: CatalogRecordMergeDbCreate) {
    const source = await this.getEntityById(input.workspace, input.merged_record_id);
    if (!source) {
      throw new DatabaseError('foreign', 'Merged catalog record does not exist');
    }

    const targetMerge = await this.resolveCatalogRecordMerge(input.workspace, {
      kind: 'id',
      value: input.canonical_record_id
    });
    const canonicalRecordId = targetMerge?.canonical_record_id ?? input.canonical_record_id;
    const canonical = await this.getEntityById(input.workspace, canonicalRecordId);
    if (!canonical) {
      throw new DatabaseError('foreign', 'Canonical catalog record does not exist');
    }
    if (source.id === canonical.id) {
      throw new DatabaseError('check', 'A catalog record cannot merge into itself');
    }

    this.run(
      'INSERT INTO catalog_record_merge (merged_record_id, workspace, canonical_record_id, merged_public_id, merged_slug, merged_namespace, merged_schema_id, merged_at, merged_by, merge_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [
        input.merged_record_id,
        input.workspace,
        canonical.id,
        input.merged_public_id,
        input.merged_slug,
        input.merged_namespace,
        input.merged_schema_id,
        input.merged_at.toISOString(),
        input.merged_by,
        input.merge_id
      ]
    );
    return (await this.getCatalogRecordMergeById(input.workspace, input.merged_record_id))!;
  }

  async repointCatalogRecordMerges(
    workspace: string,
    fromCanonicalRecordId: string,
    toCanonicalRecordId: string
  ) {
    const targetMerge = await this.resolveCatalogRecordMerge(workspace, {
      kind: 'id',
      value: toCanonicalRecordId
    });
    const canonicalRecordId = targetMerge?.canonical_record_id ?? toCanonicalRecordId;
    const canonical = await this.getEntityById(workspace, canonicalRecordId);
    if (!canonical) {
      throw new DatabaseError('foreign', 'Canonical catalog record does not exist');
    }
    if (fromCanonicalRecordId === canonical.id) {
      throw new DatabaseError('check', 'A catalog record cannot be repointed to itself');
    }
    return this.run(
      'UPDATE catalog_record_merge SET canonical_record_id = ? WHERE workspace = ? AND canonical_record_id = ?',
      [canonical.id, workspace, fromCanonicalRecordId]
    ).changes;
  }

  async createEntity(input: EntityDbCreate) {
    const retiredId = await this.resolveCatalogRecordMerge(input.workspace, {
      kind: 'id',
      value: input.id
    });
    const retiredPublicId = await this.resolveCatalogRecordMerge(input.workspace, {
      kind: 'public_id',
      value: input.public_id
    });
    if (retiredId ?? retiredPublicId) {
      throw new DatabaseError('unique', 'Entity identifier has been retired by a merge');
    }
    this.writeReferenceSource(input.workspace, input.id, () =>
      this.run(
        "INSERT INTO catalog_record (id, workspace, kind, public_id, slug, namespace, name, description, owner, lifecycle, target_lifecycle, target_lifecycle_date, tags, links, schema_id, data, generated_metadata, project_id, version, approval_policy_override, completeness, created_at, updated_at) VALUES (?, ?, 'entity', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        [
          input.id,
          input.workspace,
          input.public_id,
          input.slug,
          input.namespace,
          input.name,
          input.description,
          input.owner,
          input.lifecycle,
          input.target_lifecycle,
          input.target_lifecycle_date,
          JSON.stringify(input.tags),
          JSON.stringify(input.links),
          input.schema_id,
          JSON.stringify(input.data),
          JSON.stringify(input.generated_metadata ?? {}),
          input.project_id,
          input.version ?? 1,
          input.approval_policy_override ?? null,
          input.completeness,
          input.created_at.toISOString(),
          input.updated_at.toISOString()
        ]
      )
    );
    return (await this.getEntity(input.workspace, input.id))!;
  }

  async updateEntity(workspace: string, id: string, input: EntityDbUpdate) {
    this.writeReferenceSource(workspace, id, () =>
      this.run(
        "UPDATE catalog_record SET slug = ?, namespace = ?, name = ?, description = ?, owner = ?, lifecycle = ?, target_lifecycle = ?, target_lifecycle_date = ?, tags = ?, links = ?, schema_id = ?, data = ?, generated_metadata = COALESCE(?, generated_metadata), project_id = ?, version = version + 1, approval_policy_override = COALESCE(?, approval_policy_override), completeness = ?, updated_at = ? WHERE workspace = ? AND id = ? AND kind = 'entity'",
        [
          input.slug,
          input.namespace,
          input.name,
          input.description,
          input.owner,
          input.lifecycle,
          input.target_lifecycle,
          input.target_lifecycle_date,
          JSON.stringify(input.tags),
          JSON.stringify(input.links),
          input.schema_id,
          JSON.stringify(input.data),
          input.generated_metadata !== undefined ? JSON.stringify(input.generated_metadata) : null,
          input.project_id,
          input.approval_policy_override ?? null,
          input.completeness,
          input.updated_at.toISOString(),
          workspace,
          id
        ]
      )
    );
    return await this.getEntity(workspace, id);
  }

  async updateEntityIfVersion(
    workspace: string,
    id: string,
    input: EntityDbUpdate,
    expectedVersion: number
  ) {
    const result = this.writeReferenceSource(workspace, id, () =>
      this.run(
        "UPDATE catalog_record SET slug = ?, namespace = ?, name = ?, description = ?, owner = ?, lifecycle = ?, target_lifecycle = ?, target_lifecycle_date = ?, tags = ?, links = ?, schema_id = ?, data = ?, generated_metadata = COALESCE(?, generated_metadata), project_id = ?, version = version + 1, approval_policy_override = COALESCE(?, approval_policy_override), completeness = ?, updated_at = ? WHERE workspace = ? AND id = ? AND kind = 'entity' AND version = ?",
        [
          input.slug,
          input.namespace,
          input.name,
          input.description,
          input.owner,
          input.lifecycle,
          input.target_lifecycle,
          input.target_lifecycle_date,
          JSON.stringify(input.tags),
          JSON.stringify(input.links),
          input.schema_id,
          JSON.stringify(input.data),
          input.generated_metadata !== undefined ? JSON.stringify(input.generated_metadata) : null,
          input.project_id,
          input.approval_policy_override ?? null,
          input.completeness,
          input.updated_at.toISOString(),
          workspace,
          id,
          expectedVersion
        ]
      )
    );
    return result.changes === 0 ? null : await this.getEntity(workspace, id);
  }

  async setEntityApprovalPolicyOverride(
    workspace: string,
    id: string,
    override: 'required' | 'disabled' | null
  ) {
    const result = this.run(
      "UPDATE catalog_record SET approval_policy_override = ?, version = version + 1, updated_at = ? WHERE workspace = ? AND id = ? AND kind = 'entity'",
      [override, new Date().toISOString(), workspace, id]
    );
    return result.changes === 0 ? null : await this.getEntity(workspace, id);
  }

  // System-maintained recompute only (schema requirementLevel changes, backfill/scan jobs) — does
  // not bump `version` or `updated_at`, since it isn't a user edit and must not trip optimistic
  // concurrency checks on a concurrent user update, or create a new entity_version snapshot.
  async updateEntityCompleteness(workspace: string, id: string, completeness: number) {
    this.run(
      "UPDATE catalog_record SET completeness = ? WHERE workspace = ? AND id = ? AND kind = 'entity' AND completeness != ?",
      [completeness, workspace, id, completeness]
    );
  }

  async updateEntityDerivedFields(
    workspace: string,
    id: string,
    data: Record<string, unknown>,
    options?: DerivedFieldsWriteOptions
  ) {
    return this.writeReferenceSource(workspace, id, () => {
      let next = data;
      if (options?.derivedKeys || options?.expectedVersion !== undefined) {
        const row = this.get<{ data: string; version: number }>(
          "SELECT data, version FROM catalog_record WHERE workspace = ? AND id = ? AND kind = 'entity' AND deleted_at IS NULL",
          [workspace, id]
        );
        if (!row) return false;
        if (options.expectedVersion !== undefined && row.version !== options.expectedVersion) {
          return false;
        }
        if (options.derivedKeys) {
          next = mergeDerivedKeys(JSON.parse(row.data), data, options.derivedKeys);
        }
      }
      return (
        this.run(
          "UPDATE catalog_record SET data = ? WHERE workspace = ? AND id = ? AND kind = 'entity'",
          [JSON.stringify(next), workspace, id]
        ).changes > 0
      );
    });
  }

  // System-maintained attestation stamp — does not bump `version` or `updated_at`, since
  // confirming existing data isn't itself an edit and must not trip optimistic concurrency
  // checks on a concurrent user update, or create a new entity_version snapshot.
  async touchEntityAttestation(workspace: string, id: string, attestedAt: Date) {
    this.run(
      "UPDATE catalog_record SET last_attested_at = ? WHERE workspace = ? AND id = ? AND kind = 'entity'",
      [attestedAt.toISOString(), workspace, id]
    );
  }

  async deleteEntity(workspace: string, id: string) {
    const row = await this.getEntity(workspace, id);
    if (!row) return null;
    this.writeReferenceSource(workspace, id, () =>
      this.run(
        "UPDATE catalog_record SET deleted_at = ?, owner = NULL, lifecycle = NULL, target_lifecycle = NULL WHERE workspace = ? AND id = ? AND kind = 'entity'",
        [new Date().toISOString(), workspace, id]
      )
    );
    return row;
  }

  async listEntityGrants(workspace: string) {
    return this.all(
      'SELECT * FROM entity_grant WHERE workspace = ? ORDER BY entity_id, principal_type, principal_id',
      [workspace],
      catalogMappers.entityGrant
    );
  }

  async getEntityGrants(workspace: string, entityId: string) {
    return this.all(
      'SELECT * FROM entity_grant WHERE workspace = ? AND entity_id = ? ORDER BY principal_type, principal_id',
      [workspace, entityId],
      catalogMappers.entityGrant
    );
  }

  async replaceEntityGrants(workspace: string, entityId: string, grants: EntityGrantDbCretae[]) {
    const tx = this.db.transaction(() => {
      this.run('DELETE FROM entity_grant WHERE workspace = ? AND entity_id = ?', [
        workspace,
        entityId
      ]);
      for (const grant of grants) {
        this.run(
          'INSERT INTO entity_grant (id, workspace, entity_id, principal_type, principal_id, role, applies_to, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
          [
            grant.id,
            workspace,
            entityId,
            grant.principal_type,
            grant.principal_id,
            grant.role,
            grant.applies_to,
            grant.created_at.toISOString()
          ]
        );
      }
    });

    tx();
    return await this.getEntityGrants(workspace, entityId);
  }

  async listPinnedEntities(userId: string, workspace: string) {
    return this.all(
      'SELECT * FROM user_pinned_entity WHERE user_id = ? AND workspace = ? ORDER BY created_at DESC',
      [userId, workspace],
      catalogMappers.pinnedEntity
    );
  }

  async getPinnedEntity(userId: string, workspace: string, entityId: string) {
    return await this.get(
      'SELECT * FROM user_pinned_entity WHERE user_id = ? AND workspace = ? AND entity_id = ?',
      [userId, workspace, entityId],
      catalogMappers.pinnedEntity
    );
  }

  async createPinnedEntity(input: PinnedEntityDbCreate) {
    this.run(
      'INSERT OR IGNORE INTO user_pinned_entity (user_id, workspace, entity_id, created_at) VALUES (?, ?, ?, ?)',
      [input.user_id, input.workspace, input.entity_id, input.created_at.toISOString()]
    );
    return (await this.get(
      'SELECT * FROM user_pinned_entity WHERE user_id = ? AND workspace = ? AND entity_id = ?',
      [input.user_id, input.workspace, input.entity_id],
      catalogMappers.pinnedEntity
    ))!;
  }

  async deletePinnedEntity(userId: string, workspace: string, entityId: string) {
    const existing = await this.getPinnedEntity(userId, workspace, entityId);
    if (!existing) return null;
    this.run(
      'DELETE FROM user_pinned_entity WHERE user_id = ? AND workspace = ? AND entity_id = ?',
      [userId, workspace, entityId]
    );
    return existing;
  }

  async createEntityVersion(input: EntityVersionDbCreate) {
    const schemaId = input.state['schema_id'];
    const schemaVersionId =
      input.schema_version_id !== undefined
        ? input.schema_version_id
        : typeof schemaId !== 'string'
          ? null
          : (this.get<{ id: string }>(
              `SELECT id FROM (
                   SELECT v.id, v.created_at, v.version
                   FROM entity_schema_version v
                   JOIN catalog_record r
                     ON r.workspace = v.workspace AND r.id = ? AND r.kind = 'entity'
                   WHERE v.workspace = ? AND v.schema_id = ? AND v.created_at <= ?
                   UNION ALL
                   SELECT v.id, v.created_at, v.version
                   FROM relation_schema_version v
                   JOIN catalog_record r
                     ON r.workspace = v.workspace AND r.id = ? AND r.kind = 'relation'
                   WHERE v.workspace = ? AND v.schema_id = ? AND v.created_at <= ?
                 )
                 ORDER BY created_at DESC, version DESC, id DESC
                 LIMIT 1`,
              [
                input.record_id,
                input.workspace,
                schemaId,
                input.created_at.toISOString(),
                input.record_id,
                input.workspace,
                schemaId,
                input.created_at.toISOString()
              ]
            )?.id ?? null);
    this.run(
      `INSERT INTO record_version
       (id, workspace, record_id, schema_version_id, version_number, kind, commit_message, created_at, created_by, state, applied_case_revision_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        input.id,
        input.workspace,
        input.record_id,
        schemaVersionId,
        input.version_number,
        input.kind,
        input.commit_message,
        input.created_at.toISOString(),
        input.created_by,
        JSON.stringify(input.state),
        input.applied_case_revision_id
      ]
    );
    return (await this.get(
      `SELECT v.*, u.display_name AS created_by_name
       FROM record_version v LEFT JOIN users u ON u.id = v.created_by
       WHERE v.id = ?`,
      [input.id],
      catalogMappers.entityVersion
    ))!;
  }

  async listEntityVersionsByVersionIds(workspace: string, versionIds: string[]) {
    if (versionIds.length === 0) return [];
    return this.all(
      `SELECT v.*, u.display_name AS created_by_name
       FROM record_version v LEFT JOIN users u ON u.id = v.created_by
       WHERE v.workspace = ? AND v.id IN (${versionIds.map(() => '?').join(',')})
       ORDER BY v.record_id, v.created_at ASC, v.version_number ASC, v.id ASC`,
      [workspace, ...versionIds],
      catalogMappers.entityVersion
    );
  }

  async listEntityVersions(workspace: string, entityId: string) {
    return this.all(
      `SELECT v.*, u.display_name AS created_by_name
       FROM record_version v LEFT JOIN users u ON u.id = v.created_by
       WHERE v.workspace = ? AND v.record_id = ? ORDER BY v.created_at DESC`,
      [workspace, entityId],
      catalogMappers.entityVersion
    );
  }

  async listEntityVersionsByIds(workspace: string, entityIds: string[]) {
    if (entityIds.length === 0) return [];
    return this.all(
      `SELECT v.id, v.workspace, v.record_id, v.version_number, v.kind, v.commit_message,
         v.created_at, v.created_by, v.schema_version_id, v.applied_case_revision_id,
         u.display_name AS created_by_name
       FROM record_version v LEFT JOIN users u ON u.id = v.created_by
       WHERE v.workspace = ? AND v.record_id IN (${entityIds.map(() => '?').join(',')})
       ORDER BY v.record_id, v.created_at DESC`,
      [workspace, ...entityIds],
      catalogMappers.entityVersionSummary
    );
  }

  async listEntityVersionsAsOf(workspace: string, asOf: Date, entityIds?: string[]) {
    if (entityIds != null && entityIds.length === 0) return [];
    const filter =
      entityIds != null ? `AND v.record_id IN (${entityIds.map(() => '?').join(',')})` : '';
    return this.all(
      `SELECT v.*, u.display_name AS created_by_name
       FROM record_version v
       JOIN catalog_record cr ON cr.id = v.record_id AND cr.kind = 'entity'
       LEFT JOIN users u ON u.id = v.created_by
       WHERE v.workspace = ? AND v.created_at <= ? ${filter}
       ORDER BY v.record_id, v.created_at ASC, v.version_number ASC, v.id ASC`,
      [workspace, asOf.toISOString(), ...(entityIds ?? [])],
      catalogMappers.entityVersion
    );
  }

  async listLatestRelationVersionsAsOf(workspace: string, asOf: Date, relationIds?: string[]) {
    if (relationIds != null && relationIds.length === 0) return [];
    const filter =
      relationIds != null ? `AND v.record_id IN (${relationIds.map(() => '?').join(',')})` : '';
    return this.all(
      `SELECT v.*, u.display_name AS created_by_name
       FROM (
         SELECT v.*,
                ROW_NUMBER() OVER (
                  PARTITION BY v.record_id
                  ORDER BY v.created_at DESC, v.version_number DESC, v.id DESC
                ) AS row_number
         FROM record_version v
         JOIN catalog_record cr ON cr.id = v.record_id AND cr.kind = 'relation'
         WHERE v.workspace = ? AND v.created_at <= ? ${filter}
       ) v
       LEFT JOIN users u ON u.id = v.created_by
       WHERE v.row_number = 1
       ORDER BY v.record_id`,
      [workspace, asOf.toISOString(), ...(relationIds ?? [])],
      catalogMappers.entityVersion
    );
  }

  async updateEntityVersionKind(
    workspace: string,
    versionId: string,
    kind: EntityVersionKind,
    commitMessage: string | null
  ) {
    this.run(
      `UPDATE record_version SET kind = ?, commit_message = ? WHERE workspace = ? AND id = ?`,
      [kind, commitMessage, workspace, versionId]
    );
    return this.get(
      `SELECT v.*, u.display_name AS created_by_name
       FROM record_version v LEFT JOIN users u ON u.id = v.created_by
       WHERE v.workspace = ? AND v.id = ?`,
      [workspace, versionId],
      catalogMappers.entityVersion
    );
  }

  async listPlannedEntityChangesAsOf(
    workspace: string,
    asOf: Date,
    entityIds?: string[],
    candidateRevisionId?: string
  ) {
    if (entityIds != null && entityIds.length === 0) return [];
    const entityFilter =
      entityIds != null ? `AND m.record_id IN (${entityIds.map(() => '?').join(',')})` : '';
    return this.all(
      `SELECT m.id, c.workspace, m.record_id AS entity_id,
              c.id AS case_id, r.id AS case_revision_id, r.revision_number,
              c.project_id,
              CASE WHEN c.milestone_id IS NULL THEN c.effective_date ELSE NULL END AS target_date,
              c.milestone_id,
              COALESCE(r.message, c.description) AS commit_message,
              r.created_at, r.created_by, u.display_name AS created_by_name,
              m.proposed_state
       FROM record_change_case_record_version m
       JOIN catalog_record cr ON cr.id = m.record_id AND cr.kind = 'entity'
       JOIN entity_change_case_revision r ON r.id = m.revision_id AND r.is_active = 1
       JOIN entity_change_case c ON c.id = r.case_id
       LEFT JOIN project_milestone pm ON pm.id = c.milestone_id AND pm.workspace = c.workspace
       LEFT JOIN users u ON u.id = r.created_by
       WHERE c.workspace = ?
         AND c.purpose = 'planned_change'
         AND c.status IN ('planned', 'in_approval')
         AND r.status IN ('draft', 'submitted', 'changes_requested')
         AND r.created_at <= ?
         AND ${candidateRevisionId != null ? 'r.id = ?' : '(COALESCE(c.effective_date, pm.target_date) IS NULL OR COALESCE(c.effective_date, pm.target_date) <= ?)'}
         ${entityFilter}
       ORDER BY m.record_id, COALESCE(c.effective_date, pm.target_date) IS NULL DESC,
                COALESCE(c.effective_date, pm.target_date) ASC, r.created_at ASC,
                r.revision_number ASC, c.id ASC, m.id ASC`,
      [
        workspace,
        asOf.toISOString(),
        candidateRevisionId ?? asOf.toISOString().slice(0, 10),
        ...(entityIds ?? [])
      ],
      catalogMappers.plannedEntityChange
    );
  }

  async listPlannedRelationChangesAsOf(
    workspace: string,
    asOf: Date,
    relationIds?: string[],
    candidateRevisionId?: string
  ) {
    if (relationIds != null && relationIds.length === 0) return [];
    const relationFilter =
      relationIds != null ? `AND m.record_id IN (${relationIds.map(() => '?').join(',')})` : '';
    return this.all(
      `SELECT m.id, c.workspace, m.record_id AS entity_id,
              c.id AS case_id, r.id AS case_revision_id, r.revision_number,
              c.project_id,
              CASE WHEN c.milestone_id IS NULL THEN c.effective_date ELSE NULL END AS target_date,
              c.milestone_id,
              COALESCE(r.message, c.description) AS commit_message,
              r.created_at, r.created_by, u.display_name AS created_by_name,
              m.proposed_state
       FROM record_change_case_record_version m
       JOIN catalog_record cr ON cr.id = m.record_id AND cr.kind = 'relation'
       JOIN entity_change_case_revision r ON r.id = m.revision_id AND r.is_active = 1
       JOIN entity_change_case c ON c.id = r.case_id
       LEFT JOIN project_milestone pm ON pm.id = c.milestone_id AND pm.workspace = c.workspace
       LEFT JOIN users u ON u.id = r.created_by
       WHERE c.workspace = ?
         AND c.purpose = 'planned_change'
         AND c.status IN ('planned', 'in_approval')
         AND r.status IN ('draft', 'submitted', 'changes_requested')
         AND r.created_at <= ?
         AND ${candidateRevisionId != null ? 'r.id = ?' : '(COALESCE(c.effective_date, pm.target_date) IS NULL OR COALESCE(c.effective_date, pm.target_date) <= ?)'}
         ${relationFilter}
       ORDER BY m.record_id, COALESCE(c.effective_date, pm.target_date) IS NULL DESC,
                COALESCE(c.effective_date, pm.target_date) ASC, r.created_at ASC,
                r.revision_number ASC, c.id ASC, m.id ASC`,
      [
        workspace,
        asOf.toISOString(),
        candidateRevisionId ?? asOf.toISOString().slice(0, 10),
        ...(relationIds ?? [])
      ],
      catalogMappers.plannedEntityChange
    );
  }

  async listEntityIdsWithVersionHistory(workspace: string, entityIds?: string[]) {
    if (entityIds != null && entityIds.length === 0) return [];
    // Only 'autosave'/'saved_version'/'deleted' count as "own history" checkpoints — a
    // 'future_update' snapshot alone doesn't give us any real baseline state to reconstruct
    // from, so it must not suppress the live-state fallback.
    const entityFilter =
      entityIds != null ? `AND v.record_id IN (${entityIds.map(() => '?').join(',')})` : '';
    return this.all(
      `SELECT DISTINCT v.record_id
       FROM record_version v
       JOIN catalog_record cr ON cr.id = v.record_id AND cr.kind = 'entity'
       WHERE v.workspace = ? ${entityFilter}`,
      [workspace, ...(entityIds ?? [])],
      (row: Record<string, unknown>) => String(row['record_id'])
    );
  }

  async listTimelineMarkers(workspace: string, scope: TimelineMarkerScope) {
    return this.all(
      `WITH visible_entities AS (SELECT value AS id FROM json_each(?)),
            visible_records AS (
              SELECT id FROM visible_entities
              UNION ALL SELECT value FROM json_each(?)
            )
       SELECT date, type, COUNT(*) AS count FROM (
         SELECT substr(v.created_at, 1, 10) AS date, 'saved_version' AS type
         FROM record_version v
         WHERE v.workspace = ? AND v.kind = 'saved_version'
           AND v.record_id IN (SELECT id FROM visible_entities)
         UNION ALL
         SELECT COALESCE(
                  CASE c.status WHEN 'applied' THEN substr(c.closed_at, 1, 10) END,
                  c.effective_date,
                  m.target_date
                ) AS date,
                CASE c.status WHEN 'planned' THEN 'future_update' ELSE 'applied' END AS type
         FROM entity_change_case c
         LEFT JOIN project_milestone m ON m.id = c.milestone_id AND m.workspace = c.workspace
         WHERE c.workspace = ? AND c.purpose = 'planned_change'
           AND c.status IN ('planned', 'applied')
           AND (c.project_id IS NULL OR c.project_id IN (SELECT value FROM json_each(?)))
           AND EXISTS (
             SELECT 1 FROM entity_change_case_revision r
             JOIN record_change_case_record_version member
               ON member.revision_id = r.id AND member.workspace = r.workspace
             WHERE r.workspace = c.workspace AND r.case_id = c.id
               AND r.revision_number = (
                 SELECT MAX(latest.revision_number) FROM entity_change_case_revision latest
                 WHERE latest.workspace = c.workspace AND latest.case_id = c.id
               )
               AND member.record_id IN (SELECT id FROM visible_records)
           )
       ) markers
       WHERE date IS NOT NULL
       GROUP BY date, type
       ORDER BY date, type`,
      [
        JSON.stringify(scope.entityIds),
        JSON.stringify(scope.relationIds),
        workspace,
        workspace,
        JSON.stringify(scope.projectIds)
      ],
      (row: Record<string, unknown>): TimelineMarkerDbResult => ({
        date: String(row['date']),
        type: row['type'] as TimelineMarkerDbResult['type'],
        count: Number(row['count'])
      })
    );
  }

  async pruneAutosaveVersions(workspace: string, entityId: string, keepCount: number) {
    this.run(
      `DELETE FROM record_version
       WHERE workspace = ? AND record_id = ? AND kind = 'autosave'
         AND NOT EXISTS (
           SELECT 1 FROM architecture_baseline_record br
           WHERE br.workspace = record_version.workspace
             AND br.record_version_id = record_version.id
         )
         AND id NOT IN (
           SELECT id FROM record_version
           WHERE workspace = ? AND record_id = ? AND kind = 'autosave'
           ORDER BY created_at DESC
           LIMIT ?
         )`,
      [workspace, entityId, workspace, entityId, keepCount]
    );
  }

  async reassignSnapshotsFromMilestone(
    workspace: string,
    milestoneId: string,
    backfillTargetDate: string | null
  ) {
    this.run(
      'UPDATE entity_change_case SET milestone_id = NULL, effective_date = ? WHERE workspace = ? AND milestone_id = ?',
      [backfillTargetDate, workspace, milestoneId]
    );
  }

  async updateChangeCaseEffectiveDateForMilestone(
    workspace: string,
    milestoneId: string,
    effectiveDate: string | null
  ) {
    this.run(
      'UPDATE entity_change_case SET effective_date = ? WHERE workspace = ? AND milestone_id = ?',
      [effectiveDate, workspace, milestoneId]
    );
  }

  async getEntityVersionById(workspace: string, id: string) {
    return this.get(
      `SELECT v.*, u.display_name AS created_by_name FROM record_version v LEFT JOIN users u ON u.id = v.created_by WHERE v.workspace = ? AND v.id = ?`,
      [workspace, id],
      catalogMappers.entityVersion
    );
  }
}
