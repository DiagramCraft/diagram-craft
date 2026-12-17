import { describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { buildAuthorizationContext } from '@arch-register/permissions';
import { runContractSuiteAgainstBothDrivers } from './harness';
import {
  createFixtureEntity,
  createFixtureProject,
  createFixtureSchema,
  createFixtureUser,
  createFixtureWorkspace
} from '../testSupport/fixtures';
import { exportWorkspace } from '../../domain/workspace/exportOperations';
import { executeImport } from '../../domain/workspace/importExecutionOperations';
import type { ExportDataType, ExportRelation } from '../../domain/workspace/exportTypes';
import { reconstructRelationsAsOf } from '../../domain/catalog/relationSnapshotReconstruction';
import { compileEntityQueryIR } from '../../domain/catalog/entityQueryIRCompiler';
import { createBaseline, getBaselineDetail } from '../../domain/baseline/baselineOperations';

runContractSuiteAgainstBothDrivers('Workspace import', (getDb, driver) => {
  describe('round trip', () => {
    it('moves project-scoped and linked entities onto destination IDs', async () => {
      const db = getDb();
      const source = await createFixtureWorkspace(db);
      const target = await createFixtureWorkspace(db, { short_code: 'IMPORT' });
      // Imported projects are numbered with the destination workspace's prefix
      await db.workspace.registerPublicIdPrefix('IMPORT', 'workspace', target, new Date());
      const user = await createFixtureUser(db);
      const authCtx = buildAuthorizationContext({
        userId: user.id,
        globalRoles: [],
        workspaceRole: 'owner',
        teamAssignments: [],
        schemas: [],
        entities: [],
        grants: []
      });

      const schemaId = randomUUID();
      await createFixtureSchema(db, source, {
        id: schemaId,
        name: 'Component',
        fields: [
          {
            id: 'parent',
            name: 'Parent',
            type: 'containment',
            schemaId,
            minCount: 0,
            maxCount: 1
          },
          { id: 'uses', name: 'Uses', type: 'reference', schemaId, minCount: 0, maxCount: -1 }
        ]
      });
      const relationSchemaId = randomUUID();
      const now = new Date();
      await db.relation.createRelationSchema({
        id: relationSchemaId,
        workspace: source,
        name: 'Depends on',
        description: '',
        in_schema_ids: [schemaId],
        out_schema_ids: [schemaId],
        fields: [],
        groups: [],
        shared_field_group_links: [],
        color: null,
        icon: null,
        created_at: now,
        updated_at: now
      });
      const project = await createFixtureProject(db, source, { name: 'Migration' });
      const parent = await createFixtureEntity(db, source, schemaId, { name: 'Parent' });
      const child = await createFixtureEntity(db, source, schemaId, {
        name: 'Child',
        project_id: project.id,
        data: { parent: [parent.id], uses: [parent.id] }
      });
      await db.relation.createRelation({
        id: randomUUID(),
        workspace: source,
        schema_id: relationSchemaId,
        in_entity_id: child.id,
        out_entity_id: parent.id,
        data: {},
        created_at: now,
        updated_at: now
      });

      const include: ExportDataType[] = [
        'schemas',
        'relation_schemas',
        'entities',
        'relations',
        'projects'
      ];
      const { data } = await exportWorkspace(db, undefined, authCtx, source, { include });
      // The child is listed first to show that links do not depend on entity order
      data.entities!.sort((a, b) => a.name.localeCompare(b.name));

      const result = await executeImport(
        db,
        undefined,
        authCtx,
        target,
        { import_id: randomUUID(), include, conflict_resolutions: {} },
        data
      );

      expect(result.errors).toEqual([]);
      expect(result.warnings).toEqual([]);

      const [targetProject] = await db.project.projects.listProjects(target);
      const imported = await db.catalog.listEntities(target);
      const importedParent = imported.find(entity => entity.name === 'Parent')!;
      const importedChild = imported.find(entity => entity.name === 'Child')!;

      expect(targetProject!.id).not.toBe(project.id);
      expect(importedChild.project_id).toBe(targetProject!.id);
      expect(importedChild.data).toEqual({
        parent: [importedParent.id],
        uses: [importedParent.id]
      });
      const relations = await db.relation.listRelations(
        target,
        { schemaId: null, inEntityId: null, outEntityId: null },
        { limit: 10, offset: 0 }
      );
      expect(relations.items).toMatchObject([
        { in_entity_id: importedChild.id, out_entity_id: importedParent.id }
      ]);
      expect(await db.catalog.listEntityVersions(target, relations.items[0]!.id)).toMatchObject([
        {
          version_number: 1,
          created_by: user.id,
          state: { in_entity_id: importedChild.id, out_entity_id: importedParent.id }
        }
      ]);
    });
  });

  it('records destination history for relation imports, overwrites and replacements', async () => {
    const db = getDb();
    const workspace = await createFixtureWorkspace(db);
    const user = await createFixtureUser(db);
    const authCtx = buildAuthorizationContext({
      userId: user.id,
      globalRoles: [],
      workspaceRole: 'owner',
      teamAssignments: [],
      schemas: [],
      entities: [],
      grants: []
    });
    const before = new Date('2026-01-01T00:00:00Z');
    const first = new Date('2026-02-01T00:00:00Z');
    const second = new Date('2026-03-01T00:00:00Z');
    const third = new Date('2026-04-01T00:00:00Z');
    const replacement = new Date('2026-05-01T00:00:00Z');
    const schemaId = await createFixtureSchema(db, workspace, { created_at: before });
    const entityA = await createFixtureEntity(db, workspace, schemaId, { created_at: before });
    const entityB = await createFixtureEntity(db, workspace, schemaId, { created_at: before });
    const entityC = await createFixtureEntity(db, workspace, schemaId, { created_at: before });
    const schema = (await db.catalog.getSchema(workspace, schemaId))!;
    const relationSchema = await db.relation.createRelationSchema({
      id: randomUUID(),
      workspace,
      name: 'Depends on',
      description: '',
      in_schema_ids: [schemaId],
      out_schema_ids: [schemaId],
      fields: [{ id: 'status', name: 'Status', type: 'text' }],
      groups: [],
      shared_field_group_links: [],
      color: null,
      icon: null,
      created_at: before,
      updated_at: before
    });
    const archiveRelation: ExportRelation = {
      id: randomUUID(),
      schema_id: relationSchema.id,
      in_entity_id: entityA.id,
      out_entity_id: entityB.id,
      data: { status: 'initial' },
      version: 7,
      approval_policy_override: null,
      created_at: before.toISOString(),
      updated_at: before.toISOString()
    };
    const execute = async (relation: ExportRelation, overwrite: boolean) => {
      const result = await executeImport(
        db,
        undefined,
        authCtx,
        workspace,
        {
          import_id: randomUUID(),
          include: ['relations'],
          preserve_ids: true,
          conflict_resolutions: overwrite ? { [relation.id]: { action: 'overwrite' } } : {}
        },
        { relations: [relation] }
      );
      expect(result.errors).toEqual([]);
      expect(result.imported.relations).toEqual({
        created: overwrite ? 0 : 1,
        updated: overwrite ? 1 : 0,
        skipped: 0
      });
    };
    const snapshot = async (asOf: Date) => {
      const reconstructed = await reconstructRelationsAsOf(db, workspace, asOf, null);
      const compiled = compileEntityQueryIR(
        {
          root_kind: 'relation',
          asOf: asOf.toISOString(),
          schemaId: relationSchema.id,
          root: { kind: 'predicate', path: [], fieldId: 'status', op: 'not_empty', value: null }
        },
        new Map([[schema.id, schema]]),
        driver,
        workspace,
        {},
        null,
        new Map([[relationSchema.id, relationSchema]])
      );
      const sqlRows = await db.relation.runCompiledRelationQuery(compiled.sql, compiled.params);
      const state = reconstructed
        .map(({ id, data, version, out_entity_id }) => ({
          id,
          data,
          version,
          out_entity_id
        }))
        .sort((a, b) => a.id.localeCompare(b.id));
      expect(
        sqlRows
          .map(({ id, data, version, out_entity_id }) => ({
            id,
            data,
            version,
            out_entity_id
          }))
          .sort((a, b) => a.id.localeCompare(b.id))
      ).toEqual(state);
      return state;
    };

    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(first);
      await execute(archiveRelation, false);
      expect(await snapshot(before)).toEqual([]);
      expect(await snapshot(first)).toEqual([
        {
          id: archiveRelation.id,
          data: { status: 'initial' },
          version: 7,
          out_entity_id: entityB.id
        }
      ]);
      const baseline = await createBaseline(
        db,
        workspace,
        authCtx,
        {
          name: 'Imported relations',
          effectiveAt: first.toISOString(),
          scope: { kind: 'workspace' },
          includePlannedChanges: false,
          includeOverdueChanges: false
        },
        user.id
      );
      expect(baseline.relationCount).toBe(1);

      vi.setSystemTime(second);
      await execute({ ...archiveRelation, data: { status: 'updated' }, version: 1 }, true);
      vi.setSystemTime(third);
      await execute({ ...archiveRelation, data: { status: 'latest' }, version: 1 }, true);
      expect(await snapshot(first)).toMatchObject([{ version: 7, data: { status: 'initial' } }]);
      expect(await snapshot(second)).toMatchObject([{ version: 8, data: { status: 'updated' } }]);
      expect(await snapshot(third)).toMatchObject([{ version: 9, data: { status: 'latest' } }]);
      const stored = await getBaselineDetail(db, workspace, authCtx, baseline.id);
      expect(stored.relations).toMatchObject([{ _uid: archiveRelation.id, status: 'initial' }]);

      vi.setSystemTime(replacement);
      await execute(
        { ...archiveRelation, out_entity_id: entityC.id, data: { status: 'replaced' } },
        true
      );
      expect(await snapshot(third)).toMatchObject([
        { id: archiveRelation.id, out_entity_id: entityB.id }
      ]);
      const replaced = await snapshot(replacement);
      expect(replaced).toMatchObject([{ data: { status: 'replaced' }, out_entity_id: entityC.id }]);
      expect(replaced[0]!.id).not.toBe(archiveRelation.id);
      expect(await db.catalog.listEntityVersions(workspace, archiveRelation.id)).toMatchObject([
        { version_number: 10, kind: 'deleted' },
        { version_number: 9 },
        { version_number: 8 },
        { version_number: 7 }
      ]);

      const retryDate = new Date('2026-06-01T00:00:00Z');
      vi.setSystemTime(retryDate);
      await execute(
        { ...archiveRelation, out_entity_id: entityC.id, data: { status: 'retried' } },
        true
      );
      expect(await snapshot(retryDate)).toMatchObject([
        { id: replaced[0]!.id, version: 8, data: { status: 'retried' } }
      ]);

      const legacy = await db.relation.createRelation({
        id: randomUUID(),
        workspace,
        schema_id: relationSchema.id,
        in_entity_id: entityC.id,
        out_entity_id: entityA.id,
        data: { status: 'legacy' },
        version: 3,
        created_at: before,
        updated_at: before
      });
      expect(await snapshot(before)).toMatchObject([{ id: legacy.id, data: { status: 'legacy' } }]);
      const legacyUpdate = new Date('2026-07-01T00:00:00Z');
      vi.setSystemTime(legacyUpdate);
      const legacyArchive = {
        ...archiveRelation,
        id: legacy.id,
        in_entity_id: legacy.in_entity_id,
        out_entity_id: legacy.out_entity_id,
        data: { status: 'legacy updated' }
      };
      await execute(legacyArchive, true);
      expect(await snapshot(before)).toMatchObject([
        { id: legacy.id, version: 3, data: { status: 'legacy' } }
      ]);
      expect(await snapshot(legacyUpdate)).toContainEqual({
        id: legacy.id,
        out_entity_id: entityA.id,
        data: { status: 'legacy updated' },
        version: 4
      });
      expect(await db.catalog.listEntityVersions(workspace, legacy.id)).toMatchObject([
        { version_number: 4, created_by: user.id },
        { version_number: 3, created_by: null }
      ]);

      // Failing to persist the version must roll back the corresponding live row update.
      // A nonexistent version author violates the record_version foreign key in both drivers.
      const failed = await executeImport(
        db,
        undefined,
        { ...authCtx, userId: randomUUID() },
        workspace,
        {
          import_id: randomUUID(),
          include: ['relations'],
          preserve_ids: true,
          conflict_resolutions: { [legacy.id]: { action: 'overwrite' } }
        },
        { relations: [{ ...legacyArchive, data: { status: 'failed update' } }] }
      );
      expect(failed.success).toBe(false);
      expect(failed.failure?.stage).toBe('persistence');
      expect(await db.relation.getRelation(workspace, legacy.id)).toMatchObject({
        version: 4,
        data: { status: 'legacy updated' }
      });
      expect(await db.catalog.listEntityVersions(workspace, legacy.id)).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
