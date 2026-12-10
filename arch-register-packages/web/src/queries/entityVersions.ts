import { queryOptions, type QueryClient } from '@tanstack/react-query';
import { invalidateAuditQueries } from './audit';
import { entityKeys } from './entities';
import { invalidateEntityTimelineQueries } from './entityTimeline';
import { orpcClient } from '../lib/orpcClient';

export const entityVersionKeys = {
  all: ['entityVersions'] as const,
  list: (workspaceId: string, entityId: string) =>
    [...entityVersionKeys.all, workspaceId, entityId] as const
};

export const entityVersionsQuery = (workspaceId: string, entityId: string, enabled = false) =>
  queryOptions({
    queryKey: entityVersionKeys.list(workspaceId, entityId),
    queryFn: () =>
      orpcClient.entityVersions.list({ params: { workspace: workspaceId, id: entityId } }),
    enabled: !!workspaceId && !!entityId && enabled
  });

export const invalidateEntityVersionListQueries = async (
  queryClient: QueryClient,
  workspaceId: string,
  entityId: string
) => {
  await queryClient.invalidateQueries({ queryKey: entityVersionKeys.list(workspaceId, entityId) });
};

export const invalidateWorkspaceVersionActivityQueries = async (
  queryClient: QueryClient,
  workspaceId: string
) => {
  await Promise.all([
    invalidateAuditQueries(queryClient, workspaceId),
    invalidateEntityTimelineQueries(queryClient, workspaceId)
  ]);
};

export const invalidateEntityVersionQueries = async (
  queryClient: QueryClient,
  workspaceId: string,
  entityId: string
) => {
  await Promise.all([
    invalidateEntityVersionListQueries(queryClient, workspaceId, entityId),
    invalidateWorkspaceVersionActivityQueries(queryClient, workspaceId)
  ]);
};

// Bulk edits: per-entity version lists, but workspace audit/timeline only once
export const invalidateEntityVersionBatchQueries = async (
  queryClient: QueryClient,
  workspaceId: string,
  entityIds: Iterable<string>
) => {
  await Promise.all([
    ...[...entityIds].map(id => invalidateEntityVersionListQueries(queryClient, workspaceId, id)),
    invalidateWorkspaceVersionActivityQueries(queryClient, workspaceId)
  ]);
};

export const invalidatePromotedEntityVersion = async (
  queryClient: QueryClient,
  workspaceId: string,
  entityId: string
) => {
  await Promise.all([
    invalidateEntityVersionQueries(queryClient, workspaceId, entityId),
    queryClient.invalidateQueries({ queryKey: entityKeys.detail(workspaceId, entityId) })
  ]);
};
