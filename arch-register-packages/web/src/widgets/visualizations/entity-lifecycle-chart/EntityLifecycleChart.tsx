import { useNavigate } from '@tanstack/react-router';
import { useWorkspaceContext } from '../../../layouts/WorkspaceContext';
import { useWorkspaceLifecycle } from '../../../hooks/useWorkspaceLifecycle';
import { Banner } from '../../../components/Banner';
import { EmptyState } from '../../../components/EmptyState';
import { LoadingState } from '../../../components/LoadingState';
import { LifecycleSection } from '../../../sections/workspace-settings/sub-sections/analytics/LifecycleSection';

export const EntityLifecycleChart = () => {
  const navigate = useNavigate();
  const { workspaceSlug, permissions } = useWorkspaceContext();

  const {
    data: lifecycle,
    isLoading,
    isError
  } = useWorkspaceLifecycle(workspaceSlug, permissions.canViewAudit);

  if (!permissions.canViewAudit)
    return <EmptyState compact title="You do not have access to the lifecycle breakdown." />;

  if (isLoading) return <LoadingState text="Loading lifecycle breakdown…" size="sm" />;
  if (lifecycle == null)
    return <EmptyState compact title="Lifecycle breakdown could not be loaded." />;

  return (
    <>
      {isError && (
        <Banner variant="warning">
          Could not refresh the lifecycle breakdown. The counts shown may be out of date.
        </Banner>
      )}
      <LifecycleSection
        lifecycleBreakdown={lifecycle.lifecycleBreakdown}
        onNavigate={search =>
          navigate({
            to: '/$workspaceSlug/entities',
            params: { workspaceSlug },
            search
          })
        }
      />
    </>
  );
};
