import type {
  CatalogDatabase,
  CatalogRecordMergeDbCreate,
  CatalogRecordMergeDbResult,
  CatalogRecordMergeIdentifier,
  EntityGrantDbCretae,
  EntityDbCreate,
  EntityListDbFilters,
  EntityListDbPagination,
  EntityDbUpdate,
  WorkspaceEnumDbCreate,
  WorkspaceEnumDbUpdate,
  SharedFieldGroupDbCreate,
  SharedFieldGroupDbUpdate,
  SchemaDbCreate,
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
  pickDerivedKeys,
  resolveEntityListPagination,
  type DerivedFieldsWriteOptions
} from './catalogDatabase';
import { compileEntityViewPermissionScope } from './entityPermissionScope';
import { DatabaseError } from '../../../db/database';
import {
  normalizePostgresError,
  PostgresDatabaseBase,
  type PostgresQueryClient,
  withPostgresTransaction
} from '../../../db/postgresBase';
import { mapDatabaseRows, parseDatabaseJson, type DatabaseRow } from '../../../db/rowMappers';
import {
  catalogReferenceFieldIds,
  catalogReferenceKey,
  refreshPostgresCatalogReferences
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

export class PostgresCatalogDatabase extends PostgresDatabaseBase implements CatalogDatabase {
  private async writeReferenceSource<T>(
    workspace: string,
    entityId: string,
    nextSchemaId: string | undefined,
    write: (sql: PostgresQueryClient) => Promise<T>
  ) {
    return await withPostgresTransaction(this.sql, async sql => {
      const current = await sql<{ schema_id: string }[]>`
        SELECT schema_id FROM catalog_record
        WHERE workspace = ${workspace} AND id = ${entityId} AND kind = 'entity'
        FOR NO KEY UPDATE
      `;
      const schemaIds = current.map(row => row.schema_id);
      if (nextSchemaId !== undefined) schemaIds.push(nextSchemaId);
      // A schema rebuild reads source rows without locking them. Hold a shared schema lock
      // before writing the record and keep it through the index refresh.
      if (schemaIds.length > 0) {
        await sql`SELECT id FROM entity_schema WHERE workspace = ${workspace}
          AND id IN ${sql(schemaIds)} ORDER BY id FOR SHARE`;
      }
      const result = await write(sql);
      await refreshPostgresCatalogReferences(sql, { workspace, entityId });
      return result;
    });
  }

  async resolveWorkspaceSlug(slug: string) {
    const [row] = await this.sql<{ id: string }[]>`
      SELECT id FROM workspace WHERE url_slug = ${slug}
    `;
    return row?.id ?? null;
  }

  async listSchemas(workspace: string) {
    const rows = await this.sql<DatabaseRow[]>`
      SELECT * FROM entity_schema WHERE workspace = ${workspace} ORDER BY name
    `;
    return mapDatabaseRows(rows, catalogMappers.schema);
  }

  async getSchema(workspace: string, id: string) {
    const [row] = await this.sql<DatabaseRow[]>`
      SELECT * FROM entity_schema WHERE workspace = ${workspace} AND id = ${id}
    `;
    return row ? catalogMappers.schema(row) : null;
  }

  async getSchemaByKeyPrefix(prefix: string) {
    const [row] = await this.sql<DatabaseRow[]>`
      SELECT * FROM entity_schema WHERE key_prefix = ${prefix}
    `;
    return row ? catalogMappers.schema(row) : null;
  }

  async createSchema(input: SchemaDbCreate) {
    try {
      const rows = (await this.sql`
        INSERT INTO entity_schema (id, workspace, name, category_id, description, fields, templates, groups, shared_field_group_links, validation_rules, detail_layout, color, icon, default_owner, key_prefix, created_at, updated_at)
        VALUES (${input.id}, ${input.workspace}, ${input.name}, ${input.category_id ?? null}, ${input.description}, ${this.json(input.fields)}, ${this.json(input.templates ?? [])}, ${this.json(input.groups ?? [])}, ${this.json(input.shared_field_group_links ?? [])}, ${this.json(input.validation_rules ?? [])}, ${input.detail_layout ? this.json(input.detail_layout) : null}, ${input.color}, ${input.icon}, ${input.default_owner}, ${input.key_prefix}, ${input.created_at}, ${input.updated_at})
        RETURNING *
      `) as DatabaseRow[];
      const [row] = rows;
      return catalogMappers.schema(row!);
    } catch (error) {
      return normalizePostgresError(error);
    }
  }

  async updateSchema(workspace: string, id: string, input: SchemaDbUpdate) {
    try {
      return await withPostgresTransaction(this.sql, async sql => {
        const [previous] = await sql`
          SELECT fields FROM entity_schema WHERE workspace = ${workspace} AND id = ${id}
          FOR NO KEY UPDATE
        `;
        if (!previous) return null;
        const rows = (await sql`
        UPDATE entity_schema
        SET name = ${input.name},
            category_id = CASE
              WHEN ${input.category_id === undefined} THEN category_id
              ELSE ${input.category_id ?? null}
            END,
            description = ${input.description},
            fields = ${this.json(input.fields)},
            templates = ${this.json(input.templates ?? [])},
            groups = ${this.json(input.groups ?? [])},
            shared_field_group_links = ${this.json(input.shared_field_group_links ?? [])},
            validation_rules = ${this.json(input.validation_rules ?? [])},
            detail_layout = ${input.detail_layout ? this.json(input.detail_layout) : null},
            color = ${input.color},
            icon = ${input.icon},
            default_owner = ${input.default_owner},
            key_prefix = ${input.key_prefix},
            version = COALESCE(${input.version ?? null}::integer, version),
            updated_at = ${input.updated_at}
        WHERE workspace = ${workspace} AND id = ${id}
        RETURNING *
      `) as DatabaseRow[];
        const [row] = rows;
        if (!row) return null;
        const updated = catalogMappers.schema(row);
        const oldFields = catalogReferenceFieldIds(
          parseDatabaseJson(previous.fields, [], 'entity_schema.fields')
        );
        if (
          JSON.stringify(oldFields) !== JSON.stringify(catalogReferenceFieldIds(updated.fields))
        ) {
          await refreshPostgresCatalogReferences(sql, { workspace, schemaId: id });
        }
        return updated;
      });
    } catch (error) {
      return normalizePostgresError(error);
    }
  }

  async deleteSchema(workspace: string, id: string) {
    try {
      const [row] = await this.sql<DatabaseRow[]>`
        DELETE FROM entity_schema
        WHERE workspace = ${workspace} AND id = ${id}
        RETURNING *
      `;
      return row ? catalogMappers.schema(row) : null;
    } catch (error) {
      return normalizePostgresError(error);
    }
  }

  async listSchemaVersions(workspace: string, schemaId: string) {
    const rows = await this.sql<DatabaseRow[]>`
      SELECT * FROM entity_schema_version
      WHERE workspace = ${workspace} AND schema_id = ${schemaId}
      ORDER BY version DESC
    `;
    return mapDatabaseRows(rows, catalogMappers.schemaVersion);
  }

  async createSchemaVersion(input: SchemaVersionDbCreate) {
    const [row] = (await this.sql`
      INSERT INTO entity_schema_version
        (id, workspace, schema_id, version, name, category, description, fields, templates, groups, shared_field_group_links, validation_rules, color, icon, change_summary, publication_id, created_by, created_at)
      VALUES
        (${input.id}, ${input.workspace}, ${input.schema_id}, ${input.version}, ${input.name}, ${input.category ?? null}, ${input.description}, ${this.json(input.fields)}, ${this.json(input.templates)}, ${this.json(input.groups)}, ${this.json(input.shared_field_group_links ?? [])}, ${this.json(input.validation_rules ?? [])}, ${input.color}, ${input.icon}, ${this.json(input.change_summary)}, ${input.publication_id ?? null}, ${input.created_by}, ${input.created_at})
      RETURNING *
    `) as DatabaseRow[];
    return catalogMappers.schemaVersion(row!);
  }

  async renameEntityDataField(
    workspace: string,
    schemaId: string,
    oldFieldId: string,
    newFieldId: string
  ) {
    return await withPostgresTransaction(this.sql, async sql => {
      await sql`SELECT id FROM entity_schema WHERE workspace = ${workspace} AND id = ${schemaId}
        FOR NO KEY UPDATE`;
      const rows = (await sql`
      UPDATE catalog_record
      SET data = (data - ${oldFieldId}::text)
        || jsonb_build_object(${newFieldId}::text, data -> ${oldFieldId}::text)
      WHERE kind = 'entity' AND workspace = ${workspace} AND schema_id = ${schemaId} AND data ? ${oldFieldId}::text
      RETURNING id
    `) as DatabaseRow[];
      if (rows.length > 0) await refreshPostgresCatalogReferences(sql, { workspace, schemaId });
      return rows.length;
    });
  }

  async removeEntityDataField(workspace: string, schemaId: string, fieldId: string) {
    return await withPostgresTransaction(this.sql, async sql => {
      await sql`SELECT id FROM entity_schema WHERE workspace = ${workspace} AND id = ${schemaId}
        FOR NO KEY UPDATE`;
      const rows = (await sql`
      UPDATE catalog_record
      SET data = data - ${fieldId}::text
      WHERE kind = 'entity' AND workspace = ${workspace} AND schema_id = ${schemaId} AND data ? ${fieldId}::text
      RETURNING id
    `) as DatabaseRow[];
      if (rows.length > 0) await refreshPostgresCatalogReferences(sql, { workspace, schemaId });
      return rows.length;
    });
  }

  async listEnums(workspace: string) {
    const rows = await this.sql<DatabaseRow[]>`
      SELECT * FROM workspace_enum WHERE workspace = ${workspace} ORDER BY sort_order, name
    `;
    return mapDatabaseRows(rows, catalogMappers.workspaceEnum);
  }

  async getEnum(workspace: string, id: string) {
    const [row] = await this.sql<DatabaseRow[]>`
      SELECT * FROM workspace_enum WHERE workspace = ${workspace} AND id = ${id}
    `;
    return row ? catalogMappers.workspaceEnum(row) : null;
  }

  async createEnum(input: WorkspaceEnumDbCreate) {
    try {
      const [row] = await this.sql<DatabaseRow[]>`
        INSERT INTO workspace_enum (id, workspace, name, category_id, options, sort_order, created_at, updated_at)
        VALUES (${input.id}, ${input.workspace}, ${input.name}, ${input.category_id ?? null}, ${this.json(input.options)}, ${input.sort_order}, ${input.created_at}, ${input.updated_at})
        RETURNING *
      `;
      return catalogMappers.workspaceEnum(row!);
    } catch (error) {
      return normalizePostgresError(error);
    }
  }

  async updateEnum(workspace: string, id: string, input: WorkspaceEnumDbUpdate) {
    try {
      const [row] = await this.sql<DatabaseRow[]>`
        UPDATE workspace_enum
        SET name = ${input.name},
            category_id = ${input.category_id ?? null},
            options = ${this.json(input.options)},
            sort_order = ${input.sort_order},
            updated_at = ${input.updated_at}
        WHERE workspace = ${workspace} AND id = ${id}
        RETURNING *
      `;
      return row ? catalogMappers.workspaceEnum(row) : null;
    } catch (error) {
      return normalizePostgresError(error);
    }
  }

  async deleteEnum(workspace: string, id: string) {
    try {
      const [row] = await this.sql<DatabaseRow[]>`
        DELETE FROM workspace_enum
        WHERE workspace = ${workspace} AND id = ${id}
        RETURNING *
      `;
      return row ? catalogMappers.workspaceEnum(row) : null;
    } catch (error) {
      return normalizePostgresError(error);
    }
  }

  async listSharedFieldGroups(workspace: string) {
    const rows = await this.sql<DatabaseRow[]>`
      SELECT * FROM workspace_field_group WHERE workspace = ${workspace} ORDER BY sort_order, name
    `;
    return mapDatabaseRows(rows, catalogMappers.sharedFieldGroup);
  }

  async getSharedFieldGroup(workspace: string, id: string) {
    const [row] = await this.sql<DatabaseRow[]>`
      SELECT * FROM workspace_field_group WHERE workspace = ${workspace} AND id = ${id}
    `;
    return row ? catalogMappers.sharedFieldGroup(row) : null;
  }

  async createSharedFieldGroup(input: SharedFieldGroupDbCreate) {
    try {
      const [row] = await this.sql<DatabaseRow[]>`
        INSERT INTO workspace_field_group (id, workspace, name, category_id, description, fields, sort_order, created_at, updated_at)
        VALUES (${input.id}, ${input.workspace}, ${input.name}, ${input.category_id ?? null}, ${input.description}, ${this.json(input.fields)}, ${input.sort_order}, ${input.created_at}, ${input.updated_at})
        RETURNING *
      `;
      return catalogMappers.sharedFieldGroup(row!);
    } catch (error) {
      return normalizePostgresError(error);
    }
  }

  async updateSharedFieldGroup(workspace: string, id: string, input: SharedFieldGroupDbUpdate) {
    try {
      const [row] = await this.sql<DatabaseRow[]>`
        UPDATE workspace_field_group
        SET name = ${input.name}, category_id = ${input.category_id ?? null}, description = ${input.description}, fields = ${this.json(input.fields)}, sort_order = ${input.sort_order}, updated_at = ${input.updated_at}
        WHERE workspace = ${workspace} AND id = ${id}
        RETURNING *
      `;
      return row ? catalogMappers.sharedFieldGroup(row) : null;
    } catch (error) {
      return normalizePostgresError(error);
    }
  }

  async deleteSharedFieldGroup(workspace: string, id: string) {
    try {
      const [row] = await this.sql<DatabaseRow[]>`
        DELETE FROM workspace_field_group WHERE workspace = ${workspace} AND id = ${id}
        RETURNING *
      `;
      return row ? catalogMappers.sharedFieldGroup(row) : null;
    } catch (error) {
      return normalizePostgresError(error);
    }
  }

  async listCategories(workspace: string) {
    const rows = await this.sql<DatabaseRow[]>`
      SELECT * FROM workspace_category WHERE workspace = ${workspace} ORDER BY name
    `;
    return mapDatabaseRows(rows, catalogMappers.category);
  }

  async getCategory(workspace: string, id: string) {
    const [row] = await this.sql<DatabaseRow[]>`
      SELECT * FROM workspace_category WHERE workspace = ${workspace} AND id = ${id}
    `;
    return row ? catalogMappers.category(row) : null;
  }

  async getCategoryByName(workspace: string, name: string) {
    const [row] = await this.sql<DatabaseRow[]>`
      SELECT * FROM workspace_category WHERE workspace = ${workspace} AND LOWER(name) = LOWER(${name})
    `;
    return row ? catalogMappers.category(row) : null;
  }

  async createCategory(input: CategoryDbCreate) {
    try {
      const [row] = await this.sql<DatabaseRow[]>`
        INSERT INTO workspace_category (id, workspace, name, created_at, updated_at)
        VALUES (${input.id}, ${input.workspace}, ${input.name}, ${input.created_at}, ${input.updated_at})
        RETURNING *
      `;
      return catalogMappers.category(row!);
    } catch (error) {
      return normalizePostgresError(error);
    }
  }

  async updateCategory(workspace: string, id: string, input: CategoryDbUpdate) {
    try {
      const [row] = await this.sql<DatabaseRow[]>`
        UPDATE workspace_category
        SET name = ${input.name}, updated_at = ${input.updated_at}
        WHERE workspace = ${workspace} AND id = ${id}
        RETURNING *
      `;
      return row ? catalogMappers.category(row) : null;
    } catch (error) {
      return normalizePostgresError(error);
    }
  }

  async deleteCategory(workspace: string, id: string) {
    try {
      const [row] = await this.sql<DatabaseRow[]>`
        DELETE FROM workspace_category WHERE workspace = ${workspace} AND id = ${id}
        RETURNING *
      `;
      return row ? catalogMappers.category(row) : null;
    } catch (error) {
      return normalizePostgresError(error);
    }
  }

  async countCategoryUsage(workspace: string, id: string) {
    const [row] = await this.sql<{ count: string }[]>`
      SELECT (
        (SELECT COUNT(*) FROM entity_schema WHERE workspace = ${workspace} AND category_id = ${id}) +
        (SELECT COUNT(*) FROM relation_schema WHERE workspace = ${workspace} AND category_id = ${id}) +
        (SELECT COUNT(*) FROM workspace_enum WHERE workspace = ${workspace} AND category_id = ${id}) +
        (SELECT COUNT(*) FROM workspace_field_group WHERE workspace = ${workspace} AND category_id = ${id})
      ) AS count
    `;
    return Number(row?.count ?? 0);
  }

  async listEntitySlugs(workspace: string, schemaId: string, namespace: string) {
    const rows = (await this.sql`
      SELECT slug FROM catalog_record
      WHERE workspace = ${workspace} AND schema_id = ${schemaId} AND namespace = ${namespace}
    `) as DatabaseRow[];
    return rows.map(row => String(row['slug']));
  }

  async listEntities(workspace: string) {
    const rows = await this.sql.unsafe<DatabaseRow[]>(
      `${ENTITY_SELECT_SQL} WHERE e.workspace = $1 AND e.deleted_at IS NULL ORDER BY e.name, e.id`,
      [workspace]
    );
    return mapDatabaseRows(rows, catalogMappers.enrichedEntity);
  }

  async listEntitiesByIds(workspace: string, ids: string[]) {
    // PostgreSQL accepts alternate UUID spellings, but this lookup matches exact internal IDs.
    const canonicalIds = [
      ...new Set(ids.filter(id => isUuidLike(id) && id === id.toLowerCase()))
    ];

    // Chunked to keep each statement small and well under PostgreSQL's bind-parameter limit.
    const ENTITY_ID_LOOKUP_CHUNK_SIZE = 500;
    const results: EntityDbResult[] = [];
    for (let offset = 0; offset < canonicalIds.length; offset += ENTITY_ID_LOOKUP_CHUNK_SIZE) {
      const chunk = canonicalIds.slice(offset, offset + ENTITY_ID_LOOKUP_CHUNK_SIZE);
      const placeholders = chunk.map((_, index) => `$${index + 2}`).join(', ');
      const rows = await this.sql.unsafe<DatabaseRow[]>(
        `${ENTITY_SELECT_SQL}
         WHERE e.workspace = $1 AND e.deleted_at IS NULL AND e.id IN (${placeholders})`,
        [workspace, ...chunk]
      );
      results.push(...mapDatabaseRows(rows, catalogMappers.enrichedEntity));
    }
    return results;
  }

  async runCompiledEntityQuery(sql: string, params: unknown[]) {
    const rows = await this.sql.unsafe<DatabaseRow[]>(
      sql,
      params as Parameters<typeof this.sql.unsafe>[1]
    );
    return mapDatabaseRows(rows, catalogMappers.entityQuery);
  }

  async runCompiledEntityCountQuery(sql: string, params: unknown[]) {
    const [row] = await this.sql.unsafe<{ count: string }[]>(
      sql,
      params as Parameters<typeof this.sql.unsafe>[1]
    );
    return Number(row?.count ?? 0);
  }

  async listEntitiesPaginated(
    workspace: string,
    filters?: EntityListDbFilters,
    pagination?: EntityListDbPagination
  ) {
    const { limit, offset } = resolveEntityListPagination(pagination);
    const whereParts: string[] = ['e.workspace = $1 AND e.deleted_at IS NULL'];
    const params: unknown[] = [workspace];
    const addParam = (v: unknown) => {
      params.push(v);
      return `$${params.length}`;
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
        `e.name ILIKE ${addParam(pat)}`,
        `e.slug ILIKE ${addParam(pat)}`,
        `e.description ILIKE ${addParam(pat)}`
      ];
      for (const [fieldId, kind] of filters.customFieldKinds ?? []) {
        // Durations are not free-text searchable (the stored value is an amount and a unit).
        if (kind === 'duration' || kind === 'duration-array') continue;
        const col =
          kind === 'currency'
            ? `(e.data->'${fieldId}'->>'amount')`
            : kind === 'scalar'
              ? `(e.data->>'${fieldId}')`
              : `(e.data->'${fieldId}')`;
        const clause = buildConditionClause(
          col,
          { fieldId, op: 'contains', value: filters.q.trim() },
          addParam,
          'postgres',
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
          kind === 'scalar'
            ? `(e.data->>'${cond.fieldId}')`
            : kind === 'currency'
              ? `(e.data->'${cond.fieldId}'->>'amount')`
              : kind === 'duration'
                ? createEntityQueryDialectAdapter('postgres').durationDays('e.data', cond.fieldId)
                : `(e.data->'${cond.fieldId}')`;
      }
      if (!col) continue;
      const clause = buildConditionClause(col, cond, addParam, 'postgres', kind);
      if (clause) whereParts.push(clause);
    }

    const permissionScope = compileEntityViewPermissionScope(
      workspace,
      filters?.permissionScope ?? null,
      'postgres',
      addParam
    );
    whereParts.push(permissionScope.predicate);

    const limitParam = addParam(limit);
    const offsetParam = addParam(offset);
    const rows = await this.sql.unsafe<DatabaseRow[]>(
      `${permissionScope.cte ? `WITH RECURSIVE ${permissionScope.cte}` : ''}
       ${ENTITY_SELECT_SQL} WHERE ${whereParts.join(' AND ')}
       ORDER BY e.name, e.id
       LIMIT ${limitParam}
       OFFSET ${offsetParam}`,
      // postgres.js accepts string | number | boolean | null | Date; cast from unknown[] is safe
      // because all values we push are those types
      params as Parameters<typeof this.sql.unsafe>[1]
    );
    return mapDatabaseRows(rows, catalogMappers.enrichedEntity);
  }

  async getEntity(workspace: string, identifier: string, { forUpdate = false } = {}) {
    const direct = isUuidLike(identifier)
      ? ((await this.getEntityById(workspace, identifier, forUpdate)) ??
        (await this.getEntityByPublicId(workspace, identifier, forUpdate)))
      : await this.getEntityByPublicId(workspace, identifier, forUpdate);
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
      const canonical = await this.getEntityById(workspace, merge.canonical_record_id, forUpdate);
      if (!canonical) return null;
      return {
        ...canonical,
        redirect: { from: identifier, to: canonical.public_id }
      };
    }
    return null;
  }

  async getEntityById(workspace: string, id: string, forUpdate = false) {
    const rows = await this.sql.unsafe<DatabaseRow[]>(
      `${ENTITY_SELECT_SQL} WHERE e.workspace = $1 AND e.id = $2 AND e.deleted_at IS NULL
       ${forUpdate ? 'FOR NO KEY UPDATE OF e' : ''}`,
      [workspace, id]
    );
    return rows[0] ? catalogMappers.enrichedEntity(rows[0]) : null;
  }

  private async getEntityByPublicId(workspace: string, publicId: string, forUpdate: boolean) {
    const rows = await this.sql.unsafe<DatabaseRow[]>(
      `${ENTITY_SELECT_SQL} WHERE e.public_id = $1 AND e.workspace = $2 AND e.deleted_at IS NULL
       ${forUpdate ? 'FOR NO KEY UPDATE OF e' : ''}`,
      [publicId, workspace]
    );
    return rows[0] ? catalogMappers.enrichedEntity(rows[0]) : null;
  }

  async listIncomingReferenceCandidates(workspace: string, targetIdentifiers: string[]) {
    const keys = [...new Set(targetIdentifiers.map(catalogReferenceKey))];
    if (keys.length === 0) return [];
    return await this.sql<{ sourceId: string; fieldId: string }[]>`
      SELECT DISTINCT source_record_id AS "sourceId", field_id AS "fieldId"
      FROM catalog_record_reference
      WHERE workspace = ${workspace} AND target_key = ANY(${keys}::text[])
    `;
  }

  async listRetiredEntityIdentifiers(workspace: string, canonicalId: string) {
    const rows = await this.sql<{ id: string; public_id: string | null }[]>`
      WITH RECURSIVE aliases(id, public_id) AS (
        SELECT merged_record_id, merged_public_id FROM catalog_record_merge
        WHERE workspace = ${workspace} AND canonical_record_id = ${canonicalId}
        UNION
        SELECT m.merged_record_id, m.merged_public_id FROM aliases a
        JOIN catalog_record_merge m ON m.workspace = ${workspace} AND m.canonical_record_id = a.id
      )
      SELECT id, public_id FROM aliases
    `;
    return rows.flatMap(row => (row.public_id == null ? [row.id] : [row.id, row.public_id]));
  }

  private async getCatalogRecordMergeById(workspace: string, id: string) {
    const [row] = await this.sql<DatabaseRow[]>`
      SELECT * FROM catalog_record_merge
      WHERE workspace = ${workspace} AND merged_record_id = ${id}
    `;
    return row ? catalogMappers.catalogRecordMerge(row) : null;
  }

  private async getCatalogRecordMergeByPublicId(workspace: string, publicId: string) {
    const [row] = await this.sql<DatabaseRow[]>`
      SELECT * FROM catalog_record_merge
      WHERE workspace = ${workspace} AND merged_public_id = ${publicId}
    `;
    return row ? catalogMappers.catalogRecordMerge(row) : null;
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

    try {
      await this.sql`
        INSERT INTO catalog_record_merge
          (merged_record_id, workspace, canonical_record_id, merged_public_id, merged_slug,
           merged_namespace, merged_schema_id, merged_at, merged_by, merge_id)
        VALUES
          (${input.merged_record_id}, ${input.workspace}, ${canonical.id}, ${input.merged_public_id},
           ${input.merged_slug}, ${input.merged_namespace}, ${input.merged_schema_id},
           ${input.merged_at}, ${input.merged_by}, ${input.merge_id})
      `;
      return (await this.getCatalogRecordMergeById(input.workspace, input.merged_record_id))!;
    } catch (error) {
      return normalizePostgresError(error);
    }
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
    try {
      const result = await this.sql`
        UPDATE catalog_record_merge
        SET canonical_record_id = ${canonical.id}
        WHERE workspace = ${workspace} AND canonical_record_id = ${fromCanonicalRecordId}
      `;
      return result.count;
    } catch (error) {
      return normalizePostgresError(error);
    }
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
    try {
      await this.writeReferenceSource(
        input.workspace,
        input.id,
        input.schema_id,
        async sql =>
          await sql`
        INSERT INTO catalog_record (id, workspace, kind, public_id, slug, namespace, name, description, owner, lifecycle, target_lifecycle, target_lifecycle_date, tags, links, schema_id, data, generated_metadata, project_id, version, approval_policy_override, completeness, created_at, updated_at)
        VALUES (
          ${input.id},
          ${input.workspace},
          'entity',
          ${input.public_id},
          ${input.slug},
          ${input.namespace},
          ${input.name},
          ${input.description},
          ${input.owner},
          ${input.lifecycle},
          ${input.target_lifecycle},
          ${input.target_lifecycle_date},
          ${this.json(input.tags)},
          ${this.json(input.links)},
          ${input.schema_id},
          ${this.json(input.data)},
          ${this.json(input.generated_metadata ?? {})},
          ${input.project_id},
          ${input.version ?? 1},
          ${input.approval_policy_override ?? null},
          ${input.completeness},
          ${input.created_at},
          ${input.updated_at}
        )
      `
      );
      return (await this.getEntity(input.workspace, input.id))!;
    } catch (error) {
      return normalizePostgresError(error);
    }
  }

  async updateEntity(workspace: string, id: string, input: EntityDbUpdate) {
    try {
      const result = await this.writeReferenceSource(
        workspace,
        id,
        input.schema_id,
        async sql =>
          await sql`
        UPDATE catalog_record
        SET slug = ${input.slug},
            namespace = ${input.namespace},
            name = ${input.name},
            description = ${input.description},
            owner = ${input.owner},
            lifecycle = ${input.lifecycle},
            target_lifecycle = ${input.target_lifecycle},
            target_lifecycle_date = ${input.target_lifecycle_date},
            tags = ${this.json(input.tags)},
            links = ${this.json(input.links)},
            schema_id = ${input.schema_id},
            data = ${this.json(input.data)},
            generated_metadata = COALESCE(${input.generated_metadata !== undefined ? this.json(input.generated_metadata) : null}::jsonb, generated_metadata),
            project_id = ${input.project_id},
            version = version + 1,
            approval_policy_override = COALESCE(${input.approval_policy_override ?? null}, approval_policy_override),
            completeness = ${input.completeness},
            updated_at = ${input.updated_at}
        WHERE workspace = ${workspace} AND id = ${id} AND kind = 'entity'
      `
      );
      if (result.count === 0) return null;
      return await this.getEntity(workspace, id);
    } catch (error) {
      return normalizePostgresError(error);
    }
  }

  async updateEntityIfVersion(
    workspace: string,
    id: string,
    input: EntityDbUpdate,
    expectedVersion: number
  ) {
    try {
      const result = await this.writeReferenceSource(
        workspace,
        id,
        input.schema_id,
        async sql =>
          await sql`
        UPDATE catalog_record
        SET slug = ${input.slug},
            namespace = ${input.namespace},
            name = ${input.name},
            description = ${input.description},
            owner = ${input.owner},
            lifecycle = ${input.lifecycle},
            target_lifecycle = ${input.target_lifecycle},
            target_lifecycle_date = ${input.target_lifecycle_date},
            tags = ${this.json(input.tags)},
            links = ${this.json(input.links)},
            schema_id = ${input.schema_id},
            data = ${this.json(input.data)},
            generated_metadata = COALESCE(${input.generated_metadata !== undefined ? this.json(input.generated_metadata) : null}::jsonb, generated_metadata),
            project_id = ${input.project_id},
            version = version + 1,
            approval_policy_override = COALESCE(${input.approval_policy_override ?? null}, approval_policy_override),
            completeness = ${input.completeness},
            updated_at = ${input.updated_at}
        WHERE workspace = ${workspace} AND id = ${id} AND kind = 'entity' AND version = ${expectedVersion}
      `
      );
      if (result.count === 0) return null;
      return await this.getEntity(workspace, id);
    } catch (error) {
      return normalizePostgresError(error);
    }
  }

  async setEntityApprovalPolicyOverride(
    workspace: string,
    id: string,
    override: 'required' | 'disabled' | null
  ) {
    try {
      const result = await this.sql`
        UPDATE catalog_record
        SET approval_policy_override = ${override}, version = version + 1, updated_at = NOW()
        WHERE workspace = ${workspace} AND id = ${id} AND kind = 'entity'
      `;
      return result.count === 0 ? null : await this.getEntity(workspace, id);
    } catch (error) {
      return normalizePostgresError(error);
    }
  }

  // System-maintained recompute only (schema requirementLevel changes, backfill/scan jobs) — does
  // not bump `version` or `updated_at`, since it isn't a user edit and must not trip optimistic
  // concurrency checks on a concurrent user update, or create a new entity_version snapshot.
  async updateEntityCompleteness(workspace: string, id: string, completeness: number) {
    await this.sql`
      UPDATE catalog_record
      SET completeness = ${completeness}
      WHERE workspace = ${workspace} AND id = ${id} AND kind = 'entity' AND completeness != ${completeness}
    `;
  }

  async updateEntityDerivedFields(
    workspace: string,
    id: string,
    data: Record<string, unknown>,
    options?: DerivedFieldsWriteOptions
  ) {
    const version = options?.expectedVersion ?? null;
    const keys = options?.derivedKeys ?? null;
    const patch = keys ? pickDerivedKeys(data, keys) : data;
    const result = await this.writeReferenceSource(
      workspace,
      id,
      undefined,
      async sql =>
        await sql`
      UPDATE catalog_record
      SET data = CASE WHEN ${keys !== null}::boolean
        THEN (data - ${keys ?? []}::text[]) || ${this.json(patch)}::jsonb
        ELSE ${this.json(patch)}::jsonb END
      WHERE workspace = ${workspace} AND id = ${id} AND kind = 'entity'
        AND (${version}::int IS NULL OR (deleted_at IS NULL AND version = ${version}::int))
    `
    );
    return result.count > 0;
  }

  // System-maintained attestation stamp — does not bump `version` or `updated_at`, since
  // confirming existing data isn't itself an edit and must not trip optimistic concurrency
  // checks on a concurrent user update, or create a new entity_version snapshot.
  async touchEntityAttestation(workspace: string, id: string, attestedAt: Date) {
    await this.sql`
      UPDATE catalog_record
      SET last_attested_at = ${attestedAt.toISOString()}
      WHERE workspace = ${workspace} AND id = ${id} AND kind = 'entity'
    `;
  }

  async deleteEntity(workspace: string, id: string) {
    try {
      const row = await this.getEntity(workspace, id);
      if (!row) return null;
      await this.writeReferenceSource(
        workspace,
        id,
        undefined,
        async sql =>
          await sql`
        UPDATE catalog_record
        SET deleted_at = NOW(), owner = NULL, lifecycle = NULL, target_lifecycle = NULL
        WHERE workspace = ${workspace} AND id = ${id} AND kind = 'entity'
      `
      );
      return row;
    } catch (error) {
      return normalizePostgresError(error);
    }
  }

  async listEntityGrants(workspace: string) {
    const rows = await this.sql<DatabaseRow[]>`
      SELECT * FROM entity_grant
      WHERE workspace = ${workspace}
      ORDER BY entity_id, principal_type, principal_id
    `;
    return mapDatabaseRows(rows, catalogMappers.entityGrant);
  }

  async getEntityGrants(workspace: string, entityId: string) {
    const rows = await this.sql<DatabaseRow[]>`
      SELECT * FROM entity_grant
      WHERE workspace = ${workspace} AND entity_id = ${entityId}
      ORDER BY principal_type, principal_id
    `;
    return mapDatabaseRows(rows, catalogMappers.entityGrant);
  }

  async replaceEntityGrants(workspace: string, entityId: string, grants: EntityGrantDbCretae[]) {
    try {
      await withPostgresTransaction(this.sql, async tx => {
        await tx`DELETE FROM entity_grant WHERE workspace = ${workspace} AND entity_id = ${entityId}`;
        for (const grant of grants) {
          await tx`
            INSERT INTO entity_grant (id, workspace, entity_id, principal_type, principal_id, role, applies_to, created_at)
            VALUES (${grant.id}, ${workspace}, ${entityId}, ${grant.principal_type}, ${grant.principal_id}, ${grant.role}, ${grant.applies_to}, ${grant.created_at})
          `;
        }
      });
      return await this.getEntityGrants(workspace, entityId);
    } catch (error) {
      return normalizePostgresError(error);
    }
  }

  async listPinnedEntities(userId: string, workspace: string) {
    const rows = await this.sql<DatabaseRow[]>`
      SELECT * FROM user_pinned_entity
      WHERE user_id = ${userId} AND workspace = ${workspace}
      ORDER BY created_at DESC
    `;
    return mapDatabaseRows(rows, catalogMappers.pinnedEntity);
  }

  async getPinnedEntity(userId: string, workspace: string, entityId: string) {
    const [row] = await this.sql<DatabaseRow[]>`
      SELECT * FROM user_pinned_entity
      WHERE user_id = ${userId} AND workspace = ${workspace} AND entity_id = ${entityId}
    `;
    return row ? catalogMappers.pinnedEntity(row) : null;
  }

  async createPinnedEntity(input: PinnedEntityDbCreate) {
    try {
      const [row] = await this.sql<DatabaseRow[]>`
        INSERT INTO user_pinned_entity (user_id, workspace, entity_id, created_at)
        VALUES (${input.user_id}, ${input.workspace}, ${input.entity_id}, ${input.created_at})
        ON CONFLICT (user_id, workspace, entity_id) DO UPDATE
        SET created_at = user_pinned_entity.created_at
        RETURNING *
      `;
      return catalogMappers.pinnedEntity(row!);
    } catch (error) {
      return normalizePostgresError(error);
    }
  }

  async deletePinnedEntity(userId: string, workspace: string, entityId: string) {
    try {
      const [row] = await this.sql<DatabaseRow[]>`
        DELETE FROM user_pinned_entity
        WHERE user_id = ${userId} AND workspace = ${workspace} AND entity_id = ${entityId}
        RETURNING *
      `;
      return row ? catalogMappers.pinnedEntity(row) : null;
    } catch (error) {
      return normalizePostgresError(error);
    }
  }

  async createEntityVersion(input: EntityVersionDbCreate) {
    const schemaId = input.state['schema_id'];
    let schemaVersionId = input.schema_version_id;
    if (schemaVersionId === undefined && typeof schemaId === 'string') {
      const rows = await this.sql<{ id: string }[]>`
        SELECT id FROM (
          SELECT v.id, v.created_at, v.version
          FROM entity_schema_version v
          JOIN catalog_record r
            ON r.workspace = v.workspace AND r.id = ${input.record_id} AND r.kind = 'entity'
          WHERE v.workspace = ${input.workspace}
            AND v.schema_id = ${schemaId}
            AND v.created_at <= ${input.created_at}
          UNION ALL
          SELECT v.id, v.created_at, v.version
          FROM relation_schema_version v
          JOIN catalog_record r
            ON r.workspace = v.workspace AND r.id = ${input.record_id} AND r.kind = 'relation'
          WHERE v.workspace = ${input.workspace}
            AND v.schema_id = ${schemaId}
            AND v.created_at <= ${input.created_at}
        ) versions
        ORDER BY created_at DESC, version DESC, id DESC
        LIMIT 1
      `;
      schemaVersionId = rows[0]?.id ?? null;
    }
    const [row] = (await this.sql`
      INSERT INTO record_version (id, workspace, record_id, schema_version_id, version_number, kind, commit_message, created_at, created_by, state, applied_case_revision_id)
      VALUES (${input.id}, ${input.workspace}, ${input.record_id}, ${schemaVersionId ?? null}, ${input.version_number}, ${input.kind}, ${input.commit_message}, ${input.created_at}, ${input.created_by}, ${this.json(input.state)}, ${input.applied_case_revision_id})
      RETURNING *
    `) as DatabaseRow[];
    return catalogMappers.entityVersion(row!);
  }

  async listEntityVersionsByVersionIds(workspace: string, versionIds: string[]) {
    if (versionIds.length === 0) return [];
    const rows = await this.sql<DatabaseRow[]>`
      SELECT v.*, u.display_name AS created_by_name
      FROM record_version v LEFT JOIN users u ON u.id = v.created_by
      WHERE v.workspace = ${workspace} AND v.id = ANY(${versionIds})
      ORDER BY v.record_id, v.created_at ASC, v.version_number ASC, v.id ASC
    `;
    return mapDatabaseRows(rows, catalogMappers.entityVersion);
  }

  async listEntityVersions(workspace: string, entityId: string) {
    const rows = await this.sql<DatabaseRow[]>`
      SELECT v.*, u.display_name AS created_by_name FROM record_version v
      LEFT JOIN users u ON u.id = v.created_by
      WHERE v.workspace = ${workspace} AND v.record_id = ${entityId}
      ORDER BY v.created_at DESC
    `;
    return mapDatabaseRows(rows, catalogMappers.entityVersion);
  }

  async listEntityVersionsByIds(workspace: string, entityIds: string[]) {
    if (entityIds.length === 0) return [];
    const rows = await this.sql<DatabaseRow[]>`
      SELECT v.id, v.workspace, v.record_id, v.version_number, v.kind, v.commit_message,
        v.created_at, v.created_by, v.schema_version_id, v.applied_case_revision_id,
        u.display_name AS created_by_name
      FROM record_version v LEFT JOIN users u ON u.id = v.created_by
      WHERE v.workspace = ${workspace} AND v.record_id = ANY(${entityIds})
      ORDER BY v.record_id, v.created_at DESC
    `;
    return mapDatabaseRows(rows, catalogMappers.entityVersionSummary);
  }

  async listEntityVersionsAsOf(workspace: string, asOf: Date, entityIds?: string[]) {
    if (entityIds != null && entityIds.length === 0) return [];
    const rows = await this.sql<DatabaseRow[]>`
      SELECT v.*, u.display_name AS created_by_name FROM record_version v
      JOIN catalog_record cr ON cr.id = v.record_id AND cr.kind = 'entity'
      LEFT JOIN users u ON u.id = v.created_by
      WHERE v.workspace = ${workspace} AND v.created_at <= ${asOf}
      ${entityIds != null ? this.sql`AND v.record_id = ANY(${entityIds})` : this.sql``}
      ORDER BY v.record_id, v.created_at ASC, v.version_number ASC, v.id ASC
    `;
    return mapDatabaseRows(rows, catalogMappers.entityVersion);
  }

  async listLatestRelationVersionsAsOf(workspace: string, asOf: Date, relationIds?: string[]) {
    if (relationIds != null && relationIds.length === 0) return [];
    const rows = await this.sql<DatabaseRow[]>`
      SELECT DISTINCT ON (v.record_id) v.*, u.display_name AS created_by_name
      FROM record_version v
      JOIN catalog_record cr ON cr.id = v.record_id AND cr.kind = 'relation'
      LEFT JOIN users u ON u.id = v.created_by
      WHERE v.workspace = ${workspace} AND v.created_at <= ${asOf}
      ${relationIds != null ? this.sql`AND v.record_id = ANY(${relationIds})` : this.sql``}
      ORDER BY v.record_id, v.created_at DESC, v.version_number DESC, v.id DESC
    `;
    return mapDatabaseRows(rows, catalogMappers.entityVersion);
  }

  async updateEntityVersionKind(
    workspace: string,
    versionId: string,
    kind: EntityVersionKind,
    commitMessage: string | null
  ) {
    const [row] = (await this.sql`
      UPDATE record_version SET kind = ${kind}, commit_message = ${commitMessage}
      WHERE workspace = ${workspace} AND id = ${versionId} RETURNING *
    `) as DatabaseRow[];
    return row ? catalogMappers.entityVersion(row) : null;
  }

  async getEntityVersionById(workspace: string, id: string) {
    const [row] = await this.sql<
      DatabaseRow[]
    >`SELECT v.*, u.display_name AS created_by_name FROM record_version v LEFT JOIN users u ON u.id = v.created_by WHERE v.workspace = ${workspace} AND v.id = ${id}`;
    return row ? catalogMappers.entityVersion(row) : null;
  }

  async listPlannedEntityChangesAsOf(
    workspace: string,
    asOf: Date,
    entityIds?: string[],
    candidateRevisionId?: string
  ) {
    if (entityIds != null && entityIds.length === 0) return [];
    const plannedDateFilter =
      candidateRevisionId == null
        ? this.sql`AND (
            COALESCE(c.effective_date, pm.target_date) IS NULL OR
            COALESCE(c.effective_date, pm.target_date) <= ${asOf.toISOString().slice(0, 10)}
          )`
        : this.sql`AND r.id = ${candidateRevisionId}`;
    const rows = await this.sql<DatabaseRow[]>`
      SELECT m.id, c.workspace, m.record_id AS entity_id,
             c.id AS case_id, r.id AS case_revision_id, r.revision_number,
             c.project_id,
             CASE WHEN c.milestone_id IS NULL THEN c.effective_date ELSE NULL END AS target_date,
             c.milestone_id,
             COALESCE(r.message, c.description) AS commit_message,
             r.created_at, r.created_by, u.display_name AS created_by_name,
             m.proposed_state
      FROM record_change_case_record_version m
      JOIN catalog_record cr ON cr.id = m.record_id AND cr.kind = 'entity'
      JOIN entity_change_case_revision r ON r.id = m.revision_id AND r.is_active = TRUE
      JOIN entity_change_case c ON c.id = r.case_id
      LEFT JOIN project_milestone pm ON pm.id = c.milestone_id AND pm.workspace = c.workspace
      LEFT JOIN users u ON u.id = r.created_by
      WHERE c.workspace = ${workspace}
        AND c.purpose = 'planned_change'
        AND c.status IN ('planned', 'in_approval')
        AND r.status IN ('draft', 'submitted', 'changes_requested')
        AND r.created_at <= ${asOf}
        ${plannedDateFilter}
        ${entityIds != null ? this.sql`AND m.record_id = ANY(${entityIds})` : this.sql``}
      ORDER BY m.record_id, COALESCE(c.effective_date, pm.target_date) NULLS FIRST, r.created_at ASC,
               r.revision_number ASC, c.id ASC, m.id ASC
    `;
    return mapDatabaseRows(rows, catalogMappers.plannedEntityChange);
  }

  async listPlannedRelationChangesAsOf(
    workspace: string,
    asOf: Date,
    relationIds?: string[],
    candidateRevisionId?: string
  ) {
    if (relationIds != null && relationIds.length === 0) return [];
    const plannedDateFilter =
      candidateRevisionId == null
        ? this.sql`AND (
            COALESCE(c.effective_date, pm.target_date) IS NULL OR
            COALESCE(c.effective_date, pm.target_date) <= ${asOf.toISOString().slice(0, 10)}
          )`
        : this.sql`AND r.id = ${candidateRevisionId}`;
    const rows = await this.sql<DatabaseRow[]>`
      SELECT m.id, c.workspace, m.record_id AS entity_id,
             c.id AS case_id, r.id AS case_revision_id, r.revision_number,
             c.project_id,
             CASE WHEN c.milestone_id IS NULL THEN c.effective_date ELSE NULL END AS target_date,
             c.milestone_id,
             COALESCE(r.message, c.description) AS commit_message,
             r.created_at, r.created_by, u.display_name AS created_by_name,
             m.proposed_state
      FROM record_change_case_record_version m
      JOIN catalog_record cr ON cr.id = m.record_id AND cr.kind = 'relation'
      JOIN entity_change_case_revision r ON r.id = m.revision_id AND r.is_active = TRUE
      JOIN entity_change_case c ON c.id = r.case_id
      LEFT JOIN project_milestone pm ON pm.id = c.milestone_id AND pm.workspace = c.workspace
      LEFT JOIN users u ON u.id = r.created_by
      WHERE c.workspace = ${workspace}
        AND c.purpose = 'planned_change'
        AND c.status IN ('planned', 'in_approval')
        AND r.status IN ('draft', 'submitted', 'changes_requested')
        AND r.created_at <= ${asOf}
        ${plannedDateFilter}
        ${relationIds != null ? this.sql`AND m.record_id = ANY(${relationIds})` : this.sql``}
      ORDER BY m.record_id, COALESCE(c.effective_date, pm.target_date) NULLS FIRST, r.created_at ASC,
               r.revision_number ASC, c.id ASC, m.id ASC
    `;
    return mapDatabaseRows(rows, catalogMappers.plannedEntityChange);
  }

  async listEntityIdsWithVersionHistory(workspace: string, entityIds?: string[]) {
    if (entityIds != null && entityIds.length === 0) return [];
    const rows = await this.sql<{ record_id: string }[]>`
      SELECT DISTINCT v.record_id FROM record_version v
      JOIN catalog_record cr ON cr.id = v.record_id AND cr.kind = 'entity'
      WHERE v.workspace = ${workspace}
      ${entityIds != null ? this.sql`AND v.record_id = ANY(${entityIds})` : this.sql``}
    `;
    return rows.map(row => row.record_id);
  }

  async listTimelineMarkers(workspace: string, scope: TimelineMarkerScope) {
    return this.sql<TimelineMarkerDbResult[]>`
      WITH visible_entities AS (SELECT unnest(${scope.entityIds}::uuid[]) AS id),
           visible_records AS (
             SELECT id FROM visible_entities
             UNION ALL SELECT unnest(${scope.relationIds}::uuid[])
           )
      SELECT date, type, COUNT(*)::int AS count FROM (
        SELECT (v.created_at AT TIME ZONE 'UTC')::date::text AS date, 'saved_version' AS type
        FROM record_version v
        WHERE v.workspace = ${workspace} AND v.kind = 'saved_version'
          AND v.record_id IN (SELECT id FROM visible_entities)
        UNION ALL
        SELECT COALESCE(
                 CASE c.status WHEN 'applied' THEN (c.closed_at AT TIME ZONE 'UTC')::date END,
                 c.effective_date,
                 m.target_date
               )::text AS date,
               CASE c.status WHEN 'planned' THEN 'future_update' ELSE 'applied' END AS type
        FROM entity_change_case c
        LEFT JOIN project_milestone m ON m.id = c.milestone_id AND m.workspace = c.workspace
        WHERE c.workspace = ${workspace} AND c.purpose = 'planned_change'
          AND c.status IN ('planned', 'applied')
          AND (c.project_id IS NULL OR c.project_id = ANY(${scope.projectIds}::uuid[]))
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
      ) markers WHERE date IS NOT NULL GROUP BY date, type ORDER BY date, type
    `;
  }

  async pruneAutosaveVersions(workspace: string, entityId: string, keepCount: number) {
    await this.sql`
      DELETE FROM record_version
      WHERE workspace = ${workspace} AND record_id = ${entityId} AND kind = 'autosave'
        AND NOT EXISTS (
          SELECT 1 FROM architecture_baseline_record br
          WHERE br.workspace = record_version.workspace::text
            AND br.record_version_id = record_version.id
        )
        AND id NOT IN (
          SELECT id FROM record_version
          WHERE workspace = ${workspace} AND record_id = ${entityId} AND kind = 'autosave'
          ORDER BY created_at DESC LIMIT ${keepCount}
        )
    `;
  }

  async reassignSnapshotsFromMilestone(
    workspace: string,
    milestoneId: string,
    backfillTargetDate: string | null
  ) {
    await this
      .sql`UPDATE entity_change_case SET milestone_id = NULL, effective_date = ${backfillTargetDate} WHERE workspace = ${workspace} AND milestone_id = ${milestoneId}`;
  }

  async updateChangeCaseEffectiveDateForMilestone(
    workspace: string,
    milestoneId: string,
    effectiveDate: string | null
  ) {
    await this.sql`
      UPDATE entity_change_case
      SET effective_date = ${effectiveDate}
      WHERE workspace = ${workspace} AND milestone_id = ${milestoneId}
    `;
  }
}
