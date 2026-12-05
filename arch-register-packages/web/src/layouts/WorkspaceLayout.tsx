import { useState, useCallback, useMemo, useEffect } from 'react';
import { isArchivedProject } from '../lib/projectStatus';
import { Outlet, getRouteApi, useNavigate, useMatches, useRouter } from '@tanstack/react-router';
import { useQueryClient } from '@tanstack/react-query';
import { DndProvider } from 'react-dnd';
import { HTML5Backend } from 'react-dnd-html5-backend';
import styles from './WorkspaceLayout.module.css';
import sidePanelStyles from '../shell/SidePanel.module.css';
import { TopBar } from '../shell/TopBar';
import { NavRail, type NavRailItem } from '@diagram-craft/app-components/NavRail';
import { AddWorkspaceDialog } from '../dialogs/AddWorkspaceDialog';
import { AddEntityDialog } from '../dialogs/AddEntityDialog';
import { AddProjectDialog } from '../dialogs/AddProjectDialog';
import { useWorkspaces } from '../hooks/useWorkspaces';
import { isDemoMode } from '../lib/demoMode';
import { invalidateProjectList } from '../queries/projects';
import { invalidateWorkspaceList } from '../queries/workspaces';
import { useSchemas } from '../hooks/useSchemas';
import { useRelationSchemas } from '../hooks/useRelationSchemas';
import { useEnums } from '../hooks/useEnums';
import { useFieldGroups } from '../hooks/useFieldGroups';
import { useCategories } from '../hooks/useCategories';
import { useProjects } from '../hooks/useProjects';
import { useWorkspaceConfig } from '../hooks/useWorkspaceConfig';
import { useAiConfig } from '../hooks/useAiConfig';
import { useGovernanceTaskCount } from '../hooks/useGovernance';
import { useWorkspaceAuthorization } from '../auth/WorkspaceAuthorizationContext';
import { WorkspaceContext } from './WorkspaceContext';
import { RouteContentBoundary } from '../routes/RouteContentBoundary';
import { AppErrorState } from '../components/AppErrorState';
import { WorkspaceDetailLayout } from './WorkspaceDetailLayout';
import { EntityDrawer } from '../sections/entities/entityDrawer/EntityDrawer';
import { PlannedChangeDrawer } from '../sections/entities/entityDrawer/PlannedChangeDrawer';
import { ContentNodeDrawer } from '../sections/search/ContentNodeDrawer';
import { ProjectDrawer } from '../sections/projects/ProjectDrawer';
import { GovernanceCaseDrawer } from '../sections/governance/GovernanceCaseDrawer';
import {
  EntityDrawerStackProvider,
  useEntityDrawer
} from '../sections/entities/entityDrawer/useEntityDrawer';
import {
  navigateFromRailItem,
  navigateToApp,
  resolveWorkspaceShellDescriptor
} from './workspaceShellDescriptors';
import {
  appAccentStyle,
  buildAppDefinitions,
  getAppDefinition,
  railItemToAppId
} from '../shell/appShellRegistry';
import { useApplications } from '../hooks/useApplications';
import { useApplicationDashboardManager } from '../shell/ApplicationDashboardManager';
import type { AppDefinition, AppId, WorkspaceRailItemId } from '../shell/shellTypes';
import { getWorkspaceShellBuilder } from '../routes/workspace/workspaceShellRoute';
import { useAccessibleApplications } from '../hooks/useWorkspaceConfig';
import { settingsSectionTarget } from '../routes/settingsNavigation';
import {
  asEntityPublicId,
  asProjectPublicId,
  entityDetailRoute,
  projectDetailRoute
} from '../routes/publicObjectRoutes';

const routeApi = getRouteApi('/authenticated/$workspaceSlug');

export const WorkspaceLayout = () => {
  const { workspaceSlug } = routeApi.useParams();
  const navigate = useNavigate();
  const router = useRouter();
  const queryClient = useQueryClient();
  const matches = useMatches();

  const [query, setQuery] = useState('');
  const [addWsOpen, setAddWsOpen] = useState(false);
  const [addEntityOpen, setAddEntityOpen] = useState(false);
  const [addEntitySchemaId, setAddEntitySchemaId] = useState<string | null>(null);
  const [addProjectOpen, setAddProjectOpen] = useState(false);

  const openAddEntityDialog = useCallback((preselectedSchemaId: string | null = null) => {
    setAddEntitySchemaId(preselectedSchemaId);
    setAddEntityOpen(true);
  }, []);

  const {
    data: workspaces = [],
    error: workspacesError,
    isLoading: isLoadingWorkspaces
  } = useWorkspaces();
  const ws = workspaces.find(w => w.url_slug === workspaceSlug) ?? null;

  const { data: schemas = [], error: schemasError } = useSchemas(workspaceSlug, !!workspaceSlug);
  const { data: relationSchemas = [], error: relationSchemasError } = useRelationSchemas(
    workspaceSlug,
    !!workspaceSlug
  );
  const { data: enums = [], error: enumsError } = useEnums(workspaceSlug, !!workspaceSlug);
  const { data: fieldGroups = [], error: fieldGroupsError } = useFieldGroups(
    workspaceSlug,
    !!workspaceSlug
  );
  const { data: categories = [], error: categoriesError } = useCategories(
    workspaceSlug,
    !!workspaceSlug
  );
  const { data: projects = [], error: projectsError } = useProjects(workspaceSlug);
  const { lifecycleStates, teams, projectEntityTypes, assessmentTypes, currencies, baselines } =
    useWorkspaceConfig(workspaceSlug, !!workspaceSlug);
  const lifecycleBaseline = baselines.lifecycleStates;
  const assessmentBaseline = baselines.assessmentTypes;
  const currenciesBaseline = baselines.currencies;
  const { data: aiConfig } = useAiConfig(workspaceSlug, !!workspaceSlug);
  const { data: applicationAccess, error: applicationAccessError } = useAccessibleApplications(
    workspaceSlug,
    !!workspaceSlug
  );
  const { data: applications, error: applicationsError } = useApplications(
    workspaceSlug,
    !!workspaceSlug
  );
  const apps = useMemo(() => buildAppDefinitions(applications), [applications]);

  const {
    canManageWorkspaces,
    canAdministerWorkspace,
    canViewSchemas,
    canEditSchemas,
    canManageTeams,
    canViewAudit,
    canCreateProjects,
    canCreateEntities,
    canManageMembers,
    canManageJobs,
    canManageViews,
    canManageDashboard,
    canManageAdminViews,
    canManageGlobalRoles
  } = useWorkspaceAuthorization(ws?.id);

  const availableSettingsSections = useMemo(
    () => [
      ...(canManageWorkspaces
        ? [
            'general',
            'currencies',
            'assessment-types',
            'danger',
            'export-import',
            'documents',
            'query-console'
          ]
        : []),
      ...(canManageWorkspaces || canAdministerWorkspace || canManageDashboard
        ? ['applications-capabilities']
        : []),
      ...(canManageTeams ? ['lifecycle-owners', 'teams'] : []),
      ...(canViewSchemas ? ['model-overview', 'schemas', 'schema-validation', 'conformance'] : []),
      ...(canManageMembers ? ['roles', 'members'] : []),
      ...(canAdministerWorkspace ? ['api-tokens'] : []),
      ...(canManageWorkspaces ? ['ai', 'workflows', 'public-catalog'] : []),
      ...(canManageJobs && !isDemoMode ? ['webhooks', 'automation', 'jobs'] : []),
      ...(canViewAudit || canManageWorkspaces ? ['analytics', 'audit'] : []),
      ...((canViewAudit || canManageWorkspaces) && !isDemoMode ? ['integration-sync'] : [])
    ],
    [
      canManageWorkspaces,
      canManageTeams,
      canViewSchemas,
      canManageMembers,
      canAdministerWorkspace,
      canViewAudit,
      canManageJobs,
      canManageDashboard
    ]
  );

  const defaultSettingsSection = availableSettingsSections[0] ?? null;

  const handleRailPick = useCallback(
    (id: WorkspaceRailItemId) => {
      navigateFromRailItem(id, { navigate, workspaceSlug, projects, apps });
    },
    [apps, navigate, projects, workspaceSlug]
  );

  const handlePickApp = useCallback(
    (id: AppId) => {
      navigateToApp(id, { navigate, workspaceSlug, apps });
    },
    [apps, navigate, workspaceSlug]
  );

  const handlePickWs = useCallback(
    (wsId: string) => {
      const target = workspaces.find(w => w.id === wsId);
      if (target) {
        navigate({ to: '/$workspaceSlug', params: { workspaceSlug: target.url_slug } });
      }
    },
    [navigate, workspaces]
  );

  const handleQuerySubmit = useCallback(
    (nextQuery: string) => {
      const trimmed = nextQuery.trim();
      if (trimmed !== '') {
        navigate({
          to: '/$workspaceSlug/search',
          params: { workspaceSlug },
          search: { q: trimmed }
        });
      }
    },
    [navigate, workspaceSlug]
  );

  const handleOpenSettings = useCallback(() => {
    if (defaultSettingsSection) {
      navigate(settingsSectionTarget(workspaceSlug, defaultSettingsSection));
    }
  }, [defaultSettingsSection, navigate, workspaceSlug]);

  const handleOpenGlobalSettings = useCallback(() => {
    navigate({
      to: '/$workspaceSlug/settings/global',
      params: { workspaceSlug }
    });
  }, [navigate, workspaceSlug]);

  const { data: governanceTaskCount } = useGovernanceTaskCount(workspaceSlug, !!workspaceSlug);

  const enabledApps = useMemo(
    () =>
      apps.filter(app => {
        const accessibleApplicationIds = new Set(
          applicationAccess?.accessible_application_ids ?? ['home']
        );
        return accessibleApplicationIds.has(app.applicationId);
      }),
    [apps, applicationAccess?.accessible_application_ids]
  );

  const contextValue = useMemo(
    () => ({
      workspace: ws,
      workspaceSlug,
      schemas,
      relationSchemas,
      enums,
      fieldGroups,
      categories,
      projects,
      lifecycleStates,
      teams,
      projectEntityTypes,
      assessmentTypes,
      currencies,
      configBaselines: {
        lifecycleStates: lifecycleBaseline,
        assessmentTypes: assessmentBaseline,
        currencies: currenciesBaseline
      },
      permissions: {
        canManageWorkspaces,
        canAdministerWorkspace,
        canViewSchemas,
        canEditSchemas,
        canManageTeams,
        canViewAudit,
        canCreateProjects,
        canCreateEntities,
        canManageMembers,
        canManageJobs,
        canManageViews,
        canManageDashboard,
        canManageAdminViews
      },
      availableSettingsSections,
      defaultSettingsSection,
      openAddProjectDialog: () => setAddProjectOpen(true),
      openAddEntityDialog
    }),
    [
      ws,
      workspaceSlug,
      schemas,
      relationSchemas,
      enums,
      fieldGroups,
      categories,
      projects,
      lifecycleStates,
      teams,
      projectEntityTypes,
      assessmentTypes,
      currencies,
      lifecycleBaseline,
      assessmentBaseline,
      currenciesBaseline,
      canManageWorkspaces,
      canAdministerWorkspace,
      canViewSchemas,
      canEditSchemas,
      canManageTeams,
      canViewAudit,
      canCreateProjects,
      canCreateEntities,
      canManageMembers,
      canManageJobs,
      canManageViews,
      canManageDashboard,
      canManageAdminViews,
      availableSettingsSections,
      defaultSettingsSection,
      openAddEntityDialog
    ]
  );

  const shellDescriptor = resolveWorkspaceShellDescriptor({
    matches: matches.map(match => ({
      routeId: match.routeId,
      params: match.params as Record<string, string>,
      buildShell: getWorkspaceShellBuilder(router.routesById[match.routeId])
    })),
    navigate,
    workspace: ws,
    workspaceSlug,
    apps,
    schemas,
    enums,
    projects,
    lifecycleStates,
    teams,
    availableSettingsSections
  });

  const activeRailItem =
    shellDescriptor.variant === 'overlay' ? null : shellDescriptor.activeRailItem;
  const activeApp = getAppDefinition(apps, railItemToAppId(apps, activeRailItem));

  useEffect(() => {
    if (!applicationAccess || activeApp.applicationId === 'home') return;
    if (applicationAccess.accessible_application_ids.includes(activeApp.applicationId)) return;
    void navigate({
      to: '/$workspaceSlug',
      params: { workspaceSlug },
      replace: true
    });
  }, [activeApp.applicationId, applicationAccess, navigate, workspaceSlug]);

  const visibleRailItems: NavRailItem[] = (() => {
    const aiEnabled = aiConfig?.enabled === true;
    const count = governanceTaskCount?.count ?? 0;
    return activeApp.sections
      .filter(({ id }) => aiEnabled || (id !== 'assistant' && id !== 'extract'))
      .map(({ id, icon, tooltip, separator }) => {
        const item: NavRailItem = {
          id,
          icon,
          tooltip,
          ...(separator ? { separator: true } : {})
        };
        if (id === 'governance' && count > 0) {
          return {
            ...item,
            extra: <span className={styles.railBadge}>{count > 9 ? '9+' : count}</span>
          };
        }
        return item;
      });
  })();

  const dashboardManager = useApplicationDashboardManager(
    workspaceSlug,
    applications?.find(application => application.key === activeApp.id),
    canManageDashboard && activeApp.id !== 'home'
  );

  const navRail = (
    <>
      <NavRail
        {...dashboardManager.railProps}
        items={visibleRailItems}
        value={activeRailItem}
        onChange={id => {
          if (id !== null) handleRailPick(id as WorkspaceRailItemId);
        }}
      />
      {dashboardManager.overlays}
    </>
  );

  const routeContent = (
    <RouteContentBoundary>
      <Outlet />
    </RouteContentBoundary>
  );

  if (
    workspacesError ||
    projectsError ||
    schemasError ||
    relationSchemasError ||
    enumsError ||
    fieldGroupsError ||
    categoriesError ||
    applicationAccessError ||
    applicationsError
  ) {
    const error =
      workspacesError ??
      projectsError ??
      schemasError ??
      relationSchemasError ??
      enumsError ??
      fieldGroupsError ??
      categoriesError ??
      applicationAccessError ??
      applicationsError;
    return (
      <AppErrorState
        fullScreen
        title="Workspace data could not be loaded"
        message="Arch Register could not load the data needed for this workspace. Reload the page to retry."
        details={error instanceof Error ? error.message : null}
        primaryAction={{ label: 'Reload page', onClick: () => window.location.reload() }}
      />
    );
  }

  if (!isLoadingWorkspaces && !ws) {
    return (
      <AppErrorState
        fullScreen
        title="Workspace not found"
        message="The requested workspace could not be resolved from the current account."
        primaryAction={{ label: 'Reload page', onClick: () => window.location.reload() }}
      />
    );
  }

  return (
    <DndProvider backend={HTML5Backend}>
      <EntityDrawerStackProvider>
        <WorkspaceContext.Provider value={contextValue}>
          {shellDescriptor.variant === 'overlay' ? (
            routeContent
          ) : (
            <div className={`ar-app ${styles.shell}`} style={appAccentStyle(activeApp)}>
              <TopBar
                workspaces={workspaces}
                currentWs={ws?.id ?? ''}
                workspaceSlug={workspaceSlug}
                onPickWs={handlePickWs}
                apps={enabledApps}
                activeAppId={activeApp.id}
                onPickApp={handlePickApp}
                trail={shellDescriptor.breadcrumbs}
                query={query}
                onQueryChange={setQuery}
                onQuerySubmit={handleQuerySubmit}
                onOpenSettings={handleOpenSettings}
                onOpenGlobalSettings={handleOpenGlobalSettings}
                onAddWorkspace={() => setAddWsOpen(true)}
                onNewProject={() => setAddProjectOpen(true)}
                onNewEntity={openAddEntityDialog}
                canOpenSettings={availableSettingsSections.length > 0}
                canOpenGlobalSettings={canManageGlobalRoles}
                canAddWorkspace={canManageWorkspaces}
                canNewProject={canCreateProjects}
                canNewEntity={canCreateEntities}
                hideSearch={shellDescriptor.hideSearch}
                hideWorkspaceSwitcher={shellDescriptor.hideWorkspaceSwitcher}
              />
              {shellDescriptor.variant === 'detail' ? (
                <WorkspaceDetailLayout
                  rail={navRail}
                  navigationLabel={shellDescriptor.navigationLabel}
                  renderNavigation={shellDescriptor.renderNavigation}
                  secondarySidebar={shellDescriptor.secondarySidebar}
                >
                  {routeContent}
                </WorkspaceDetailLayout>
              ) : (
                <div
                  className={[
                    styles.body,
                    shellDescriptor.primarySidebar ? '' : styles.bodyNoSidebar
                  ]
                    .filter(Boolean)
                    .join(' ')}
                >
                  {navRail}
                  {shellDescriptor.primarySidebar && (
                    <div className={sidePanelStyles.panel}>{shellDescriptor.primarySidebar}</div>
                  )}
                  <main className={styles.main}>{routeContent}</main>
                </div>
              )}
            </div>
          )}
          <WorkspaceEntityDrawerStack workspaceSlug={workspaceSlug} app={activeApp} />
          {canManageWorkspaces && (
            <AddWorkspaceDialog
              open={addWsOpen}
              onClose={() => setAddWsOpen(false)}
              onCreated={newWs => {
                void invalidateWorkspaceList(queryClient);
                navigate({ to: '/$workspaceSlug', params: { workspaceSlug: newWs.url_slug } });
              }}
            />
          )}
          {workspaceSlug && canCreateProjects && (
            <AddProjectDialog
              open={addProjectOpen}
              onClose={() => setAddProjectOpen(false)}
              onCreated={project => {
                void invalidateProjectList(queryClient, workspaceSlug);
                navigate(
                  projectDetailRoute(workspaceSlug, asProjectPublicId(project.public_id), {
                    tab: isArchivedProject(project) ? 'archive' : 'projects',
                    section: 'home'
                  })
                );
              }}
              workspaceId={workspaceSlug}
              teams={teams}
            />
          )}
          {workspaceSlug && canCreateEntities && (
            <AddEntityDialog
              open={addEntityOpen}
              onClose={() => setAddEntityOpen(false)}
              onCreated={entity => {
                navigate(entityDetailRoute(workspaceSlug, asEntityPublicId(entity._publicId)));
              }}
              workspaceId={workspaceSlug}
              schemas={schemas}
              lifecycleStates={lifecycleStates}
              teams={teams}
              preselectedSchemaId={addEntitySchemaId}
            />
          )}
        </WorkspaceContext.Provider>
      </EntityDrawerStackProvider>
    </DndProvider>
  );
};

const WorkspaceEntityDrawerStack = ({
  workspaceSlug,
  app
}: {
  workspaceSlug: string;
  app: AppDefinition;
}) => {
  const { drawerStack, activeDrawerIndex, openEntityDrawer, openCaseDrawer, closeEntityDrawer } =
    useEntityDrawer();

  if (activeDrawerIndex < 0) return null;

  const activeEntries = drawerStack.slice(0, activeDrawerIndex + 1);

  return (
    <div className={`ar-app ${styles.entityDrawerStack}`} style={appAccentStyle(app)}>
      <div
        className={styles.entityDrawerStackBackdrop}
        onClick={closeEntityDrawer}
        aria-hidden="true"
      />
      {activeEntries.map((entry, index) => {
        const active = index === activeDrawerIndex;
        const stackOffset = (activeDrawerIndex - index) * 12;
        if (entry.kind === 'case') {
          return (
            <GovernanceCaseDrawer
              key={`case:${entry.caseId}`}
              workspaceSlug={workspaceSlug}
              caseId={entry.caseId}
              onClose={closeEntityDrawer}
              onOpenDataset={openEntityDrawer}
              active={active}
              stacked
              stackOffset={stackOffset}
            />
          );
        }
        if (entry.kind === 'plannedChange') {
          return (
            <PlannedChangeDrawer
              key={`plannedChange:${entry.caseId}:${entry.memberId}`}
              workspaceSlug={workspaceSlug}
              projectId={entry.projectId}
              caseId={entry.caseId}
              memberId={entry.memberId}
              onClose={closeEntityDrawer}
              active={active}
              stacked
              stackOffset={stackOffset}
            />
          );
        }
        if (entry.kind === 'content') {
          return (
            <ContentNodeDrawer
              key={`content:${entry.node.fileId}`}
              workspaceSlug={workspaceSlug}
              node={entry.node}
              onClose={closeEntityDrawer}
              active={active}
              stacked
              stackOffset={stackOffset}
            />
          );
        }
        if (entry.kind === 'project') {
          return (
            <ProjectDrawer
              key={`project:${entry.projectId}`}
              workspaceSlug={workspaceSlug}
              projectId={entry.projectId}
              onClose={closeEntityDrawer}
              active={active}
              stacked
              stackOffset={stackOffset}
            />
          );
        }
        return (
          <EntityDrawer
            key={`entity:${entry.entityId}`}
            workspaceSlug={workspaceSlug}
            entityId={entry.entityId}
            onClose={closeEntityDrawer}
            onOpenEntity={openEntityDrawer}
            onOpenGovernanceCase={openCaseDrawer}
            active={active}
            stacked
            stackOffset={stackOffset}
          />
        );
      })}
    </div>
  );
};
