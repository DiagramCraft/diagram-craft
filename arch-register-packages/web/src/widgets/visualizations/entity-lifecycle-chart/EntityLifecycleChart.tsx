import { useNavigate } from '@tanstack/react-router';
import { useWorkspaceContext } from '../../../layouts/WorkspaceContext';
import { useWorkspaceAnalytics } from '../../../hooks/useWorkspaceAnalytics';
import { Banner } from '../../../components/Banner';
import { EmptyState } from '../../../components/EmptyState';
import { LoadingState } from '../../../components/LoadingState';
import { LifecycleSection } from '../../../sections/workspace-settings/sub-sections/analytics/LifecycleSection';

const DEFAULT_STALE_AFTER_DAYS = 90;

export const EntityLifecycleChart = () => {
  const navigate = useNavigate();
  const { workspaceSlug, permissions } = useWorkspaceContext();

  const {
    data: analytics,
    isLoading,
    isError
  } = useWorkspaceAnalytics(workspaceSlug, DEFAULT_STALE_AFTER_DAYS, permissions.canViewAudit);

  if (!permissions.canViewAudit)
    return <EmptyState compact title="You do not have access to the lifecycle breakdown." />;

  if (isLoading) return <LoadingState text="Loading lifecycle breakdown…" size="sm" />;
  if (analytics == null)
    return <EmptyState compact title="Lifecycle breakdown could not be loaded." />;

  return (
    <>
      {isError && (
        <Banner variant="warning">
          Could not refresh the lifecycle breakdown. The counts shown may be out of date.
        </Banner>
      )}
      <LifecycleSection
        analytics={analytics}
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
