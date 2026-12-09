import { QueryObserver } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EntityProject } from '@arch-register/api-types/projectEntityContract';
import { createQueryClient } from '../lib/queryClient';
import { entityProjectsQuery, invalidateProjectEntityMutation } from './projects';

const { listEntityProjects } = vi.hoisted(() => ({ listEntityProjects: vi.fn() }));

vi.mock('../lib/orpcClient', () => ({
  orpcClient: { projects: { listEntityProjects } }
}));

const projectMembership = (workspace: string, id: string): EntityProject => ({
  project: {
    id,
    public_id: 'PRJ-001',
    workspace,
    name: 'Portal Redesign',
    description: '',
    status: 'active',
    owner: null,
    color: null,
    start_date: null,
    target_date: null,
    pinned: false,
    file_count: 0,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    canEdit: true,
    canDelete: true,
    canManageFiles: true
  },
  entity_type: null
});

describe('entity Projects cache', () => {
  let queryClient: ReturnType<typeof createQueryClient>;

  beforeEach(() => {
    queryClient = createQueryClient();
    listEntityProjects.mockReset();
  });

  afterEach(() => {
    queryClient.clear();
  });

  it('refreshes an inactive list on return after a membership change in its workspace', async () => {
    const entity = { _uid: 'entity-a', _publicId: 'APP-001' };
    const otherEntity = { _uid: 'entity-b', _publicId: entity._publicId };
    const query = entityProjectsQuery('workspace-a', entity);
    const otherQuery = entityProjectsQuery('workspace-b', otherEntity);
    const addedProject = projectMembership('workspace-a', 'project-a');
    const otherProject = projectMembership('workspace-b', 'project-b');
    listEntityProjects
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([otherProject])
      .mockResolvedValueOnce([addedProject]);

    await queryClient.fetchQuery(query);
    await queryClient.fetchQuery(otherQuery);
    expect(queryClient.getQueryData(query.queryKey)).toEqual([]);
    expect(query.queryKey).toEqual(['entity-projects', 'workspace-a', entity._uid]);

    await invalidateProjectEntityMutation(queryClient, 'workspace-a', 'project-a', entity._uid);
    expect(queryClient.getQueryState(query.queryKey)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(otherQuery.queryKey)?.isInvalidated).toBe(false);
    expect(listEntityProjects).toHaveBeenCalledTimes(2);

    const observer = new QueryObserver(queryClient, query);
    const unsubscribe = observer.subscribe(() => {});
    await vi.waitFor(() => {
      expect(observer.getCurrentResult().data).toEqual([addedProject]);
    });
    unsubscribe();

    expect(listEntityProjects).toHaveBeenLastCalledWith({
      params: { workspace: 'workspace-a', entityId: 'APP-001' }
    });
    expect(queryClient.getQueryData(otherQuery.queryKey)).toEqual([otherProject]);

    const freshObserver = new QueryObserver(queryClient, query);
    const unsubscribeFresh = freshObserver.subscribe(() => {});
    expect(freshObserver.getCurrentResult().data).toEqual([addedProject]);
    expect(listEntityProjects).toHaveBeenCalledTimes(3);
    unsubscribeFresh();
  });

  it('waits for the entity detail result before making a request', () => {
    const observer = new QueryObserver(queryClient, entityProjectsQuery('workspace-a', undefined));
    const unsubscribe = observer.subscribe(() => {});

    expect(observer.getCurrentResult().fetchStatus).toBe('idle');
    expect(listEntityProjects).not.toHaveBeenCalled();
    unsubscribe();
  });
});
