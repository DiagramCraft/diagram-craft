import { useQuery, useMutation, useQueryClient, type QueryClient } from '@tanstack/react-query';
import type {
  ApplicationAccessPolicyInput,
  TeamAssignmentInfo,
  WorkspaceTeamInput,
  SupportedCurrency,
  AssessmentType
} from '@arch-register/api-types/workspaceConfigContract';
import type { WorkspaceApplicationId } from '@arch-register/api-types/workspaceConfigContract';
import type { WorkspaceCapabilityConfigurationInput } from '@arch-register/api-types/workspaceCapabilityContract';
import type { EntityDrawerConfiguration } from '@arch-register/api-types/entityDrawerConfiguration';
import { WorkspaceLifecycleState } from '@arch-register/api-types/workspaceContract';
import { orpcClient } from '../lib/orpcClient';
import {
  assessmentTypesQuery,
  accessibleApplicationsQuery,
  applicationAccessConfigurationQuery,
  applicationAccessKeys,
  currenciesQuery,
  invalidateWorkspaceAnalyticsAfterConfigChange,
  lifecycleStatesQuery,
  projectEntityTypesQuery,
  refreshTeamQueriesAfterReplace,
  setWorkspaceConfigCache,
  teamAssignmentsQuery,
  teamsQuery,
  workspaceCapabilityConfigurationsQuery,
  entityDrawerCatalogQuery,
  entityDrawerConfigurationQuery,
  workspaceConfigKeys as workspaceConfigKeysFromQueries
} from '../queries/workspaceConfig';

export const workspaceConfigKeys = workspaceConfigKeysFromQueries;

// Hook for fetching lifecycle states
export const useLifecycleStates = (workspaceSlug: string, enabled = true) => {
  return useQuery(lifecycleStatesQuery(workspaceSlug, enabled));
};

export const useTeams = (
  workspaceSlug: string,
  enabled = true,
  options: { q?: string; limit?: number } = {}
) => {
  return useQuery(teamsQuery(workspaceSlug, options, enabled));
};

export const useTeamAssignments = (workspaceSlug: string, enabled = true) => {
  return useQuery(teamAssignmentsQuery(workspaceSlug, enabled));
};

// Hook for updating lifecycle states
export const useUpdateLifecycleStates = (workspaceId: string) => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (states: WorkspaceLifecycleState[]) =>
      orpcClient.config.lifecycleStates.replace({
        params: { workspace: workspaceId },
        body: { states }
      }),
    onSuccess: updatedStates => {
      // Update the cache with the new states
      setWorkspaceConfigCache(
        queryClient,
        workspaceConfigKeys.lifecycleStates(workspaceId),
        updatedStates
      );
      void invalidateWorkspaceAnalyticsAfterConfigChange(queryClient, workspaceId);
    }
  });
};

export const useUpdateTeams = (workspaceId: string) => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (teams: WorkspaceTeamInput[]) =>
      orpcClient.config.teams.replace({
        params: { workspace: workspaceId },
        body: { teams }
      }),
    onSuccess: updatedTeams => {
      void refreshTeamQueriesAfterReplace(queryClient, workspaceId, updatedTeams);
      void invalidateWorkspaceAnalyticsAfterConfigChange(queryClient, workspaceId);
    }
  });
};

export const useUpdateTeamAssignments = (workspaceId: string) => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (assignments: Array<Pick<TeamAssignmentInfo, 'team_id' | 'user_id' | 'role'>>) =>
      orpcClient.config.teamAssignments.replace({
        params: { workspace: workspaceId },
        body: { assignments }
      }),
    onSuccess: updatedAssignments => {
      setWorkspaceConfigCache(
        queryClient,
        workspaceConfigKeys.teamAssignments(workspaceId),
        updatedAssignments
      );
    }
  });
};

export const useProjectEntityTypes = (workspaceSlug: string, enabled = true) => {
  return useQuery(projectEntityTypesQuery(workspaceSlug, enabled));
};

export const useAssessmentTypes = (workspaceSlug: string, enabled = true) => {
  return useQuery(assessmentTypesQuery(workspaceSlug, enabled));
};

export const useUpdateAssessmentTypes = (workspaceSlug: string) => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (types: Array<Pick<AssessmentType, 'id' | 'name'> & { sort_order?: number }>) =>
      orpcClient.config.assessmentTypes.replace({
        params: { workspace: workspaceSlug },
        body: { types }
      }),
    onSuccess: value => {
      setWorkspaceConfigCache(
        queryClient,
        workspaceConfigKeys.assessmentTypes(workspaceSlug),
        value
      );
    }
  });
};

export const useSupportedCurrencies = (workspaceSlug: string, enabled = true) =>
  useQuery(currenciesQuery(workspaceSlug, enabled));

export const useWorkspaceCapabilityConfigurations = (workspaceSlug: string, enabled = true) =>
  useQuery(workspaceCapabilityConfigurationsQuery(workspaceSlug, enabled));

export const useEntityDrawerConfiguration = (workspaceSlug: string, enabled = true) =>
  useQuery(entityDrawerConfigurationQuery(workspaceSlug, enabled));

export const useEntityDrawerCatalog = (workspaceSlug: string, enabled = true) =>
  useQuery(entityDrawerCatalogQuery(workspaceSlug, enabled));

export const useUpdateEntityDrawerConfiguration = (workspaceId: string) => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (configuration: EntityDrawerConfiguration) =>
      orpcClient.config.entityDrawer.update({
        params: { workspace: workspaceId },
        body: configuration
      }),
    onSuccess: value => {
      setWorkspaceConfigCache(queryClient, workspaceConfigKeys.entityDrawer(workspaceId), value);
    }
  });
};

export const useResetEntityDrawerConfiguration = (workspaceId: string) => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => orpcClient.config.entityDrawer.reset({ params: { workspace: workspaceId } }),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: workspaceConfigKeys.entityDrawer(workspaceId)
      });
    }
  });
};

export const useAccessibleApplications = (workspaceSlug: string, enabled = true) =>
  useQuery(accessibleApplicationsQuery(workspaceSlug, enabled));

export const useApplicationAccessConfiguration = (workspaceSlug: string, enabled = true) =>
  useQuery(applicationAccessConfigurationQuery(workspaceSlug, enabled));

export const useUpdateApplicationAccessPolicy = (workspaceId: string) => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({
      applicationId,
      policy
    }: {
      applicationId: Exclude<WorkspaceApplicationId, 'home'>;
      policy: ApplicationAccessPolicyInput;
    }) =>
      orpcClient.config.applicationAccess.update({
        params: { workspace: workspaceId, applicationId },
        body: policy
      }),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: applicationAccessKeys.accessible(workspaceId) }),
        queryClient.invalidateQueries({
          queryKey: applicationAccessKeys.configuration(workspaceId)
        })
      ]);
    }
  });
};

export const useResetApplicationAccessPolicy = (workspaceId: string) => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (applicationId: Exclude<WorkspaceApplicationId, 'home'>) =>
      orpcClient.config.applicationAccess.reset({
        params: { workspace: workspaceId, applicationId }
      }),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: applicationAccessKeys.accessible(workspaceId) }),
        queryClient.invalidateQueries({
          queryKey: applicationAccessKeys.configuration(workspaceId)
        })
      ]);
    }
  });
};

export const updateCapabilityConfigurationList = <T extends { type: string }>(
  queryClient: QueryClient,
  workspaceId: string,
  update: (list: T[]) => T[]
) => {
  const key = workspaceConfigKeys.capabilityConfigurations(workspaceId);
  const current = queryClient.getQueryData(key);
  if (Array.isArray(current)) {
    setWorkspaceConfigCache(queryClient, key, update(current as T[]));
  } else {
    // Never fabricate a snapshot; fetch the authoritative list instead
    void queryClient.invalidateQueries({ queryKey: key });
  }
};

export const useUpdateWorkspaceCapabilityConfiguration = (workspaceId: string, type: string) => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: WorkspaceCapabilityConfigurationInput) =>
      orpcClient.config.capabilityConfigurations.upsert({
        params: { workspace: workspaceId, type },
        body: input
      }),
    onSuccess: value => {
      updateCapabilityConfigurationList(queryClient, workspaceId, list => [
        ...list.filter(configuration => configuration.type !== value.type),
        value
      ]);
      void queryClient.invalidateQueries({
        queryKey: workspaceConfigKeys.entityDrawerCatalog(workspaceId)
      });
      void queryClient.invalidateQueries({
        queryKey: workspaceConfigKeys.entityDrawer(workspaceId)
      });
    }
  });
};

export const useDeleteWorkspaceCapabilityConfiguration = (workspaceId: string, type: string) => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () =>
      orpcClient.config.capabilityConfigurations.remove({
        params: { workspace: workspaceId, type }
      }),
    onSuccess: () => {
      updateCapabilityConfigurationList(queryClient, workspaceId, list =>
        list.filter(configuration => configuration.type !== type)
      );
      void queryClient.invalidateQueries({
        queryKey: workspaceConfigKeys.entityDrawerCatalog(workspaceId)
      });
      void queryClient.invalidateQueries({
        queryKey: workspaceConfigKeys.entityDrawer(workspaceId)
      });
    }
  });
};

export const useUpdateSupportedCurrencies = (workspaceSlug: string) => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { currencies: SupportedCurrency[]; default_currency: string }) =>
      orpcClient.config.currencies.replace({
        params: { workspace: workspaceSlug },
        body: input
      }),
    onSuccess: value => {
      setWorkspaceConfigCache(queryClient, workspaceConfigKeys.currencies(workspaceSlug), value);
    }
  });
};

// Combined hook for workspace config
export const useWorkspaceConfig = (workspaceSlug: string, enabled = true) => {
  const lifecycleStates = useLifecycleStates(workspaceSlug, enabled);
  const teams = useTeams(workspaceSlug, enabled);
  const teamAssignments = useTeamAssignments(workspaceSlug, enabled);
  const projectEntityTypes = useProjectEntityTypes(workspaceSlug, enabled);
  const assessmentTypes = useAssessmentTypes(workspaceSlug, enabled);
  const currencies = useSupportedCurrencies(workspaceSlug, enabled);

  return {
    lifecycleStates: lifecycleStates.data ?? [],
    teams: teams.data ?? [],
    teamAssignments: teamAssignments.data ?? [],
    projectEntityTypes: projectEntityTypes.data ?? [],
    assessmentTypes: assessmentTypes.data ?? [],
    currencies: currencies.data ?? { currencies: [], default_currency: 'USD' },
    isLoading:
      lifecycleStates.isLoading ||
      teams.isLoading ||
      teamAssignments.isLoading ||
      projectEntityTypes.isLoading ||
      assessmentTypes.isLoading ||
      currencies.isLoading,
    isError:
      lifecycleStates.isError ||
      teams.isError ||
      teamAssignments.isError ||
      projectEntityTypes.isError ||
      assessmentTypes.isError ||
      currencies.isError
  };
};
