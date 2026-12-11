import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { WorkspaceAnalytics } from '@arch-register/api-types/analyticsContract';
import { EntityLifecycleChart } from './EntityLifecycleChart';

const query = vi.hoisted(() => ({
  current: {} as { data?: unknown; isLoading: boolean; isError: boolean }
}));

vi.mock('@tanstack/react-router', () => ({ useNavigate: () => vi.fn() }));
vi.mock('../../../layouts/WorkspaceContext', () => ({
  useWorkspaceContext: () => ({ workspaceSlug: 'ws', permissions: { canViewAudit: true } })
}));
vi.mock('../../../hooks/useWorkspaceAnalytics', () => ({
  useWorkspaceAnalytics: () => query.current
}));

const analytics = {
  lifecycleBreakdown: [
    { lifecycleId: 'active', label: 'Active', color: '#22c55e', count: 64, percent: 50 }
  ]
} as unknown as WorkspaceAnalytics;

const STALE = 'may be out of date';
const LOAD_ERROR = 'could not be loaded';

describe('EntityLifecycleChart', () => {
  beforeEach(() => {
    query.current = { isLoading: false, isError: false };
  });

  test('renders buckets without a notice on success', () => {
    query.current = { data: analytics, isLoading: false, isError: false };
    const html = renderToStaticMarkup(<EntityLifecycleChart />);
    expect(html).toContain('Active');
    expect(html).not.toContain(STALE);
  });

  test('keeps buckets and shows a stale notice when a refresh fails', () => {
    query.current = { data: analytics, isLoading: false, isError: true };
    const html = renderToStaticMarkup(<EntityLifecycleChart />);
    expect(html).toContain('Active');
    expect(html).toContain(STALE);
    expect(html).not.toContain(LOAD_ERROR);
  });

  test('shows the load error when there is no data', () => {
    query.current = { data: undefined, isLoading: false, isError: true };
    const html = renderToStaticMarkup(<EntityLifecycleChart />);
    expect(html).toContain(LOAD_ERROR);
    expect(html).not.toContain(STALE);
  });
});
