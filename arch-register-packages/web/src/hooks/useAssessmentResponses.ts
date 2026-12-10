import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  assessmentResponsesQuery,
  invalidateAssessmentQueries,
  invalidateAssessmentResponseQueries,
  restoreAssessmentResponseCache,
  updateAssessmentResponseCache
} from '../queries/assessments';
import type { AssessmentField } from '@arch-register/api-types/assessmentContract';
import type { AssessmentMode } from '@arch-register/api-types/assessmentStatus';
import { orpcClient } from '../lib/orpcClient';
import { useAuth } from '../auth/AuthContext';
import { ApiError } from '../lib/http';
import { ASSESSMENT_OCCURRENCE_CONFLICT } from '@arch-register/api-types/assessmentResponseContract';

export const isAssessmentOccurrenceConflict = (error: unknown): boolean =>
  error instanceof ApiError &&
  error.status === 409 &&
  (error.data as { reason?: unknown } | undefined)?.reason === ASSESSMENT_OCCURRENCE_CONFLICT;

export const ASSESSMENT_CYCLE_CHANGED_MESSAGE =
  'This assessment moved to a new cycle. Your edit was not saved; the latest results have been loaded.';

export const useAssessmentResponses = (
  workspaceId: string,
  assessmentId: string,
  occurrence?: number
) => {
  return useQuery(assessmentResponsesQuery(workspaceId, assessmentId, occurrence));
};

export const useUpsertAssessmentResponse = (
  workspaceId: string,
  assessmentId: string,
  fields: AssessmentField[],
  mode: AssessmentMode,
  occurrence: number
) => {
  const queryClient = useQueryClient();
  const { user } = useAuth();

  return useMutation({
    mutationFn: ({
      entityId,
      values
    }: {
      entityId: string;
      values: Record<string, string | number | boolean | null>;
    }) =>
      orpcClient.assessmentResponses.upsert({
        params: { workspace: workspaceId, assessmentId, entityId },
        body: { values, expected_occurrence: occurrence }
      }),
    onMutate: async ({ entityId, values }) => {
      return updateAssessmentResponseCache(
        queryClient,
        workspaceId,
        assessmentId,
        fields,
        mode,
        user,
        entityId,
        values,
        occurrence
      );
    },
    onError: (_error, _variables, context) => {
      restoreAssessmentResponseCache(queryClient, workspaceId, assessmentId, context);
    },
    onSettled: async (_data, error) => {
      // A conflict means the cached assessment is stale; refresh it so the next save uses the new cycle
      if (isAssessmentOccurrenceConflict(error)) {
        await invalidateAssessmentQueries(queryClient, workspaceId, assessmentId);
      }
      await invalidateAssessmentResponseQueries(queryClient, workspaceId, assessmentId);
    }
  });
};
