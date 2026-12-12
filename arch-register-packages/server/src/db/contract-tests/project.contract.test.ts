import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { runContractSuiteAgainstBothDrivers } from './harness';
import type { AuthenticatedEvent } from '../../middleware/auth';
import { MemoryStorage } from '../../storage/memory';
import {
  createWorkspaceMarkdownDoc,
  getMarkdownContent,
  saveMarkdownContent
} from '../../domain/project/markdownDocumentOperations';
import { DatabaseError } from '../database';
import { linkedEntityIdsAt } from '../../domain/project/db/projectEntityDatabase';
import { toAssessmentUpdateInput } from '../../domain/project/assessmentHelpers';
import {
  createFixtureEntity,
  createFixtureProject,
  createFixtureUser,
  createFixtureWorkspace,
  createFullFixtureSet
} from '../testSupport/fixtures';

runContractSuiteAgainstBothDrivers('ProjectDatabase', getDb => {
  describe('project CRUD', () => {
    it('creates and reads back a project with normalized types', async () => {
      const db = getDb();
      const workspace = await createFixtureWorkspace(db);
      const created = await createFixtureProject(db, workspace);

      expect(created.created_at).toBeInstanceOf(Date);
      expect(created.updated_at).toBeInstanceOf(Date);
      expect(created.pinned).toBe(false);
      expect(created.target_date).toBeNull();
      expect(created.color).toBeNull();

      const fetched = await db.project.projects.getProject(workspace, created.id);
      expect(fetched).not.toBeNull();
      expect(fetched!.id).toBe(created.id);
      expect(fetched!.created_at).toBeInstanceOf(Date);
    });

    it('updates a project and reflects the change on read', async () => {
      const db = getDb();
      const workspace = await createFixtureWorkspace(db);
      const created = await createFixtureProject(db, workspace);

      const updated = await db.project.projects.updateProject(workspace, created.id, {
        name: created.name,
        description: 'updated description',
        owner: null,
        status: 'complete',
        color: '#ff0000',
        start_date: '2029-01-01',
        target_date: '2030-01-01',
        pinned: true,
        updated_at: new Date()
      });

      expect(updated).not.toBeNull();
      expect(updated!.description).toBe('updated description');
      expect(updated!.status).toBe('complete');
      expect(updated!.pinned).toBe(true);
      expect(updated!.target_date).toBe('2030-01-01');
    });

    it('returns null after deleting a project', async () => {
      const db = getDb();
      const workspace = await createFixtureWorkspace(db);
      const created = await createFixtureProject(db, workspace);

      await db.project.projects.deleteProject(workspace, created.id);

      expect(await db.project.projects.getProject(workspace, created.id)).toBeNull();
    });

    it('normalizes a duplicate-id insert to a unique DatabaseError', async () => {
      const db = getDb();
      const workspace = await createFixtureWorkspace(db);
      const created = await createFixtureProject(db, workspace);

      await expect(
        db.project.projects.createProject({
          id: created.id,
          workspace,
          name: 'a different name',
          description: '',
          owner: null,
          status: 'active',
          color: null,
          start_date: null,
          target_date: null,
          pinned: false,
          created_at: new Date(),
          updated_at: new Date()
        })
      ).rejects.toMatchObject({ code: 'unique' } satisfies Partial<DatabaseError>);
    });
  });

  describe('content node tree', () => {
    it('upserts a content node with normalized boolean/JSON fields', async () => {
      const db = getDb();
      const { workspace, project } = await createFullFixtureSet(db);
      const now = new Date();

      const node = await db.project.contentNodes.upsertContentNode({
        workspace,
        project_id: project,
        path: '/diagram.dgrm',
        name: 'diagram.dgrm',
        type: 'diagram',
        size_bytes: 100,
        comment_count: 0,
        unresolved_comment_count: 0,
        updated_at: now,
        created_atIfNew: now
      });

      expect(node.is_template).toBe(false);
      expect(node.is_workspace_template).toBe(false);
      expect(node.metadata_keywords).toEqual([]);
      expect(node.created_at).toBeInstanceOf(Date);
    });

    it('keeps one folder default page per folder and clears it on relocate', async () => {
      const db = getDb();
      const { workspace, project } = await createFullFixtureSet(db);
      const now = new Date();
      const user = await createFixtureUser(db);
      const base = {
        workspace,
        project_id: project,
        size_bytes: 1,
        comment_count: 0,
        unresolved_comment_count: 0,
        updated_at: now,
        created_atIfNew: now
      };
      const folder = await db.project.contentNodes.upsertContentNode({
        ...base,
        path: 'docs',
        name: 'docs',
        type: 'folder'
      });
      const other = await db.project.contentNodes.upsertContentNode({
        ...base,
        path: 'other',
        name: 'other',
        type: 'folder'
      });
      const a = await db.project.contentNodes.upsertContentNode({
        ...base,
        parent_id: folder.id,
        path: 'docs/a.md',
        name: 'a',
        type: 'markdown'
      });
      const b = await db.project.contentNodes.upsertContentNode({
        ...base,
        parent_id: folder.id,
        path: 'docs/b.md',
        name: 'b',
        type: 'markdown'
      });

      await db.project.contentNodes.setContentNodeFolderDefault(workspace, a.id, true, now);
      await db.project.contentNodes.setContentNodeFolderDefault(workspace, b.id, true, now);
      let nodes = await db.project.contentNodes.listContentNodes(workspace, project);
      expect(nodes.find(n => n.id === a.id)!.is_folder_default).toBe(false);
      expect(nodes.find(n => n.id === b.id)!.is_folder_default).toBe(true);

      await db.project.contentNodes.relocateContentNode(workspace, b.id, {
        parent_id: other.id,
        path: 'other/b.md',
        name: 'b',
        original_filename: null,
        size_bytes: 1,
        comment_count: 0,
        unresolved_comment_count: 0,
        updated_at: now,
        updated_by: user.id
      });
      nodes = await db.project.contentNodes.listContentNodes(workspace, project);
      expect(nodes.find(n => n.id === b.id)!.is_folder_default).toBe(false);
    });

    it('updates the same content node in place on repeated upsert', async () => {
      const db = getDb();
      const { workspace, project } = await createFullFixtureSet(db);
      const now = new Date();

      await db.project.contentNodes.upsertContentNode({
        workspace,
        project_id: project,
        path: '/doc.md',
        name: 'doc.md',
        type: 'markdown',
        size_bytes: 10,
        comment_count: 0,
        unresolved_comment_count: 0,
        updated_at: now,
        created_atIfNew: now
      });
      await db.project.contentNodes.upsertContentNode({
        workspace,
        project_id: project,
        path: '/doc.md',
        name: 'doc.md',
        type: 'markdown',
        size_bytes: 20,
        comment_count: 0,
        unresolved_comment_count: 0,
        updated_at: now,
        created_atIfNew: now
      });

      const nodes = await db.project.contentNodes.listContentNodes(workspace, project);
      expect(nodes.filter(n => n.path === '/doc.md')).toHaveLength(1);
      expect(nodes.find(n => n.path === '/doc.md')!.size_bytes).toBe(20);
    });

    it('createContentNodeIfAbsent returns null when a node already exists at the path', async () => {
      const db = getDb();
      const { workspace, project } = await createFullFixtureSet(db);
      const now = new Date();
      const input = {
        workspace,
        project_id: project,
        path: '/existing.md',
        name: 'existing.md',
        type: 'markdown' as const,
        size_bytes: 0,
        comment_count: 0,
        unresolved_comment_count: 0,
        updated_at: now,
        created_atIfNew: now
      };

      const first = await db.project.contentNodes.createContentNodeIfAbsent(input);
      const second = await db.project.contentNodes.createContentNodeIfAbsent(input);

      expect(first).not.toBeNull();
      expect(second).toBeNull();
    });

    it('renames a folder and its children consistently', async () => {
      const db = getDb();
      const { workspace, project } = await createFullFixtureSet(db);
      const now = new Date();

      const folder = await db.project.contentNodes.upsertContentNode({
        workspace,
        project_id: project,
        path: '/folder',
        name: 'folder',
        type: 'folder',
        size_bytes: 0,
        comment_count: 0,
        unresolved_comment_count: 0,
        updated_at: now,
        created_atIfNew: now
      });
      await db.project.contentNodes.upsertContentNode({
        workspace,
        project_id: project,
        parent_id: folder.id,
        path: '/folder/child.md',
        name: 'child.md',
        type: 'markdown',
        size_bytes: 0,
        comment_count: 0,
        unresolved_comment_count: 0,
        updated_at: now,
        created_atIfNew: now
      });

      await db.project.contentNodes.renameContentNodeFolder(
        workspace,
        project,
        '/folder',
        '/renamed',
        now
      );

      expect(
        await db.project.contentNodes.getContentNodeByPath(workspace, project, '/folder')
      ).toBeNull();
      expect(
        await db.project.contentNodes.getContentNodeByPath(workspace, project, '/renamed/child.md')
      ).not.toBeNull();
    });

    it('deletes a folder and cascades to its children', async () => {
      const db = getDb();
      const { workspace, project } = await createFullFixtureSet(db);
      const now = new Date();

      const folder = await db.project.contentNodes.upsertContentNode({
        workspace,
        project_id: project,
        path: '/todelete',
        name: 'todelete',
        type: 'folder',
        size_bytes: 0,
        comment_count: 0,
        unresolved_comment_count: 0,
        updated_at: now,
        created_atIfNew: now
      });
      await db.project.contentNodes.upsertContentNode({
        workspace,
        project_id: project,
        parent_id: folder.id,
        path: '/todelete/child.md',
        name: 'child.md',
        type: 'markdown',
        size_bytes: 0,
        comment_count: 0,
        unresolved_comment_count: 0,
        updated_at: now,
        created_atIfNew: now
      });

      const deleted = await db.project.contentNodes.deleteContentNodeFolder(
        workspace,
        project,
        '/todelete'
      );
      expect(deleted.length).toBeGreaterThanOrEqual(2);

      const remaining = await db.project.contentNodes.listContentNodes(workspace, project);
      expect(remaining.some(n => n.path.startsWith('/todelete'))).toBe(false);
    });
  });

  describe('markdown revisions', () => {
    it('checks the current revision inside the write transaction before publishing the body', async () => {
      const db = getDb();
      const workspace = await createFixtureWorkspace(db);
      const user = await createFixtureUser(db);
      await db.auth.replaceGlobalRoleAssignments(user.id, ['global_admin'], new Date());
      const event = { context: { user } } as AuthenticatedEvent;
      const storage = new MemoryStorage();
      const file = await createWorkspaceMarkdownDoc(
        db,
        storage,
        workspace,
        'Guarded',
        undefined,
        event
      );
      const read = () => getMarkdownContent(db, storage, workspace, file.id, event);
      const initial = await read();

      const stageWrite = storage.stageWrite.bind(storage);
      const publish = vi.fn();
      vi.spyOn(storage, 'stageWrite').mockImplementationOnce(async (...args) => {
        const mutation = await stageWrite(...args);
        await db.project.markdownRevisions.createMarkdownRevision({
          workspace,
          node_id: file.id,
          revision_number: 1,
          title: file.name,
          body: initial.body,
          created_at: new Date(),
          created_by: user.id
        });
        return { ...mutation, commit: publish };
      });
      const save = (base: string) =>
        saveMarkdownContent(
          db,
          storage,
          workspace,
          file.id,
          base,
          'Edited',
          undefined,
          undefined,
          {},
          event
        );
      await expect(save(initial.revision)).rejects.toMatchObject({ status: 409 });
      expect(publish).not.toHaveBeenCalled();
      const latest = await read();
      expect(latest.body).toBe(initial.body);
      expect(latest.revision).not.toBe(initial.revision);

      const saved = await save(latest.revision);
      expect(await read()).toMatchObject({ revision: saved.revision, body: 'Edited' });
      const history = await db.project.markdownRevisions.listMarkdownRevisions(workspace, file.id);
      expect(history.map(revision => revision.revision_number)).toEqual([2, 1]);
    });

    it('assigns sequential revision numbers', async () => {
      const db = getDb();
      const { workspace, project } = await createFullFixtureSet(db);
      const now = new Date();
      const node = await db.project.contentNodes.upsertContentNode({
        workspace,
        project_id: project,
        path: '/notes.md',
        name: 'notes.md',
        type: 'markdown',
        size_bytes: 0,
        comment_count: 0,
        unresolved_comment_count: 0,
        updated_at: now,
        created_atIfNew: now
      });

      const first = await db.project.markdownRevisions.getNextMarkdownRevisionNumber(
        workspace,
        node.id
      );
      await db.project.markdownRevisions.createMarkdownRevision({
        workspace,
        node_id: node.id,
        revision_number: first,
        title: null,
        body: 'v1',
        created_at: now,
        created_by: null
      });
      const second = await db.project.markdownRevisions.getNextMarkdownRevisionNumber(
        workspace,
        node.id
      );

      expect(second).toBe(first + 1);

      const revisions = await db.project.markdownRevisions.listMarkdownRevisions(
        workspace,
        node.id
      );
      expect(revisions.map(r => r.revision_number)).toEqual([first]);
    });
  });

  describe('content metadata', () => {
    it('round-trips keyword arrays through JSON storage', async () => {
      const db = getDb();
      const { workspace, project } = await createFullFixtureSet(db);
      const now = new Date();
      const node = await db.project.contentNodes.upsertContentNode({
        workspace,
        project_id: project,
        path: '/withmeta.md',
        name: 'withmeta.md',
        type: 'markdown',
        size_bytes: 0,
        comment_count: 0,
        unresolved_comment_count: 0,
        updated_at: now,
        created_atIfNew: now
      });

      await db.project.contentNodes.upsertContentMetadata({
        workspace,
        node_id: node.id,
        title: 'Title',
        description: 'Description',
        company: null,
        category: null,
        keywords: ['alpha', 'beta'],
        updated_at: now
      });

      const withMeta = await db.project.contentNodes.getContentNodeById(
        workspace,
        project,
        node.id
      );
      expect(withMeta!.metadata_keywords).toEqual(['alpha', 'beta']);

      await db.project.contentNodes.deleteContentMetadata(workspace, node.id);
      const cleared = await db.project.contentNodes.getContentNodeById(workspace, project, node.id);
      expect(cleared!.metadata_keywords ?? []).toEqual([]);
    });
  });

  describe('project entities', () => {
    it('normalizes is_done as a boolean and updates in place', async () => {
      const db = getDb();
      const { workspace, project, entity } = await createFullFixtureSet(db);
      const now = new Date();

      const created = await db.project.projectEntities.addProjectEntity({
        workspace,
        project_id: project,
        entity_id: entity,
        entity_type_id: null,
        is_done: false,
        created_at: now
      });
      expect(created.is_done).toBe(false);

      const updated = await db.project.projectEntities.updateProjectEntity(
        workspace,
        project,
        entity,
        null,
        true
      );
      expect(updated!.is_done).toBe(true);
    });

    it('lists projects containing an entity with project metadata in one projection', async () => {
      const db = getDb();
      const { workspace, project, entity } = await createFullFixtureSet(db);
      await db.project.projectEntities.addProjectEntity({
        workspace,
        project_id: project,
        entity_id: entity,
        entity_type_id: null,
        created_at: new Date()
      });

      const rows = await db.project.projectEntities.getEntityProjects(workspace, entity);

      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        project: { id: project, workspace },
        file_count: 0,
        entity_type_id: null,
        entity_type_label: null
      });
    });

    it('rejects a duplicate project/entity link as a unique DatabaseError', async () => {
      const db = getDb();
      const { workspace, project, entity } = await createFullFixtureSet(db);
      const now = new Date();

      await db.project.projectEntities.addProjectEntity({
        workspace,
        project_id: project,
        entity_id: entity,
        entity_type_id: null,
        is_done: false,
        created_at: now
      });

      await expect(
        db.project.projectEntities.addProjectEntity({
          workspace,
          project_id: project,
          entity_id: entity,
          entity_type_id: null,
          is_done: false,
          created_at: now
        })
      ).rejects.toMatchObject({ code: 'unique' } satisfies Partial<DatabaseError>);
    });

    it('treats removing a non-existent link as a no-op', async () => {
      const db = getDb();
      const { workspace, project, entity } = await createFullFixtureSet(db);

      await expect(
        db.project.projectEntities.removeProjectEntity(workspace, project, entity)
      ).resolves.not.toThrow();
      expect(await db.project.projectEntities.listProjectEntityLinks(workspace, project)).toEqual(
        []
      );
    });

    it('keeps each membership interval across removal and re-addition', async () => {
      const db = getDb();
      const { workspace, project, entity } = await createFullFixtureSet(db);
      const at = (day: number) => new Date(Date.UTC(2025, 0, day));
      const link = () =>
        db.project.projectEntities.addProjectEntity({
          workspace,
          project_id: project,
          entity_id: entity,
          entity_type_id: null,
          created_at: new Date()
        });
      const unlink = () =>
        db.project.projectEntities.removeProjectEntity(workspace, project, entity);

      vi.useFakeTimers({ toFake: ['Date'] });
      try {
        vi.setSystemTime(at(2));
        await link();
        vi.setSystemTime(at(4));
        await unlink();
        vi.setSystemTime(at(6));
        await link();
      } finally {
        vi.useRealTimers();
      }

      const links = await db.project.projectEntities.listProjectEntityLinks(workspace, project);
      expect(links).toHaveLength(2);
      const isMember = (day: number) => linkedEntityIdsAt(links, at(day)).has(entity);
      expect([1, 2, 3, 4, 5, 6, 7].map(isMember)).toEqual([
        false,
        true,
        true,
        false,
        false,
        true,
        true
      ]);
      expect(await db.project.projectEntities.listProjectEntities(workspace, project)).toHaveLength(
        1
      );
    });
  });

  describe('diagram entity refs', () => {
    it('replaces the ref set idempotently on re-sync', async () => {
      const db = getDb();
      const { workspace, project, schema } = await createFullFixtureSet(db);
      const now = new Date();

      const diagramFile = await db.project.contentNodes.upsertContentNode({
        workspace,
        project_id: project,
        path: '/refs.dgrm',
        name: 'refs.dgrm',
        type: 'diagram',
        size_bytes: 0,
        comment_count: 0,
        unresolved_comment_count: 0,
        updated_at: now,
        created_atIfNew: now
      });

      const entityA = await createFixtureEntity(db, workspace, schema);
      const entityB = await createFixtureEntity(db, workspace, schema);

      await db.project.diagramEntityRefs.syncDiagramEntityRefs(workspace, diagramFile.id, [
        entityA.id
      ]);
      let filesForA = await db.project.diagramEntityRefs.getEntityDiagramFiles(
        workspace,
        entityA.id
      );
      expect(filesForA.map(f => f.file_id)).toEqual([diagramFile.id]);

      await db.project.diagramEntityRefs.syncDiagramEntityRefs(workspace, diagramFile.id, [
        entityB.id
      ]);
      filesForA = await db.project.diagramEntityRefs.getEntityDiagramFiles(workspace, entityA.id);
      const filesForB = await db.project.diagramEntityRefs.getEntityDiagramFiles(
        workspace,
        entityB.id
      );
      expect(filesForA).toEqual([]);
      expect(filesForB.map(f => f.file_id)).toEqual([diagramFile.id]);
    });
  });

  describe('assessments', () => {
    it('round-trips JSON columns (scope, scope_conditions, fields)', async () => {
      const db = getDb();
      const { workspace, project } = await createFullFixtureSet(db);
      const now = new Date();
      const assessmentTypeId = randomUUID();
      await db.workspace.replaceAssessmentTypes(workspace, [
        {
          id: assessmentTypeId,
          workspace,
          name: 'Security review',
          sort_order: 0,
          created_at: now,
          updated_at: now
        }
      ]);

      const created = await db.project.assessments.createAssessment({
        id: randomUUID(),
        workspace,
        project_id: project,
        name: 'Security review',
        description: '',
        status: 'draft',
        mode: 'fields',
        assessment_type_id: assessmentTypeId,
        scope: ['entity-1', 'entity-2'],
        scope_conditions: [],
        groups: [],
        assigned_team_ids: [],
        due_at: null,
        recurrence: { type: 'none' },
        response_window_days: null,
        current_occurrence: 1,
        pending_occurrence_job_run_id: null,
        next_occurrence_at: null,
        fields: [],
        created_at: now,
        updated_at: now
      });

      expect(created.scope).toEqual(['entity-1', 'entity-2']);
      expect(created.assessment_type_id).toBe(assessmentTypeId);
      expect(created.scope_conditions).toEqual([]);
      expect(created.fields).toEqual([]);

      const fetched = await db.project.assessments.getAssessmentById(workspace, created.id);
      expect(fetched!.scope).toEqual(['entity-1', 'entity-2']);
      expect(fetched!.assessment_type_id).toBe(assessmentTypeId);

      // A lifecycle update that copies the row keeps the type; only an explicit null clears it
      const statusChanged = await db.project.assessments.updateAssessment(
        workspace,
        project,
        created.id,
        toAssessmentUpdateInput(created, { status: 'open', updated_at: new Date() })
      );
      expect(statusChanged!.assessment_type_id).toBe(assessmentTypeId);

      const cleared = await db.project.assessments.updateAssessment(
        workspace,
        project,
        created.id,
        toAssessmentUpdateInput(statusChanged!, { assessment_type_id: null })
      );
      expect(cleared!.assessment_type_id).toBeNull();
    });

    it('round-trips the confirm-only mode', async () => {
      const db = getDb();
      const { workspace, project } = await createFullFixtureSet(db);
      const now = new Date();

      const created = await db.project.assessments.createAssessment({
        id: randomUUID(),
        workspace,
        project_id: project,
        name: 'Data confirmation',
        description: '',
        status: 'draft',
        mode: 'confirm',
        scope: [],
        scope_conditions: [],
        groups: [],
        assigned_team_ids: [],
        due_at: null,
        recurrence: { type: 'none' },
        response_window_days: null,
        current_occurrence: 1,
        pending_occurrence_job_run_id: null,
        next_occurrence_at: null,
        fields: [],
        created_at: now,
        updated_at: now
      });

      expect(created.mode).toBe('confirm');

      const fetched = await db.project.assessments.getAssessmentById(workspace, created.id);
      expect(fetched!.mode).toBe('confirm');
    });
  });

  describe('project milestones', () => {
    it('creates, updates, and deletes a milestone', async () => {
      const db = getDb();
      const { workspace, project } = await createFullFixtureSet(db);
      const now = new Date();

      const created = await db.project.milestones.createMilestone({
        id: randomUUID(),
        workspace,
        project_id: project,
        name: 'Q3 platform migration',
        target_date: '2030-07-01',
        status: 'planned',
        sort_order: 0,
        created_at: now,
        updated_at: now
      });

      expect(created.status).toBe('planned');
      expect(created.target_date).toBe('2030-07-01');

      const updated = await db.project.milestones.updateMilestone(workspace, project, created.id, {
        name: 'Q3 platform migration',
        target_date: '2030-08-01',
        status: 'active',
        sort_order: 1,
        updated_at: new Date()
      });
      expect(updated!.status).toBe('active');
      expect(updated!.target_date).toBe('2030-08-01');
      expect(updated!.sort_order).toBe(1);

      const deleted = await db.project.milestones.deleteMilestone(workspace, project, created.id);
      expect(deleted!.id).toBe(created.id);
      expect(await db.project.milestones.getMilestone(workspace, project, created.id)).toBeNull();
    });

    it('rejects a duplicate milestone name within the same project as a unique DatabaseError', async () => {
      const db = getDb();
      const { workspace, project } = await createFullFixtureSet(db);
      const now = new Date();

      await db.project.milestones.createMilestone({
        id: randomUUID(),
        workspace,
        project_id: project,
        name: 'Launch',
        target_date: '2030-01-01',
        status: 'planned',
        sort_order: 0,
        created_at: now,
        updated_at: now
      });

      await expect(
        db.project.milestones.createMilestone({
          id: randomUUID(),
          workspace,
          project_id: project,
          name: 'Launch',
          target_date: '2030-02-01',
          status: 'planned',
          sort_order: 0,
          created_at: now,
          updated_at: now
        })
      ).rejects.toMatchObject({ code: 'unique' } satisfies Partial<DatabaseError>);
    });

    it('reports whether an entity is linked to a project via project_entity', async () => {
      const db = getDb();
      const { workspace, project, entity } = await createFullFixtureSet(db);

      expect(
        await db.project.projectEntities.isEntityLinkedToProject(workspace, project, entity)
      ).toBe(false);

      await db.project.projectEntities.addProjectEntity({
        workspace,
        project_id: project,
        entity_id: entity,
        entity_type_id: null,
        is_done: false,
        created_at: new Date()
      });

      expect(
        await db.project.projectEntities.isEntityLinkedToProject(workspace, project, entity)
      ).toBe(true);
    });
  });

  describe('assessment responses', () => {
    it('upserts in place and keeps the count stable', async () => {
      const db = getDb();
      const { workspace, project, entity } = await createFullFixtureSet(db);
      const now = new Date();

      const assessment = await db.project.assessments.createAssessment({
        id: randomUUID(),
        workspace,
        project_id: project,
        name: 'Responses assessment',
        description: '',
        status: 'open',
        mode: 'fields',
        scope: [],
        scope_conditions: [],
        groups: [],
        assigned_team_ids: [],
        due_at: null,
        recurrence: { type: 'none' },
        response_window_days: null,
        current_occurrence: 1,
        pending_occurrence_job_run_id: null,
        next_occurrence_at: null,
        fields: [],
        created_at: now,
        updated_at: now
      });

      await db.project.assessmentResponses.upsertAssessmentResponse({
        workspace,
        assessment_id: assessment.id,
        entity_id: entity,
        occurrence: 1,
        values: { q1: 'yes' },
        updated_by: null
      });
      await db.project.assessmentResponses.upsertAssessmentResponse({
        workspace,
        assessment_id: assessment.id,
        entity_id: entity,
        occurrence: 1,
        values: { q1: 'no' },
        updated_by: null
      });

      const count = await db.project.assessmentResponses.countAssessmentResponses(
        workspace,
        assessment.id
      );
      expect(count).toBe(1);

      const response = await db.project.assessmentResponses.getAssessmentResponse(
        workspace,
        assessment.id,
        entity,
        1
      );
      expect(response!.values).toEqual({ q1: 'no' });
    });
  });

  describe('transactions', () => {
    it('shares the transaction boundary across focused repositories', async () => {
      const db = getDb();
      const workspace = await createFixtureWorkspace(db);
      const projectId = randomUUID();
      const milestoneId = randomUUID();
      const now = new Date();

      await db.core.transaction(async tx => {
        await createFixtureProject(tx, workspace, { id: projectId });
        await tx.project.milestones.createMilestone({
          id: milestoneId,
          workspace,
          project_id: projectId,
          name: 'First milestone',
          target_date: '2030-01-01',
          status: 'planned',
          sort_order: 0,
          created_at: now,
          updated_at: now
        });
      });

      expect(await db.project.projects.getProject(workspace, projectId)).not.toBeNull();
      expect(
        await db.project.milestones.getMilestone(workspace, projectId, milestoneId)
      ).not.toBeNull();
    });

    it('commits all writes made inside a successful transaction', async () => {
      const db = getDb();
      const workspace = await createFixtureWorkspace(db);
      const idA = randomUUID();
      const idB = randomUUID();

      await db.core.transaction(async tx => {
        await createFixtureProject(tx, workspace, { id: idA });
        await createFixtureProject(tx, workspace, { id: idB });
      });

      expect(await db.project.projects.getProject(workspace, idA)).not.toBeNull();
      expect(await db.project.projects.getProject(workspace, idB)).not.toBeNull();
    });

    it('rolls back all writes when the transaction callback throws', async () => {
      const db = getDb();
      const workspace = await createFixtureWorkspace(db);
      const survivingId = randomUUID();
      const milestoneId = randomUUID();
      const now = new Date();

      await expect(
        db.core.transaction(async tx => {
          await createFixtureProject(tx, workspace, { id: survivingId });
          await tx.project.milestones.createMilestone({
            id: milestoneId,
            workspace,
            project_id: survivingId,
            name: 'Rolled back milestone',
            target_date: '2030-01-01',
            status: 'planned',
            sort_order: 0,
            created_at: now,
            updated_at: now
          });
          // Duplicate id triggers a unique-constraint violation, which should roll back
          // the entire transaction, including the first (otherwise-valid) insert above.
          await createFixtureProject(tx, workspace, { id: survivingId });
        })
      ).rejects.toThrow();

      expect(await db.project.projects.getProject(workspace, survivingId)).toBeNull();
      expect(
        await db.project.milestones.getMilestone(workspace, survivingId, milestoneId)
      ).toBeNull();
    });
  });

  describe('error normalization', () => {
    it('normalizes a foreign-key violation to code "foreign"', async () => {
      const db = getDb();
      const workspace = await createFixtureWorkspace(db);
      const now = new Date();

      await expect(
        db.project.contentNodes.upsertContentNode({
          workspace,
          project_id: randomUUID(),
          path: '/orphan.md',
          name: 'orphan.md',
          type: 'markdown',
          size_bytes: 0,
          comment_count: 0,
          unresolved_comment_count: 0,
          updated_at: now,
          created_atIfNew: now
        })
      ).rejects.toMatchObject({ code: 'foreign' } satisfies Partial<DatabaseError>);
    });
  });
});
