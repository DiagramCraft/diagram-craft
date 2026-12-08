import { readdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Database as SqliteDatabase } from 'better-sqlite3';
import type { PostgresSqlClient } from './postgresBase';
import { readSqliteMigrations } from './sqliteSqlSource';
import { createLogger } from '../utils/logger';
import {
  refreshPostgresCatalogReferences,
  refreshSqliteCatalogReferences
} from '../domain/catalog/db/catalogReferenceIndex';

const migrationsDir = join(dirname(fileURLToPath(import.meta.url)), 'migrations');

const referenceIndexMigration = '145_index_catalog_references';

const migrationLogger = createLogger('migrations');

export const runSqliteMigrations = (db: SqliteDatabase): void => {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version    TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL
    )
  `);

  const applied = new Set(
    (db.prepare('SELECT version FROM schema_migrations').all() as { version: string }[]).map(
      r => r.version
    )
  );

  const pending = readSqliteMigrations().filter(m => !applied.has(m.version));

  for (const { version, sql } of pending) {
    db.transaction(() => {
      db.exec(sql);
      if (version === referenceIndexMigration) refreshSqliteCatalogReferences(db);
      db.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)').run(
        version,
        new Date().toISOString()
      );
    })();
    migrationLogger.info(`Applied: ${version}`);
  }
};

export const runPostgresMigrations = async (sql: PostgresSqlClient): Promise<void> => {
  const migrationTableExists = await sql<{ exists: boolean }[]>`
    SELECT EXISTS (
      SELECT 1
      FROM information_schema.tables
      WHERE table_schema = current_schema()
        AND table_name = 'schema_migrations'
    ) AS exists
  `;

  if (!migrationTableExists[0]?.exists) {
    await sql`
      CREATE TABLE schema_migrations (
        version    TEXT        PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL
      )
    `;
  }

  const rows = await sql<{ version: string }[]>`SELECT version FROM schema_migrations`;
  const applied = new Set(rows.map(r => r.version));

  let files: string[];
  try {
    files = await readdir(migrationsDir);
  } catch {
    return;
  }

  const pending = files
    .filter(f => f.endsWith('.postgres.sql'))
    .sort()
    .filter(f => !applied.has(f.replace('.postgres.sql', '')));

  for (const file of pending) {
    const version = file.replace('.postgres.sql', '');
    const migrationSql = await readFile(join(migrationsDir, file), 'utf8');
    await sql.begin(async t => {
      await t.unsafe(migrationSql);
      if (version === referenceIndexMigration) await refreshPostgresCatalogReferences(t);
      await t`INSERT INTO schema_migrations (version, applied_at) VALUES (${version}, NOW())`;
    });
    migrationLogger.info(`Applied: ${version}`);
  }
};
