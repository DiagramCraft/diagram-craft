import { useQueries } from '@tanstack/react-query';
import type { TimelineViewData } from '@arch-register/api-types/entityContract';
import { entityTimelineBatchQuery } from '../queries/entityTimeline';

const TIMELINE_BATCH_SIZE = 200;

const chunk = <T>(values: T[], size: number): T[][] => {
  const chunks: T[][] = [];
  for (let index = 0; index < values.length; index += size) {
    chunks.push(values.slice(index, index + size));
  }
  return chunks;
};

export const useEntityTimeline = (workspaceId: string, entityIds: string[], enabled = true) => {
  const sortedIds = [...new Set(entityIds)].sort();
  const batches = chunk(sortedIds, TIMELINE_BATCH_SIZE);
  const queries = useQueries({
    queries: batches.map(ids => entityTimelineBatchQuery(workspaceId, ids, enabled))
  });

  const data: Record<string, TimelineViewData> = {};
  for (const query of queries) {
    Object.assign(data, query.data ?? {});
  }

  const activeQueries = enabled && workspaceId ? queries : [];
  const failedBatches = activeQueries.filter(
    query => query.isError && query.fetchStatus === 'idle'
  );

  return {
    data,
    isLoading: activeQueries.some(
      query => query.fetchStatus !== 'idle' && (query.data === undefined || query.isError)
    ),
    hasFailedBatches: failedBatches.length > 0,
    retryFailedBatches: () =>
      Promise.all(failedBatches.map(query => query.refetch({ cancelRefetch: false })))
  };
};
