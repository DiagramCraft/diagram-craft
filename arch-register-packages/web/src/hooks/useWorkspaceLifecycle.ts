import { useQuery } from '@tanstack/react-query';
import { workspaceLifecycleQuery } from '../queries/workspaceAnalytics';

export const useWorkspaceLifecycle = (workspaceSlug: string, enabled = true) =>
  useQuery(workspaceLifecycleQuery(workspaceSlug, enabled));
