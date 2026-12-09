import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DatabaseAdapter } from '../../db/database';
import { getTimelineViewData } from './entityTimelineOperations';

const { hasEntityPermission } = vi.hoisted(() => ({
  hasEntityPermission: vi.fn((_context: unknown, entity: { id: string }) => entity.id !== 'hidden')
}));

vi.mock('../operation', () => ({
  runAuthorizedOperation: vi.fn(
    async (options: {
      operation: (context: { ws: string; authCtx: unknown }) => Promise<unknown>;
    }) => options.operation({ ws: 'ws-1', authCtx: {} })
  )
}));

vi.mock('../auth/authorization', () => ({
  canAccessProject: vi.fn((_context: unknown, owner: string | null) => owner === 'visible-team')
}));

vi.mock('@arch-register/permissions', () => ({
  PermissionChecker: class {
    hasEntityPermission = hasEntityPermission;
  }
}));

const timelineChange = (projectId: string) => ({
  changeCase: {
    id: 'case-' + projectId,
    workspace: 'ws-1',
    project_id: projectId,
    status: 'planned',
    name: 'Planned change',
    description: null,
    effective_date: '2026-10-01',
    milestone_id: null,
    created_at: new Date('2026-01-01T00:00:00Z'),
    updated_at: new Date('2026-01-01T00:00:00Z')
  },
  member: {
    id: 'member-' + projectId,
    entity_id: 'entity-1',
    base_version: 1,
    applied_version_id: null
  },
  revisionMessage: null
});

const createDatabaseMock = (entities: { id: string }[]) => ({
  catalog: {
    listEntitiesByIds: vi.fn(async () => entities),
    listEntityVersionsByIds: vi.fn(async () => [])
  },
  changeCase: {
    listTimelineMembersByEntities: vi.fn(async () => [
      timelineChange('visible-project'),
      timelineChange('hidden-project')
    ])
  },
  project: {
    projects: {
      listProjects: vi.fn(async () => [
        { id: 'visible-project', owner: 'visible-team' },
        { id: 'hidden-project', owner: 'hidden-team' }
      ])
    }
  }
});

describe('getTimelineViewData', () => {
  beforeEach(() => {
    hasEntityPermission.mockClear();
  });

  it('loads events only for requested entities and projects the caller can access', async () => {
    const visible = { id: 'entity-1' };
    const hidden = { id: 'hidden' };
    const db = createDatabaseMock([visible, hidden]);

    const result = await getTimelineViewData(
      db as unknown as DatabaseAdapter,
      'default',
      ['entity-1', 'hidden', 'entity-1', 'missing'],
      {} as never
    );

    expect(db.catalog.listEntitiesByIds).toHaveBeenCalledExactlyOnceWith('ws-1', [
      'entity-1',
      'hidden',
      'missing'
    ]);
    expect(hasEntityPermission.mock.calls).toEqual([
      [{}, visible, 'view_entity'],
      [{}, hidden, 'view_entity']
    ]);
    expect(db.catalog.listEntityVersionsByIds).toHaveBeenCalledExactlyOnceWith('ws-1', [
      'entity-1'
    ]);
    expect(db.changeCase.listTimelineMembersByEntities).toHaveBeenCalledExactlyOnceWith('ws-1', [
      'entity-1'
    ]);
    expect(Object.keys(result)).toEqual(['entity-1']);
    expect(result['entity-1']?.projectChanges.map(change => change.changeCase.project_id)).toEqual([
      'visible-project'
    ]);
  });

  it('skips the candidate lookup for an empty batch', async () => {
    const db = createDatabaseMock([]);

    expect(
      await getTimelineViewData(db as unknown as DatabaseAdapter, 'default', [], {} as never)
    ).toEqual({});
    expect(db.catalog.listEntitiesByIds).not.toHaveBeenCalled();
  });

  it('skips event and project lookups when no requested entity is visible', async () => {
    const db = createDatabaseMock([{ id: 'hidden' }]);

    expect(
      await getTimelineViewData(
        db as unknown as DatabaseAdapter,
        'default',
        ['hidden'],
        {} as never
      )
    ).toEqual({});
    expect(db.catalog.listEntityVersionsByIds).not.toHaveBeenCalled();
    expect(db.changeCase.listTimelineMembersByEntities).not.toHaveBeenCalled();
    expect(db.project.projects.listProjects).not.toHaveBeenCalled();
  });
});
