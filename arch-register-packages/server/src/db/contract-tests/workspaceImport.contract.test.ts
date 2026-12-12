import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { buildAuthorizationContext } from '@arch-register/permissions';
import { runContractSuiteAgainstBothDrivers } from './harness';
import {
  createFixtureEntity,
  createFixtureProject,
  createFixtureSchema,
  createFixtureWorkspace
} from '../testSupport/fixtures';
import { exportWorkspace } from '../../domain/workspace/exportOperations';
import { executeImport } from '../../domain/workspace/importExecutionOperations';
import type { ExportDataType } from '../../domain/workspace/exportTypes';

runContractSuiteAgainstBothDrivers('Workspace import', getDb => {
  describe('round trip', () => {
    it('moves project-scoped and linked entities onto destination IDs', async () => {
      const db = getDb();
      const source = await createFixtureWorkspace(db);
      const target = await createFixtureWorkspace(db, { short_code: 'IMPORT' });
      // Imported projects are numbered with the destination workspace's prefix
      await db.workspace.registerPublicIdPrefix('IMPORT', 'workspace', target, new Date());
      const authCtx = buildAuthorizationContext({
        userId: randomUUID(),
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
    });
  });
});
