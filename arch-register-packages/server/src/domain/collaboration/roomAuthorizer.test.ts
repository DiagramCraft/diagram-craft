import type { IncomingMessage } from 'node:http';
import type { WorkspaceAuthorizationContextData } from '@arch-register/permissions';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DatabaseAdapter } from '../../db/database';
import type { ContentNodeDbResult } from '../project/db/projectDatabase';
import { createRoomAuthorizer } from './roomAuthorizer';

const { verifyToken, fetchWorkspaceAuthorizationContextData } = vi.hoisted(() => ({
  verifyToken: vi.fn(),
  fetchWorkspaceAuthorizationContextData: vi.fn<() => Promise<WorkspaceAuthorizationContextData>>()
}));

vi.mock('../../utils/jwt', () => ({ verifyToken }));
vi.mock('@arch-register/permissions', async importOriginal => ({
  ...(await importOriginal<typeof import('@arch-register/permissions')>()),
  fetchWorkspaceAuthorizationContextData
}));

const request = (cookie?: string) => ({ headers: { cookie } }) as IncomingMessage;

type RoomNode = Pick<ContentNodeDbResult, 'id' | 'project_id' | 'entity_id' | 'mount_id'>;

const makeDb = (node: RoomNode | null = null) =>
  ({
    auth: { getUser: vi.fn(async () => ({ id: 'user-1', is_active: true })) },
    catalog: { resolveWorkspaceSlug: vi.fn(async () => 'workspace-1') },
    project: {
      contentNodes: {
        getAnyContentNodeById: vi.fn(async () => node)
      },
      projects: {
        getProject: vi.fn(async () => ({ owner: 'team-1' }))
      }
    }
  }) as unknown as DatabaseAdapter;

describe('createRoomAuthorizer', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    verifyToken.mockReturnValue({ sub: 'user-1', type: 'access', exp: 1234567890 });
    fetchWorkspaceAuthorizationContextData.mockResolvedValue({
      userId: 'user-1',
      globalRoles: [],
      workspaceRole: 'editor'
    });
  });

  it('returns 401 for a missing or invalid access token', async () => {
    const db = makeDb({ id: 'file-1', project_id: 'project-1', entity_id: null, mount_id: null });
    const authorizer = createRoomAuthorizer(db);

    await expect(authorizer(request(), 'workspace-1/project-1/file-1.json')).resolves.toEqual({
      status: 401
    });

    verifyToken.mockImplementation(() => {
      throw new Error('expired');
    });
    await expect(
      authorizer(request('ar_access_token=bad'), 'workspace-1/project-1/file-1.json')
    ).resolves.toEqual({ status: 401 });
  });

  it('denies unknown nodes and unauthorized project nodes', async () => {
    const unknown = createRoomAuthorizer(makeDb());
    await expect(
      unknown(request('ar_access_token=valid'), 'workspace-1/project-1/missing.json')
    ).resolves.toEqual({ status: 403 });

    fetchWorkspaceAuthorizationContextData.mockResolvedValue({
      userId: 'user-1',
      globalRoles: [],
      workspaceRole: 'viewer'
    });
    const unauthorized = createRoomAuthorizer(
      makeDb({ id: 'file-1', project_id: 'project-1', entity_id: null, mount_id: null })
    );
    await expect(
      unauthorized(request('ar_access_token=valid'), 'workspace-1/not-the-project/file-1.json')
    ).resolves.toEqual({ status: 403 });
  });

  it('allows an owning team editor to write in the resolved project scope', async () => {
    fetchWorkspaceAuthorizationContextData.mockResolvedValue({
      userId: 'user-1',
      globalRoles: [],
      workspaceRole: 'viewer',
      teamAssignments: [{ teamId: 'team-1', role: 'team_editor' }]
    });
    const db = makeDb({
      id: 'file-1',
      project_id: 'project-1',
      entity_id: null,
      mount_id: null
    });
    const authorizer = createRoomAuthorizer(db);

    await expect(
      authorizer(request('ar_access_token=valid'), 'workspace-1/legacy-project/file-1.json')
    ).resolves.toEqual({
      grant: {
        userId: 'user-1',
        workspace: 'workspace-1',
        storageScope: 'project-1',
        fileId: 'file-1',
        readOnly: false,
        tokenExpiresAt: 1234567890
      }
    });
  });

  describe.each([
    { scope: 'workspace', entityId: null, storageScope: 'workspace-1' },
    { scope: 'entity', entityId: 'entity-1', storageScope: 'entity-1' }
  ])('$scope diagram rooms', ({ entityId, storageScope }) => {
    const authorize = (mountId: string | null = null) =>
      createRoomAuthorizer(
        makeDb({ id: 'file-1', project_id: null, entity_id: entityId, mount_id: mountId })
      )(request('ar_access_token=valid'), `workspace-1/${storageScope}/file-1.json`);

    it.each([
      ['viewer', true],
      ['reviewer', true],
      ['editor', false]
    ] as const)('sets readOnly for a %s to %s', async (workspaceRole, readOnly) => {
      fetchWorkspaceAuthorizationContextData.mockResolvedValue({
        userId: 'user-1',
        globalRoles: [],
        workspaceRole
      });

      await expect(authorize()).resolves.toMatchObject({ grant: { storageScope, readOnly } });
    });

    it('grants an editor read-only access to a mounted diagram', async () => {
      await expect(authorize('mount-1')).resolves.toMatchObject({
        grant: { storageScope, readOnly: true }
      });
    });

    it('denies access without content.view', async () => {
      fetchWorkspaceAuthorizationContextData.mockResolvedValue({
        userId: 'user-1',
        globalRoles: [],
        workspaceRole: null
      });

      await expect(authorize()).resolves.toEqual({ status: 403 });
    });
  });
});
