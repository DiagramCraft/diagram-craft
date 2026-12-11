import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DatabaseAdapter } from '../../db/database';
import type { AuthenticatedEvent } from '../../middleware/auth';

const authz = vi.hoisted(() => ({
  requireWorkspaceCapability: vi.fn(),
  filterVisibleEntities: vi.fn()
}));

vi.mock('../operation', () => ({
  runAuthorizedOperation: async ({
    operation
  }: {
    operation: (ctx: unknown) => Promise<unknown>;
  }) => operation({ ws: 'ws-id', authCtx: { kind: 'auth-ctx' } })
}));
vi.mock('../auth/authorization', () => authz);
vi.mock('../catalog/entityLoader', () => ({
  listAllCatalogEntities: vi.fn(async () => [
    { id: 'a', lifecycle: 'live' },
    { id: 'b', lifecycle: null }
  ])
}));

import { getWorkspaceLifecycle } from './workspaceAnalyticsOperations';

const makeDb = () => {
  const listSchemas = vi.fn();
  const listAuditLogSummaries = vi.fn();
  const db = {
    catalog: { listSchemas },
    audit: { listAuditLogSummaries },
    workspace: {
      listLifecycleStates: vi.fn(async () => [
        { id: 'live', label: 'Live', color: '#0f0', sort_order: 0 }
      ])
    }
  } as unknown as DatabaseAdapter;
  return { db, listSchemas, listAuditLogSummaries };
};

describe('getWorkspaceLifecycle', () => {
  beforeEach(() => {
    authz.requireWorkspaceCapability.mockReset();
    authz.filterVisibleEntities.mockReset();
    authz.filterVisibleEntities.mockImplementation((_ctx, entities) => entities);
  });

  it('does not read schemas or audit summaries', async () => {
    const { db, listSchemas, listAuditLogSummaries } = makeDb();

    const result = await getWorkspaceLifecycle(db, 'default', {} as AuthenticatedEvent);

    expect(result.totalEntities).toBe(2);
    expect(result.lifecycleBreakdown.map(b => b.count)).toEqual([1, 1]);
    expect(listSchemas).not.toHaveBeenCalled();
    expect(listAuditLogSummaries).not.toHaveBeenCalled();
  });

  it('requires the same workspace capability as the full report', async () => {
    authz.requireWorkspaceCapability.mockImplementation(() => {
      throw new Error('forbidden');
    });

    await expect(
      getWorkspaceLifecycle(makeDb().db, 'default', {} as AuthenticatedEvent)
    ).rejects.toThrow('forbidden');
    expect(authz.requireWorkspaceCapability).toHaveBeenCalledWith({ kind: 'auth-ctx' }, 'ws.audit');
  });

  it('counts only entities visible to the caller', async () => {
    authz.filterVisibleEntities.mockImplementation((_ctx, entities: unknown[]) =>
      entities.slice(0, 1)
    );

    const result = await getWorkspaceLifecycle(makeDb().db, 'default', {} as AuthenticatedEvent);

    expect(result.totalEntities).toBe(1);
  });
});
