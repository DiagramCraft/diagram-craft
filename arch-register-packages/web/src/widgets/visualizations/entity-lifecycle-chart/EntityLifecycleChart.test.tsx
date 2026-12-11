import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { WorkspaceLifecycleBreakdown } from '@arch-register/api-types/analyticsContract';
import { EntityLifecycleChart } from './EntityLifecycleChart';

const mocks = vi.hoisted(() => ({
  permissions: { canViewAudit: true },
  useWorkspaceLifecycle:
    vi.fn<
      (
        workspaceSlug: string,
        enabled: boolean
      ) => { data?: WorkspaceLifecycleBreakdown; isLoading: boolean; isError: boolean }
    >()
}));

vi.mock('@tanstack/react-router', () => ({ useNavigate: () => vi.fn() }));
vi.mock('../../../layouts/WorkspaceContext', () => ({
  useWorkspaceContext: () => ({ workspaceSlug: 'ws', permissions: mocks.permissions })
}));
vi.mock('../../../hooks/useWorkspaceLifecycle', () => ({
  useWorkspaceLifecycle: mocks.useWorkspaceLifecycle
}));

const lifecycle: WorkspaceLifecycleBreakdown = {
  totalEntities: 128,
  lifecycleBreakdown: [
    { lifecycleId: 'active', label: 'Active', color: '#22c55e', count: 64, percent: 50 }
  ]
};

const STALE = 'may be out of date';
const LOAD_ERROR = 'could not be loaded';

describe('EntityLifecycleChart', () => {
  beforeEach(() => {
    mocks.permissions.canViewAudit = true;
    mocks.useWorkspaceLifecycle.mockReset();
  });

  test('renders buckets without a notice on success', () => {
    mocks.useWorkspaceLifecycle.mockReturnValue({
      data: lifecycle,
      isLoading: false,
      isError: false
    });
    const html = renderToStaticMarkup(<EntityLifecycleChart />);
    expect(html).toContain('Active');
    expect(html).not.toContain(STALE);
  });

  test('keeps buckets and shows a stale notice when a refresh fails', () => {
    mocks.useWorkspaceLifecycle.mockReturnValue({
      data: lifecycle,
      isLoading: false,
      isError: true
    });
    const html = renderToStaticMarkup(<EntityLifecycleChart />);
    expect(html).toContain('Active');
    expect(html).toContain(STALE);
    expect(html).not.toContain(LOAD_ERROR);
  });

  test('shows the load error when there is no data', () => {
    mocks.useWorkspaceLifecycle.mockReturnValue({ isLoading: false, isError: true });
    const html = renderToStaticMarkup(<EntityLifecycleChart />);
    expect(html).toContain(LOAD_ERROR);
    expect(html).not.toContain(STALE);
  });

  test('disables the query and hides cached buckets without audit access', () => {
    mocks.permissions.canViewAudit = false;
    mocks.useWorkspaceLifecycle.mockReturnValue({
      data: lifecycle,
      isLoading: false,
      isError: false
    });
    const html = renderToStaticMarkup(<EntityLifecycleChart />);
    expect(mocks.useWorkspaceLifecycle).toHaveBeenCalledWith('ws', false);
    expect(html).toContain('You do not have access to the lifecycle breakdown.');
    expect(html).not.toContain('Active');
  });
});
