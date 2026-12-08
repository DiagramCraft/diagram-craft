import { createHash } from 'node:crypto';
import type { SchemaField } from '@arch-register/api-types/schemaContract';
import { isReferenceOrContainmentField } from '@arch-register/api-types/schemaContract';
import type { Database as SqliteDatabase } from 'better-sqlite3';
import type { PostgresQueryClient } from '../../../db/postgresBase';
import { parseDatabaseJson } from '../../../db/rowMappers';
import { decodeRefs } from '../../../types';
import { isUuidLike } from '../../../utils/publicIds';

type ReferenceSource = {
  id: string;
  workspace: string;
  data: unknown;
  fields: unknown;
};

type ReferenceScope =
  | { workspace: string; schemaId: string }
  | { workspace: string; entityId: string };

export const catalogReferenceKey = (identifier: string) =>
  createHash('sha256')
    .update(isUuidLike(identifier) ? identifier.toLowerCase() : identifier)
    .digest('hex');

export const catalogReferenceFieldIds = (fields: SchemaField[]) =>
  fields
    .filter(isReferenceOrContainmentField)
    .map(field => field.id)
    .sort();

const referenceEntries = (row: ReferenceSource) => {
  const fields = parseDatabaseJson<SchemaField[]>(row.fields, [], 'entity_schema.fields');
  const data = parseDatabaseJson<Record<string, unknown>>(row.data, {}, 'catalog_record.data');
  return catalogReferenceFieldIds(fields).flatMap(fieldId =>
    [...new Set(decodeRefs(data[fieldId]).map(catalogReferenceKey))].map(targetKey => ({
      fieldId,
      targetKey
    }))
  );
};

const sourceSelect = `
  SELECT e.id, e.workspace, e.data, s.fields
  FROM catalog_record e
  LEFT JOIN entity_schema s ON s.workspace = e.workspace AND s.id = e.schema_id
  WHERE e.kind = 'entity' AND e.deleted_at IS NULL
`;

const pageSize = 200;

export const refreshSqliteCatalogReferences = (db: SqliteDatabase, scope?: ReferenceScope) => {
  if (scope && 'entityId' in scope) {
    db.prepare(
      'DELETE FROM catalog_record_reference WHERE workspace = ? AND source_record_id = ?'
    ).run(scope.workspace, scope.entityId);
  }
  const insert = db.prepare(`
    INSERT INTO catalog_record_reference (workspace, source_record_id, field_id, target_key)
    VALUES (?, ?, ?, ?)
  `);
  const remove = db.prepare(
    'DELETE FROM catalog_record_reference WHERE workspace = ? AND source_record_id = ?'
  );
  let afterId: string | undefined;
  while (true) {
    const params: (string | number)[] = [];
    let where = '';
    if (scope) {
      where += ' AND e.workspace = ?';
      params.push(scope.workspace);
      if ('entityId' in scope) {
        where += ' AND e.id = ?';
        params.push(scope.entityId);
      } else {
        where += ' AND e.schema_id = ?';
        params.push(scope.schemaId);
      }
    }
    if (afterId !== undefined) {
      where += ' AND e.id > ?';
      params.push(afterId);
    }
    const rows = db
      .prepare(`${sourceSelect}${where} ORDER BY e.id LIMIT ?`)
      .all(...params, pageSize) as ReferenceSource[];
    for (const row of rows) {
      if (scope && 'schemaId' in scope) remove.run(row.workspace, row.id);
      for (const entry of referenceEntries(row)) {
        insert.run(row.workspace, row.id, entry.fieldId, entry.targetKey);
      }
    }
    if (rows.length < pageSize) return;
    afterId = rows.at(-1)!.id;
  }
};

export const refreshPostgresCatalogReferences = async (
  sql: PostgresQueryClient,
  scope?: ReferenceScope
) => {
  if (scope && 'entityId' in scope) {
    await sql`DELETE FROM catalog_record_reference
      WHERE workspace = ${scope.workspace} AND source_record_id = ${scope.entityId}`;
  }
  let afterId: string | undefined;
  while (true) {
    const params: (string | number)[] = [];
    let where = '';
    if (scope) {
      where += ` AND e.workspace = $${params.push(scope.workspace)}`;
      where +=
        'entityId' in scope
          ? ` AND e.id = $${params.push(scope.entityId)}`
          : ` AND e.schema_id = $${params.push(scope.schemaId)}`;
    }
    if (afterId !== undefined) where += ` AND e.id > $${params.push(afterId)}`;
    const rows: ReferenceSource[] = await sql.unsafe<ReferenceSource[]>(
      `${sourceSelect}${where} ORDER BY e.id LIMIT $${params.push(pageSize)}`,
      params
    );
    if (scope && 'schemaId' in scope && rows.length > 0) {
      await sql`DELETE FROM catalog_record_reference WHERE workspace = ${scope.workspace}
        AND source_record_id IN ${sql(rows.map(row => row.id))}`;
    }
    for (const row of rows) {
      const entries = referenceEntries(row).map(entry => ({
        workspace: row.workspace,
        source_record_id: row.id,
        field_id: entry.fieldId,
        target_key: entry.targetKey
      }));
      for (let offset = 0; offset < entries.length; offset += 1000) {
        await sql`INSERT INTO catalog_record_reference ${sql(entries.slice(offset, offset + 1000))}`;
      }
    }
    if (rows.length < pageSize) return;
    afterId = rows.at(-1)!.id;
  }
};
