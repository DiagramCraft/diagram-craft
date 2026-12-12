import { expect, it } from 'vitest';
import { runContractSuiteAgainstBothDrivers } from './harness';
import {
  createFixtureEntity,
  createFixtureProject,
  createFixtureSchema,
  createFixtureWorkspace
} from '../testSupport/fixtures';
import { linkedEntityIdsAt } from '../../domain/project/db/projectEntityDatabase';

runContractSuiteAgainstBothDrivers('EntityMergeDatabase record locking', getDb => {
  const setup = async () => {
    const db = getDb();
    const workspace = await createFixtureWorkspace(db);
    const schema = await createFixtureSchema(db, workspace);
    const a = await createFixtureEntity(db, workspace, schema);
    const b = await createFixtureEntity(db, workspace, schema);
    return { db, workspace, a, b };
  };

  it('locks existing records and tolerates duplicate ids', async () => {
    const { db, workspace, a, b } = await setup();

    await db.core.transaction(async tx => {
      await tx.entityMerge.lockRecords(workspace, [b.id, a.id, b.id]);
    });
  });

  it('does not deadlock on overlapping lock requests in opposite order', async () => {
    const { db, workspace, a, b } = await setup();

    for (let i = 0; i < 10; i++) {
      await Promise.all([
        db.core.transaction(async tx => {
          await tx.entityMerge.lockRecords(workspace, [a.id, b.id]);
          await new Promise(resolve => setTimeout(resolve, 10));
        }),
        db.core.transaction(async tx => {
          await tx.entityMerge.lockRecords(workspace, [b.id, a.id]);
          await new Promise(resolve => setTimeout(resolve, 10));
        })
      ]);
    }
    expect(true).toBe(true);
  });

  it('transfers project membership history to the target', async () => {
    const { db, workspace, a: source, b: target } = await setup();
    const movedProject = await createFixtureProject(db, workspace);
    const removedProject = await createFixtureProject(db, workspace);
    const sharedProject = await createFixtureProject(db, workspace);
    const linkedAt = new Date(Date.UTC(2025, 0, 1));
    const link = (projectId: string, entityId: string, createdAt = linkedAt) =>
      db.project.projectEntities.addProjectEntity({
        workspace,
        project_id: projectId,
        entity_id: entityId,
        entity_type_id: null,
        created_at: createdAt
      });
    await link(movedProject.id, source.id);
    await link(removedProject.id, source.id);
    await db.project.projectEntities.removeProjectEntity(workspace, removedProject.id, source.id);
    await link(sharedProject.id, source.id);
    await link(sharedProject.id, target.id, new Date(Date.UTC(2025, 5, 1)));

    await db.core.transaction(async tx => {
      const { conflicts } = await tx.entityMerge.getSideTableSnapshot(
        workspace,
        source.id,
        target.id
      );
      await tx.entityMerge.applySideTableRewrites(
        workspace,
        source.id,
        target.id,
        Object.fromEntries(conflicts.map(c => [c.conflictId, 'keep_target' as const]))
      );
    });

    const march = new Date(Date.UTC(2025, 2, 1));
    for (const project of [movedProject, removedProject, sharedProject]) {
      const links = await db.project.projectEntities.listProjectEntityLinks(workspace, project.id);
      expect(links.every(l => l.entity_id === target.id)).toBe(true);
      expect(linkedEntityIdsAt(links, march).has(target.id)).toBe(true);
    }
  });
});
