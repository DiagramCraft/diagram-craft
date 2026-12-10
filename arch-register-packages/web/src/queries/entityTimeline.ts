import { queryOptions, type QueryClient } from '@tanstack/react-query';
import { orpcClient } from '../lib/orpcClient';

export const entityTimelineKeys = {
  all: ['entityTimeline'] as const,
  workspace: (workspaceId: string) => [...entityTimelineKeys.all, workspaceId] as const,
  batch: (workspaceId: string, entityIds: string[]) =>
    [...entityTimelineKeys.workspace(workspaceId), entityIds] as const
};

export const entityTimelineBatchQuery = (
  workspaceId: string,
  entityIds: string[],
  enabled = true
) =>
  queryOptions({
    queryKey: entityTimelineKeys.batch(workspaceId, entityIds),
    queryFn: () =>
      orpcClient.entities.timelineView({
        params: { workspace: workspaceId },
        body: { ids: entityIds }
      }),
    enabled: enabled && !!workspaceId && entityIds.length > 0,
    // Inactive batches are invalidated while the Timeline is unmounted; reload them on return
    refetchOnMount: true
  });

export const invalidateEntityTimelineQueries = async (
  queryClient: QueryClient,
  workspaceId: string
) => {
  await queryClient.invalidateQueries({ queryKey: entityTimelineKeys.workspace(workspaceId) });
};
