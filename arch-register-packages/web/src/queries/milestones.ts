import { queryOptions, type QueryClient } from '@tanstack/react-query';
import { invalidateAuditQueries } from './audit';
import { invalidateChangeCaseDateQueries } from './changeCases';
import { entityKeys } from './entities';
import { invalidateEntityTimelineQueries } from './entityTimeline';
import { orpcClient } from '../lib/orpcClient';

export const milestoneKeys = {
  all: ['milestones'] as const,
  lists: () => [...milestoneKeys.all, 'list'] as const,
  workspaceLists: (workspaceId: string) => [...milestoneKeys.lists(), workspaceId] as const,
  list: (workspaceId: string, projectId?: string) =>
    [...milestoneKeys.workspaceLists(workspaceId), projectId ?? 'all'] as const,
  details: () => [...milestoneKeys.all, 'detail'] as const,
  detail: (workspaceId: string, milestoneId: string) =>
    [...milestoneKeys.details(), workspaceId, milestoneId] as const
};

export const milestonesQuery = (workspaceId: string, projectId?: string, enabled = true) =>
  queryOptions({
    queryKey: milestoneKeys.list(workspaceId, projectId),
    queryFn: () =>
      orpcClient.milestones.list({
        params: { workspace: workspaceId },
        query: { project_id: projectId }
      }),
    enabled: enabled && !!workspaceId,
    // Inactive lists are invalidated while their view is unmounted; reload them on return
    refetchOnMount: true
  });

export const invalidateMilestoneQueries = async (
  queryClient: QueryClient,
  workspaceId: string,
  milestoneId?: string
) => {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: milestoneKeys.workspaceLists(workspaceId) }),
    // Change cases, timelines and markers carry dates derived from milestones
    invalidateChangeCaseDateQueries(queryClient, workspaceId),
    invalidateEntityTimelineQueries(queryClient, workspaceId),
    queryClient.invalidateQueries({ queryKey: entityKeys.timelineMarkers(workspaceId) }),
    ...(milestoneId
      ? [
          queryClient.invalidateQueries({
            queryKey: milestoneKeys.detail(workspaceId, milestoneId)
          })
        ]
      : []),
    invalidateAuditQueries(queryClient, workspaceId)
  ]);
};
