import { useNavigate } from '@tanstack/react-router';
import { useWorkspaceContext } from '../../../layouts/WorkspaceContext';
import { useWorkspaceLifecycle } from '../../../hooks/useWorkspaceLifecycle';
import { EmptyState } from '../../../components/EmptyState';
import { LoadingState } from '../../../components/LoadingState';
import { LifecycleSection } from '../../../sections/workspace-settings/sub-sections/analytics/LifecycleSection';

export const EntityLifecycleChart = () => {
  const navigate = useNavigate();
  const { workspaceSlug } = useWorkspaceContext();

  const { data: lifecycle, isLoading, isError } = useWorkspaceLifecycle(workspaceSlug);

  if (isLoading) return <LoadingState text="Loading lifecycle breakdown…" size="sm" />;
  if (isError || lifecycle == null)
    return <EmptyState compact title="Lifecycle breakdown could not be loaded." />;

  return (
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
  );
};
