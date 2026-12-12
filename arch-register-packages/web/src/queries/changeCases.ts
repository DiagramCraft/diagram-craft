import { queryOptions, type QueryClient } from '@tanstack/react-query';
import { invalidateAuditQueries } from './audit';
import { invalidateEntityTimelineQueries } from './entityTimeline';
import { orpcClient } from '../lib/orpcClient';

export const changeCaseKeys = {
  all: ['changeCases'] as const,
  byProject: (workspaceId: string, projectId: string) =>
    [...changeCaseKeys.all, 'by-project', workspaceId, projectId] as const,
  byEntity: (workspaceId: string, entityId: string) =>
    [...changeCaseKeys.all, 'by-entity', workspaceId, entityId] as const,
  byRelation: (workspaceId: string, relationId: string) =>
    [...changeCaseKeys.all, 'by-relation', workspaceId, relationId] as const,
  detail: (workspaceId: string, caseId: string) =>
    [...changeCaseKeys.all, 'detail', workspaceId, caseId] as const,
  applyConflicts: (workspaceId: string, caseId: string) =>
    [...changeCaseKeys.all, 'apply-conflicts', workspaceId, caseId] as const
};

export const changeCasesByProjectQuery = (workspaceId: string, projectId: string, enabled = true) =>
  queryOptions({
    queryKey: changeCaseKeys.byProject(workspaceId, projectId),
    queryFn: () =>
      orpcClient.changeCases.listByProject({ params: { workspace: workspaceId, id: projectId } }),
    enabled: enabled && !!workspaceId && !!projectId,
    refetchOnMount: true
  });

export const changeCasesByEntityQuery = (workspaceId: string, entityId: string, enabled = true) =>
  queryOptions({
    queryKey: changeCaseKeys.byEntity(workspaceId, entityId),
    queryFn: () =>
      orpcClient.changeCases.listByEntity({ params: { workspace: workspaceId, id: entityId } }),
    enabled: enabled && !!workspaceId && !!entityId,
    refetchOnMount: true
  });

export const changeCasesByRelationQuery = (
  workspaceId: string,
  relationId: string,
  enabled = true
) =>
  queryOptions({
    queryKey: changeCaseKeys.byRelation(workspaceId, relationId),
    queryFn: () =>
      orpcClient.changeCases.listByRelation({ params: { workspace: workspaceId, id: relationId } }),
    enabled: enabled && !!workspaceId && !!relationId,
    refetchOnMount: true
  });

export const changeCaseQuery = (
  workspaceId: string,
  projectId: string,
  caseId: string,
  enabled = true
) =>
  queryOptions({
    queryKey: changeCaseKeys.detail(workspaceId, caseId),
    queryFn: () =>
      orpcClient.changeCases.get({
        params: { workspace: workspaceId, id: projectId, caseId }
      }),
    enabled: enabled && !!workspaceId && !!projectId && !!caseId,
    refetchOnMount: true
  });

export const changeCaseApplyConflictsQuery = (
  workspaceId: string,
  projectId: string,
  caseId: string,
  enabled = true
) =>
  queryOptions({
    queryKey: changeCaseKeys.applyConflicts(workspaceId, caseId),
    queryFn: () =>
      orpcClient.changeCases.checkApplyConflicts({
        params: { workspace: workspaceId, id: projectId, caseId }
      }),
    enabled: enabled && !!workspaceId && !!projectId && !!caseId
  });

// For changes made outside a case, e.g. to a milestone, that move the dates of any number of cases
export const invalidateChangeCaseDateQueries = async (
  queryClient: QueryClient,
  workspaceId: string
) => {
  await Promise.all(
    ['by-project', 'by-entity', 'by-relation', 'detail'].map(family =>
      queryClient.invalidateQueries({ queryKey: [...changeCaseKeys.all, family, workspaceId] })
    )
  );
};

export const invalidateChangeCaseQueries = async (
  queryClient: QueryClient,
  workspaceId: string,
  projectId: string,
  caseId?: string,
  entityId?: string
) => {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: changeCaseKeys.byProject(workspaceId, projectId) }),
    invalidateAuditQueries(queryClient, workspaceId),
    invalidateEntityTimelineQueries(queryClient, workspaceId),
    ...(caseId
      ? [
          queryClient.invalidateQueries({ queryKey: changeCaseKeys.detail(workspaceId, caseId) }),
          queryClient.invalidateQueries({
            queryKey: changeCaseKeys.applyConflicts(workspaceId, caseId)
          })
        ]
      : []),
    ...(entityId
      ? [
          queryClient.invalidateQueries({
            queryKey: changeCaseKeys.byEntity(workspaceId, entityId)
          }),
          // Members are keyed by record id, so the id may belong to a relation
          queryClient.invalidateQueries({
            queryKey: changeCaseKeys.byRelation(workspaceId, entityId)
          })
        ]
      : [])
  ]);
};
