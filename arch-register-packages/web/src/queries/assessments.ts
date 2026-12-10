import { queryOptions, type QueryClient } from '@tanstack/react-query';
import type { AssessmentField } from '@arch-register/api-types/assessmentContract';
import type { AssessmentResponse } from '@arch-register/api-types/assessmentResponseContract';
import {
  computeAssessmentStatus,
  type AssessmentMode
} from '@arch-register/api-types/assessmentStatus';
import { invalidateAuditQueries } from './audit';
import { orpcClient } from '../lib/orpcClient';

export const assessmentKeys = {
  all: ['assessments'] as const,
  lists: () => [...assessmentKeys.all, 'list'] as const,
  list: (workspaceId: string) => [...assessmentKeys.lists(), workspaceId] as const,
  forEntity: (workspaceId: string, entityId: string) =>
    [...assessmentKeys.all, 'for-entity', workspaceId, entityId] as const,
  details: () => [...assessmentKeys.all, 'detail'] as const,
  detail: (workspaceId: string, assessmentId: string) =>
    [...assessmentKeys.details(), workspaceId, assessmentId] as const
};

export const assessmentResponseKeys = {
  all: ['assessment-responses'] as const,
  lists: () => [...assessmentResponseKeys.all, 'list'] as const,
  // Prefix of every cycle's key; use it for invalidation, never for reading or writing data
  list: (workspaceId: string, assessmentId: string) =>
    [...assessmentResponseKeys.lists(), workspaceId, assessmentId] as const,
  occurrence: (workspaceId: string, assessmentId: string, occurrence: number) =>
    [...assessmentResponseKeys.list(workspaceId, assessmentId), occurrence] as const
};

// Recurring assessments roll over server-side; keep open tabs from showing a stale cycle.
const assessmentRefreshOptions = {
  refetchInterval: 60_000,
  refetchOnWindowFocus: true
};

export const assessmentsQuery = (workspaceId: string, enabled = true) =>
  queryOptions({
    queryKey: assessmentKeys.list(workspaceId),
    queryFn: () => orpcClient.assessments.list({ params: { workspace: workspaceId } }),
    ...assessmentRefreshOptions,
    enabled: enabled && !!workspaceId
  });

export const entityAssessmentsQuery = (workspaceId: string, entityId: string) =>
  queryOptions({
    queryKey: assessmentKeys.forEntity(workspaceId, entityId),
    queryFn: () =>
      orpcClient.assessments.listForEntity({ params: { workspace: workspaceId, entityId } }),
    ...assessmentRefreshOptions,
    enabled: !!workspaceId && !!entityId
  });

/** Always bound to an explicit cycle so cached data cannot silently switch cycles on rollover. */
export const assessmentResponsesQuery = (
  workspaceId: string,
  assessmentId: string,
  occurrence: number
) =>
  queryOptions({
    queryKey: assessmentResponseKeys.occurrence(workspaceId, assessmentId, occurrence),
    queryFn: () =>
      orpcClient.assessmentResponses.list({
        params: { workspace: workspaceId, assessmentId },
        query: { occurrence }
      }),
    enabled: !!workspaceId && !!assessmentId
  });

/** Definition (fields, mode, entities) an ended cycle was answered under. */
export const assessmentCycleQuery = (
  workspaceId: string,
  assessmentId: string,
  occurrence: number,
  enabled = true
) =>
  queryOptions({
    queryKey: [...assessmentResponseKeys.all, 'cycle', workspaceId, assessmentId, occurrence],
    queryFn: () =>
      orpcClient.assessmentResponses.getCycle({
        params: { workspace: workspaceId, assessmentId },
        query: { occurrence }
      }),
    enabled: enabled && !!workspaceId && !!assessmentId
  });

export const invalidateAssessmentQueries = async (
  queryClient: QueryClient,
  workspaceId: string,
  assessmentId?: string
) => {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: assessmentKeys.list(workspaceId) }),
    queryClient.invalidateQueries({ queryKey: [...assessmentKeys.all, 'for-entity', workspaceId] }),
    ...(assessmentId
      ? [
          queryClient.invalidateQueries({
            queryKey: assessmentKeys.detail(workspaceId, assessmentId)
          })
        ]
      : []),
    invalidateAuditQueries(queryClient, workspaceId)
  ]);
};

export const invalidateAssessmentResponseQueries = async (
  queryClient: QueryClient,
  workspaceId: string,
  assessmentId: string
) =>
  Promise.all([
    queryClient.invalidateQueries({
      queryKey: assessmentResponseKeys.list(workspaceId, assessmentId)
    }),
    invalidateAssessmentQueries(queryClient, workspaceId, assessmentId)
  ]);

type AssessmentUser = { id?: string | null; display_name?: string | null } | null | undefined;

export type AssessmentResponseCacheContext = {
  previous?: AssessmentResponse[];
  occurrence: number;
};

export const updateAssessmentResponseCache = async (
  queryClient: QueryClient,
  workspaceId: string,
  assessmentId: string,
  fields: AssessmentField[],
  mode: AssessmentMode,
  user: AssessmentUser,
  entityId: string,
  values: Record<string, string | number | boolean | null>,
  occurrence: number
): Promise<AssessmentResponseCacheContext> => {
  const key = assessmentResponseKeys.occurrence(workspaceId, assessmentId, occurrence);
  await queryClient.cancelQueries({ queryKey: key });
  const previous = queryClient.getQueryData<AssessmentResponse[]>(key);
  queryClient.setQueryData<AssessmentResponse[]>(key, current => {
    const existing = current?.find(response => response.entity_id === entityId);
    const mergedValues: Record<string, string | number | boolean> = {
      ...(existing?.values ?? {})
    };
    for (const [fieldId, value] of Object.entries(values)) {
      if (value === null) delete mergedValues[fieldId];
      else mergedValues[fieldId] = value;
    }
    const nextEntry: AssessmentResponse = {
      id: existing?.id ?? entityId,
      entity_id: entityId,
      occurrence,
      values: mergedValues,
      status: computeAssessmentStatus(fields, mergedValues, mode),
      updated_at: new Date().toISOString(),
      updated_by: user?.id ?? existing?.updated_by ?? null,
      updated_by_name: user?.display_name ?? existing?.updated_by_name ?? null
    };
    const rest = (current ?? []).filter(response => response.entity_id !== entityId);
    return [...rest, nextEntry];
  });
  return { previous, occurrence };
};

export const restoreAssessmentResponseCache = (
  queryClient: QueryClient,
  workspaceId: string,
  assessmentId: string,
  context: AssessmentResponseCacheContext | undefined
) => {
  if (context?.previous) {
    queryClient.setQueryData(
      assessmentResponseKeys.occurrence(workspaceId, assessmentId, context.occurrence),
      context.previous
    );
  }
};
