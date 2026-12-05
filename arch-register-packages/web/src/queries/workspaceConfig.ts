import { queryOptions, type QueryClient, type QueryKey } from '@tanstack/react-query';
import type {
  TeamAssignmentInfo,
  WorkspaceTeamInput,
  SupportedCurrency,
  AssessmentType
} from '@arch-register/api-types/workspaceConfigContract';
import type {
  WorkspaceCapabilityConfiguration,
  WorkspaceCapabilityConfigurationInput
} from '@arch-register/api-types/workspaceCapabilityContract';
import type {
  EntityDrawerCatalog,
  EntityDrawerConfiguration
} from '@arch-register/api-types/entityDrawerConfiguration';
import { WorkspaceLifecycleState } from '@arch-register/api-types/workspaceContract';
import { orpcClient } from '../lib/orpcClient';
import { workspaceAnalyticsKeys } from './workspaceAnalytics';

/**
 * Query keys for workspace configuration. The `workspaceId` argument of every key, query and
 * mutation in this area is the workspace slug (the `workspace` route param), not a database id;
 * a mismatch silently creates a separate cache entry that mutations never refresh.
 *
 * Mutations must refresh these dependencies (see hooks/useWorkspaceConfig.ts):
 * - lifecycle states, teams: write own key, invalidate workspace analytics
 * - capability configurations: write list, invalidate entity drawer + catalog
 * - application access: invalidate accessible + configuration (awaited)
 * Note that `teams` is keyed by (slug, q, limit); writing `teams(slug)` only updates the
 * unfiltered query, other search variants are not refreshed.
 */
export const workspaceConfigKeys = {
  all: ['workspace-config'] as const,
  lifecycleStates: (workspaceId: string) =>
    [...workspaceConfigKeys.all, 'lifecycle-states', workspaceId] as const,
  teams: (workspaceId: string, q?: string, limit?: number) =>
    [...workspaceConfigKeys.all, 'teams', workspaceId, q ?? '', limit ?? null] as const,
  teamsForWorkspace: (workspaceId: string) =>
    [...workspaceConfigKeys.all, 'teams', workspaceId] as const,
  teamAssignments: (workspaceId: string) =>
    [...workspaceConfigKeys.all, 'team-assignments', workspaceId] as const,
  projectEntityTypes: (workspaceId: string) =>
    [...workspaceConfigKeys.all, 'project-entity-types', workspaceId] as const,
  assessmentTypes: (workspaceId: string) =>
    [...workspaceConfigKeys.all, 'assessment-types', workspaceId] as const,
  currencies: (workspaceId: string) =>
    [...workspaceConfigKeys.all, 'currencies', workspaceId] as const,
  capabilityConfigurations: (workspaceId: string) =>
    [...workspaceConfigKeys.all, 'capability-configurations', workspaceId] as const,
  entityDrawer: (workspaceId: string) =>
    [...workspaceConfigKeys.all, 'entity-drawer', workspaceId] as const,
  entityDrawerCatalog: (workspaceId: string) =>
    [...workspaceConfigKeys.all, 'entity-drawer-catalog', workspaceId] as const
};

export const applicationAccessKeys = {
  all: ['application-access'] as const,
  accessible: (workspaceId: string) =>
    [...applicationAccessKeys.all, 'accessible', workspaceId] as const,
  configuration: (workspaceId: string) =>
    [...applicationAccessKeys.all, 'configuration', workspaceId] as const
};

export const accessibleApplicationsQuery = (workspaceId: string, enabled = true) =>
  queryOptions({
    queryKey: applicationAccessKeys.accessible(workspaceId),
    queryFn: () => orpcClient.applications.accessible({ params: { workspace: workspaceId } }),
    enabled: enabled && !!workspaceId,
    staleTime: 0,
    refetchOnWindowFocus: true
  });

export const applicationAccessConfigurationQuery = (workspaceId: string, enabled = true) =>
  queryOptions({
    queryKey: applicationAccessKeys.configuration(workspaceId),
    queryFn: () => orpcClient.config.applicationAccess.list({ params: { workspace: workspaceId } }),
    enabled: enabled && !!workspaceId,
    staleTime: 30 * 1000
  });

export const lifecycleStatesQuery = (workspaceId: string, enabled = true) =>
  queryOptions({
    queryKey: workspaceConfigKeys.lifecycleStates(workspaceId),
    queryFn: () => orpcClient.config.lifecycleStates.list({ params: { workspace: workspaceId } }),
    enabled: enabled && !!workspaceId,
    staleTime: 5 * 60 * 1000
  });

export const teamsQuery = (
  workspaceId: string,
  options: { q?: string; limit?: number } = {},
  enabled = true
) =>
  queryOptions({
    queryKey: workspaceConfigKeys.teams(workspaceId, options.q, options.limit),
    queryFn: () =>
      orpcClient.config.teams.list({
        params: { workspace: workspaceId },
        query: { q: options.q, limit: options.limit }
      }),
    enabled: enabled && !!workspaceId,
    staleTime: 5 * 60 * 1000
  });

export const teamAssignmentsQuery = (workspaceId: string, enabled = true) =>
  queryOptions({
    queryKey: workspaceConfigKeys.teamAssignments(workspaceId),
    queryFn: () => orpcClient.config.teamAssignments.list({ params: { workspace: workspaceId } }),
    enabled: enabled && !!workspaceId,
    staleTime: 2 * 60 * 1000
  });

export const projectEntityTypesQuery = (workspaceId: string, enabled = true) =>
  queryOptions({
    queryKey: workspaceConfigKeys.projectEntityTypes(workspaceId),
    queryFn: () =>
      orpcClient.config.projectEntityTypes.list({ params: { workspace: workspaceId } }),
    enabled: enabled && !!workspaceId,
    staleTime: 5 * 60 * 1000
  });

export const assessmentTypesQuery = (workspaceId: string, enabled = true) =>
  queryOptions({
    queryKey: workspaceConfigKeys.assessmentTypes(workspaceId),
    queryFn: () => orpcClient.config.assessmentTypes.list({ params: { workspace: workspaceId } }),
    enabled: enabled && !!workspaceId,
    staleTime: 5 * 60 * 1000
  });

export const currenciesQuery = (workspaceId: string, enabled = true) =>
  queryOptions({
    queryKey: workspaceConfigKeys.currencies(workspaceId),
    queryFn: () => orpcClient.config.currencies.list({ params: { workspace: workspaceId } }),
    enabled: enabled && !!workspaceId,
    staleTime: 5 * 60 * 1000
  });

export const workspaceCapabilityConfigurationsQuery = (workspaceId: string, enabled = true) =>
  queryOptions({
    queryKey: workspaceConfigKeys.capabilityConfigurations(workspaceId),
    queryFn: () =>
      orpcClient.config.capabilityConfigurations.list({ params: { workspace: workspaceId } }),
    enabled: enabled && !!workspaceId,
    staleTime: 5 * 60 * 1000
  });

export const entityDrawerConfigurationQuery = (workspaceId: string, enabled = true) =>
  queryOptions({
    queryKey: workspaceConfigKeys.entityDrawer(workspaceId),
    queryFn: () => orpcClient.config.entityDrawer.get({ params: { workspace: workspaceId } }),
    enabled: enabled && !!workspaceId,
    staleTime: 5 * 60 * 1000
  });

export const entityDrawerCatalogQuery = (workspaceId: string, enabled = true) =>
  queryOptions({
    queryKey: workspaceConfigKeys.entityDrawerCatalog(workspaceId),
    queryFn: () => orpcClient.config.entityDrawer.catalog({ params: { workspace: workspaceId } }),
    enabled: enabled && !!workspaceId,
    staleTime: 5 * 60 * 1000
  });

/**
 * Refreshes both application-access caches. Returns the promise so mutations can await it and
 * the UI never renders a stale access policy after the mutation settles.
 */
export const invalidateApplicationAccess = (queryClient: QueryClient, workspaceSlug: string) =>
  Promise.all([
    queryClient.invalidateQueries({ queryKey: applicationAccessKeys.accessible(workspaceSlug) }),
    queryClient.invalidateQueries({ queryKey: applicationAccessKeys.configuration(workspaceSlug) })
  ]);

/**
 * Entity drawer configuration and catalog are derived from capability configurations, so both
 * must be refetched whenever a capability configuration changes.
 */
export const invalidateEntityDrawer = (queryClient: QueryClient, workspaceSlug: string) =>
  Promise.all([
    queryClient.invalidateQueries({
      queryKey: workspaceConfigKeys.entityDrawerCatalog(workspaceSlug)
    }),
    queryClient.invalidateQueries({ queryKey: workspaceConfigKeys.entityDrawer(workspaceSlug) })
  ]);

/**
 * Publishes a full mutation response to the cache. Any in-flight read for the same key is
 * cancelled first, so a stale response cannot overwrite the saved value when it settles.
 */
export const setWorkspaceConfigData = async <T>(
  queryClient: QueryClient,
  key: QueryKey,
  value: T
) => {
  await queryClient.cancelQueries({ queryKey: key, exact: true });
  queryClient.setQueryData(key, value);
};

export const refreshTeamQueriesAfterReplace = async (
  queryClient: QueryClient,
  workspaceId: string,
  teams: unknown
) => {
  const unfilteredKey = workspaceConfigKeys.teams(workspaceId);
  await setWorkspaceConfigData(queryClient, unfilteredKey, teams);
  return queryClient.invalidateQueries({
    queryKey: workspaceConfigKeys.teamsForWorkspace(workspaceId),
    predicate: query =>
      query.queryKey[3] !== unfilteredKey[3] || query.queryKey[4] !== unfilteredKey[4]
  });
};

export const invalidateWorkspaceAnalyticsAfterConfigChange = (
  queryClient: QueryClient,
  workspaceId: string
) => queryClient.invalidateQueries({ queryKey: workspaceAnalyticsKeys.workspace(workspaceId) });

export type WorkspaceConfigMutation =
  | WorkspaceLifecycleState[]
  | WorkspaceTeamInput[]
  | Array<Pick<TeamAssignmentInfo, 'team_id' | 'user_id' | 'role'>>
  | Array<Pick<AssessmentType, 'id' | 'name'> & { sort_order?: number }>
  | { currencies: SupportedCurrency[]; default_currency: string }
  | WorkspaceCapabilityConfigurationInput;

export type WorkspaceCapabilityConfigurationResult = WorkspaceCapabilityConfiguration;
export type EntityDrawerConfigurationResult = EntityDrawerConfiguration;
export type EntityDrawerCatalogResult = EntityDrawerCatalog;
