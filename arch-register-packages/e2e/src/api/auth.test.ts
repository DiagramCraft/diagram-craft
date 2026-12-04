import { test, expect, createTestORPCClient } from '../helpers/fixtures';
import type { DatabaseAdapter } from '@arch-register/server/db/database';
import { createFixtureUser } from '@arch-register/server/db/testSupport/fixtures';
import { generateTokenPair } from '@arch-register/server/utils/jwt';
import { CookieJar } from '../helpers/cookieJar';
import { makeAuthHeader, seedIds, TEST_ADMIN } from '../helpers/seedHelper';
import {
  INACTIVE_USER_ID,
  ROLES_USER_ID,
  ROLES_INVALID_USER_ID,
  NONEXISTENT_UUID
} from '../helpers/testIds';

const createLocalUser = async (
  db: DatabaseAdapter,
  overrides: {
    id: string;
    userId?: string;
    email: string;
    display_name?: string;
    password?: string;
    is_active?: boolean;
  }
) => {
  const password = overrides.password ?? 'TestPassword123!';
  await createFixtureUser(db, {
    id: overrides.id,
    user_id: overrides.userId,
    email: overrides.email,
    display_name: overrides.display_name ?? overrides.userId ?? overrides.id,
    password,
    is_active: overrides.is_active ?? true
  });

  return { password };
};

test.describe('auth public routes', () => {
  test('GET /api/auth/config returns local auth mode', async ({ orpc }) => {
    const result = await orpc.auth.config(undefined);
    expect(result).toEqual({ mode: 'local' });
  });

  test('POST /api/auth/login accepts login by user id', async ({ orpc }) => {
    const result = await orpc.auth.login({
      body: { username: 'test-admin', password: 'TestPassword123!' }
    });
    expect(result).toMatchObject({
      token_type: 'Bearer',
      access_token: expect.any(String),
      refresh_token: expect.any(String),
      expires_in: expect.any(Number)
    });
  });

  test('POST /api/auth/login accepts login by email', async ({ orpc }) => {
    const result = await orpc.auth.login({
      body: { username: 'admin@e2e.test', password: 'TestPassword123!' }
    });
    expect(result).toMatchObject({ token_type: 'Bearer' });
  });

  test('POST /api/auth/login returns 401 for invalid password', async ({ orpc }) => {
    await expect(
      orpc.auth.login({ body: { username: 'test-admin', password: 'wrong-password' } })
    ).rejects.toMatchObject({ code: 'UNAUTHORIZED', message: 'Invalid username or password' });
  });

  test('POST /api/auth/login returns 403 for inactive users', async ({ server, orpc }) => {
    const { password } = await createLocalUser(server.db, {
      id: INACTIVE_USER_ID,
      userId: 'inactive-user',
      email: 'inactive@e2e.test',
      is_active: false
    });

    await expect(
      orpc.auth.login({ body: { username: 'inactive-user', password } })
    ).rejects.toMatchObject({ code: 'FORBIDDEN', message: 'User account is inactive' });
  });

  test('GET /api/auth/oidc/authorize returns 400 in local mode', async ({ orpc }) => {
    await expect(orpc.auth.oidcAuthorize(undefined)).rejects.toMatchObject({
      code: 'BAD_REQUEST',
      message: 'OIDC authentication is not enabled'
    });
  });

  test('POST /api/auth/refresh accepts refresh token from the request body', async ({ orpc }) => {
    const login = await orpc.auth.login({
      body: { username: 'test-admin', password: 'TestPassword123!' }
    });
    const result = await orpc.auth.refresh({ body: { refresh_token: login.refresh_token } });
    expect(result).toMatchObject({
      token_type: 'Bearer',
      access_token: expect.any(String),
      refresh_token: expect.any(String)
    });
    expect(result.refresh_token).not.toBe(login.refresh_token);
  });

  test('POST /api/auth/refresh detects reuse and revokes the refresh-token family', async ({
    orpc
  }) => {
    const login = await orpc.auth.login({
      body: { username: 'test-admin', password: 'TestPassword123!' }
    });
    const rotated = await orpc.auth.refresh({
      body: { refresh_token: login.refresh_token }
    });

    await expect(
      orpc.auth.refresh({ body: { refresh_token: login.refresh_token } })
    ).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
      message: 'Invalid or expired refresh token'
    });
    await expect(
      orpc.auth.refresh({ body: { refresh_token: rotated.refresh_token } })
    ).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
      message: 'Invalid or expired refresh token'
    });
  });

  test('POST /api/auth/refresh rejects legacy stateless refresh tokens', async ({
    server,
    orpc
  }) => {
    const user = await server.db.auth.getUser(TEST_ADMIN.id);
    expect(user).toBeTruthy();

    const tokens = generateTokenPair(user!);
    await expect(
      orpc.auth.refresh({ body: { refresh_token: tokens.refresh_token } })
    ).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
      message: 'Invalid or expired refresh token'
    });
  });

  test('POST /api/auth/refresh returns 401 for an access token', async ({ server, orpc }) => {
    const user = await server.db.auth.getUser(TEST_ADMIN.id);
    expect(user).toBeTruthy();

    const tokens = generateTokenPair(user!);
    await expect(
      orpc.auth.refresh({ body: { refresh_token: tokens.access_token } })
    ).rejects.toMatchObject({ code: 'UNAUTHORIZED', message: 'Invalid token type' });
  });

  test('POST /api/auth/logout revokes the supplied refresh session', async ({ orpc }) => {
    const login = await orpc.auth.login({
      body: { username: 'test-admin', password: 'TestPassword123!' }
    });
    const result = await orpc.auth.logout({
      body: { refresh_token: login.refresh_token }
    });
    expect(result).toEqual({ ok: true });
    await expect(
      orpc.auth.refresh({ body: { refresh_token: login.refresh_token } })
    ).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
  });

  test('POST /api/auth/logout with cookies only revokes the refresh session', async ({
    server,
    orpc
  }) => {
    const jar = new CookieJar();
    const loginResponse = await fetch(`${server.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'test-admin', password: 'TestPassword123!' })
    });
    expect(loginResponse.ok).toBe(true);
    const login = await loginResponse.json();
    jar.store(loginResponse);

    // Browser-like: only send cookies whose Path matches the request
    const logoutResponse = await fetch(`${server.baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: { Cookie: jar.headerFor('/api/auth/logout') }
    });
    expect(logoutResponse.ok).toBe(true);
    jar.store(logoutResponse);
    expect(jar.has('ar_refresh_token')).toBe(false);

    await expect(
      orpc.auth.refresh({ body: { refresh_token: login.refresh_token } })
    ).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
  });

  test('POST /api/auth/logout clears refresh cookies issued with the legacy path', async ({
    server
  }) => {
    const jar = new CookieJar();
    jar.add('ar_refresh_token', 'stale', '/api/auth/refresh');

    const logoutResponse = await fetch(`${server.baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: { Cookie: jar.headerFor('/api/auth/refresh') }
    });
    expect(logoutResponse.ok).toBe(true);
    jar.store(logoutResponse);
    expect(jar.has('ar_refresh_token', '/api/auth/refresh')).toBe(false);
  });
});

test.describe('auth session security events', () => {
  test('password changes revoke all refresh sessions', async ({ server, orpc }) => {
    const userId = '00000000-0000-0000-0000-e2e000000010';
    const { password } = await createLocalUser(server.db, {
      id: userId,
      userId: 'password-session-user',
      email: 'password-session@e2e.test'
    });
    const login = await orpc.auth.login({
      body: { username: 'password-session-user', password }
    });

    await server.db.auth.updateUser(userId, {
      password_hash: 'changed-password-hash',
      updated_at: new Date()
    });

    await expect(
      orpc.auth.refresh({ body: { refresh_token: login.refresh_token } })
    ).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
  });

  test('deactivating an account revokes all refresh sessions', async ({ server, orpc }) => {
    const userId = '00000000-0000-0000-0000-e2e000000011';
    const { password } = await createLocalUser(server.db, {
      id: userId,
      userId: 'inactive-session-user',
      email: 'inactive-session@e2e.test'
    });
    const login = await orpc.auth.login({
      body: { username: 'inactive-session-user', password }
    });

    await server.db.auth.updateUser(userId, {
      is_active: false,
      updated_at: new Date()
    });

    await expect(
      orpc.auth.refresh({ body: { refresh_token: login.refresh_token } })
    ).rejects.toMatchObject({ code: 'FORBIDDEN', message: 'User account is inactive' });
  });
});

test.describe('auth protected routes', () => {
  test('GET /api/auth/me returns the authenticated user profile', async ({ orpc }) => {
    const result = await orpc.authProtected.me(undefined);
    expect(result).toMatchObject({
      id: TEST_ADMIN.id,
      email: 'admin@e2e.test',
      display_name: 'E2E Admin',
      auth_provider: 'local',
      global_roles: ['global_admin'],
      workspace_roles: { [seedIds.workspace.default]: 'admin' }
    });
  });

  test('GET /api/auth/me returns 401 without authentication', async ({ server }) => {
    const anonOrpc = createTestORPCClient(server.baseUrl);
    await expect(anonOrpc.authProtected.me(undefined)).rejects.toMatchObject({
      code: 'UNAUTHORIZED'
    });
  });

  test('PATCH /api/users/:id updates the current user settings', async ({ orpc }) => {
    const result = await orpc.authProtected.updateUser({
      params: { id: TEST_ADMIN.id },
      body: { display_name: 'Admin Renamed', color: '#336699' }
    });
    expect(result).toMatchObject({
      id: TEST_ADMIN.id,
      display_name: 'Admin Renamed',
      color: '#336699'
    });
  });

  test('PATCH /api/users/:id rejects updates to a different user', async ({ orpc }) => {
    await expect(
      orpc.authProtected.updateUser({
        params: { id: NONEXISTENT_UUID },
        body: { display_name: 'Nope' }
      })
    ).rejects.toMatchObject({
      code: 'FORBIDDEN',
      message: 'You can only update your own account settings'
    });
  });

  test('GET /api/auth/users lists users for a global admin', async ({ orpc }) => {
    const users = await orpc.authProtected.listUsers(undefined);
    expect(users).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: TEST_ADMIN.id,
          email: 'admin@e2e.test',
          auth_provider: 'local',
          is_active: true
        })
      ])
    );
  });

  test('managed user CRUD supports password changes and soft deactivation', async ({
    server,
    orpc
  }) => {
    const created = await orpc.authProtected.createUser({
      body: {
        user_id: 'managed-user',
        email: 'managed-user@e2e.test',
        display_name: 'Managed User',
        password: 'InitialPassword123!',
        color: '#336699'
      }
    });
    expect(created).toMatchObject({
      user_id: 'managed-user',
      email: 'managed-user@e2e.test',
      display_name: 'Managed User',
      auth_provider: 'local',
      is_active: true,
      color: '#336699'
    });
    expect(created).not.toHaveProperty('password');
    expect(created).not.toHaveProperty('password_hash');

    const listed = await orpc.authProtected.listUsers(undefined);
    expect(listed).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: created.id, user_id: 'managed-user' })])
    );

    const fetched = await orpc.authProtected.getUser({ params: { id: created.id } });
    expect(fetched).toMatchObject({ id: created.id, user_id: 'managed-user' });

    await orpc.authProtected.replaceGlobalRoles({
      params: { id: created.id },
      body: { roles: ['workspace_admin'] }
    });
    const assignmentsBefore = await server.db.auth.listGlobalRoleAssignments(created.id);
    expect(assignmentsBefore).toHaveLength(1);

    const initialLogin = await orpc.auth.login({
      body: { username: 'managed-user', password: 'InitialPassword123!' }
    });
    const updated = await orpc.authProtected.updateManagedUser({
      params: { id: created.id },
      body: {
        email: 'managed-renamed@e2e.test',
        display_name: 'Managed User Renamed',
        password: 'ReplacementPassword123!'
      }
    });
    expect(updated).toMatchObject({
      email: 'managed-renamed@e2e.test',
      display_name: 'Managed User Renamed'
    });
    await expect(
      orpc.auth.refresh({ body: { refresh_token: initialLogin.refresh_token } })
    ).rejects.toMatchObject({ code: 'UNAUTHORIZED' });

    const replacementLogin = await orpc.auth.login({
      body: { username: 'managed-user', password: 'ReplacementPassword123!' }
    });
    const deactivated = await orpc.authProtected.deactivateUser({
      params: { id: created.id }
    });
    expect(deactivated).toMatchObject({ id: created.id, is_active: false });
    expect(await server.db.auth.getUser(created.id)).toMatchObject({ is_active: false });
    expect(await server.db.auth.listGlobalRoleAssignments(created.id)).toEqual(assignmentsBefore);

    await expect(
      orpc.auth.login({ body: { username: 'managed-user', password: 'ReplacementPassword123!' } })
    ).rejects.toMatchObject({ code: 'FORBIDDEN', message: 'User account is inactive' });
    await expect(
      orpc.auth.refresh({ body: { refresh_token: replacementLogin.refresh_token } })
    ).rejects.toMatchObject({ code: 'FORBIDDEN', message: 'User account is inactive' });

    const reactivated = await orpc.authProtected.updateManagedUser({
      params: { id: created.id },
      body: { is_active: true }
    });
    expect(reactivated).toMatchObject({ id: created.id, is_active: true });
    await expect(
      orpc.auth.login({ body: { username: 'managed-user', password: 'ReplacementPassword123!' } })
    ).resolves.toMatchObject({ token_type: 'Bearer' });
  });

  test('managed user operations require a platform administrator', async ({ server, orpc }) => {
    const userId = '00000000-0000-0000-0000-e2e000000012';
    await createLocalUser(server.db, {
      id: userId,
      userId: 'workspace-admin-user',
      email: 'workspace-admin@e2e.test'
    });
    await server.db.auth.replaceGlobalRoleAssignments(userId, ['workspace_admin'], new Date());
    const workspaceAdmin = createTestORPCClient(
      server.baseUrl,
      await makeAuthHeader(server.db, userId)
    );

    await expect(workspaceAdmin.authProtected.listUsers(undefined)).resolves.toEqual(
      expect.arrayContaining([expect.objectContaining({ id: TEST_ADMIN.id })])
    );
    await expect(
      workspaceAdmin.authProtected.createUser({
        body: {
          user_id: 'forbidden-managed-user',
          email: 'forbidden-managed-user@e2e.test',
          display_name: 'Forbidden Managed User',
          password: 'Password123!'
        }
      })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(
      workspaceAdmin.authProtected.updateManagedUser({
        params: { id: TEST_ADMIN.id },
        body: { display_name: 'Nope' }
      })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(
      workspaceAdmin.authProtected.deactivateUser({ params: { id: TEST_ADMIN.id } })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(
      orpc.authProtected.deactivateUser({ params: { id: TEST_ADMIN.id } })
    ).rejects.toMatchObject({
      code: 'FORBIDDEN',
      message: 'You cannot deactivate your own account'
    });
  });

  test('managed user operations are disabled in OIDC mode', async ({ orpc }) => {
    const originalAuthMode = process.env['AUTH_MODE'];
    process.env['AUTH_MODE'] = 'oidc';
    try {
      await expect(
        orpc.authProtected.createUser({
          body: {
            user_id: 'oidc-managed-user',
            email: 'oidc-managed-user@e2e.test',
            display_name: 'OIDC Managed User',
            password: 'Password123!'
          }
        })
      ).rejects.toMatchObject({
        code: 'BAD_REQUEST',
        message: 'User management is not available when OIDC authentication is enabled'
      });
      await expect(
        orpc.authProtected.getUser({ params: { id: TEST_ADMIN.id } })
      ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
      await expect(
        orpc.authProtected.updateManagedUser({
          params: { id: TEST_ADMIN.id },
          body: { display_name: 'OIDC update' }
        })
      ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
      await expect(
        orpc.authProtected.deactivateUser({ params: { id: TEST_ADMIN.id } })
      ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    } finally {
      if (originalAuthMode === undefined) delete process.env['AUTH_MODE'];
      else process.env['AUTH_MODE'] = originalAuthMode;
    }
  });

  test('GET and PUT /api/auth/users/:id/global-roles manage global role assignments', async ({
    server,
    orpc
  }) => {
    await createLocalUser(server.db, { id: ROLES_USER_ID, email: 'roles@e2e.test' });

    const putResult = await orpc.authProtected.replaceGlobalRoles({
      params: { id: ROLES_USER_ID },
      body: { roles: ['workspace_admin'] }
    });
    expect(putResult).toEqual([
      expect.objectContaining({ user_id: ROLES_USER_ID, role: 'workspace_admin' })
    ]);

    const getResult = await orpc.authProtected.getGlobalRoles({ params: { id: ROLES_USER_ID } });
    expect(getResult).toEqual([
      expect.objectContaining({ user_id: ROLES_USER_ID, role: 'workspace_admin' })
    ]);
  });

  test('PUT /api/auth/users/:id/global-roles rejects invalid role values', async ({
    server,
    orpc
  }) => {
    await createLocalUser(server.db, {
      id: ROLES_INVALID_USER_ID,
      email: 'roles-invalid@e2e.test'
    });

    await expect(
      orpc.authProtected.replaceGlobalRoles({
        params: { id: ROLES_INVALID_USER_ID },
        body: { roles: ['not-a-real-role' as never] }
      })
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });
});

test.describe('login throttling', () => {
  const wrongLogin = (
    orpc: ReturnType<typeof createTestORPCClient>,
    username: string,
    password = 'wrong-password'
  ) => orpc.auth.login({ body: { username, password } });

  test('locks the account after repeated failures, even for the right password', async ({
    server,
    orpc
  }) => {
    const { password } = await createLocalUser(server.db, {
      id: '00000000-0000-4000-8000-0000000000a1',
      userId: 'throttle-user',
      email: 'throttle@e2e.test'
    });

    for (let i = 0; i < 5; i++) {
      await expect(wrongLogin(orpc, 'throttle-user')).rejects.toMatchObject({
        code: 'UNAUTHORIZED'
      });
    }

    await expect(wrongLogin(orpc, 'throttle-user', password)).rejects.toMatchObject({
      code: 'TOO_MANY_REQUESTS',
      data: { retry_after_seconds: expect.any(Number) }
    });
    // Signing in by email shares the same budget
    await expect(wrongLogin(orpc, 'throttle@e2e.test', password)).rejects.toMatchObject({
      code: 'TOO_MANY_REQUESTS'
    });
  });

  test('throttles unknown usernames exactly like real ones', async ({ orpc }) => {
    for (let i = 0; i < 5; i++) {
      await expect(wrongLogin(orpc, 'no-such-user')).rejects.toMatchObject({
        code: 'UNAUTHORIZED'
      });
    }
    await expect(wrongLogin(orpc, 'no-such-user')).rejects.toMatchObject({
      code: 'TOO_MANY_REQUESTS'
    });
  });

  test('a successful login resets the failure counter', async ({ server, orpc }) => {
    const { password } = await createLocalUser(server.db, {
      id: '00000000-0000-4000-8000-0000000000a2',
      userId: 'reset-user',
      email: 'reset@e2e.test'
    });

    for (let round = 0; round < 3; round++) {
      for (let i = 0; i < 4; i++) {
        await expect(wrongLogin(orpc, 'reset-user')).rejects.toMatchObject({
          code: 'UNAUTHORIZED'
        });
      }
      await expect(wrongLogin(orpc, 'reset-user', password)).resolves.toMatchObject({
        token_type: 'Bearer'
      });
    }
  });

  test('an inactive user with a wrong password is indistinguishable from a bad login', async ({
    server,
    orpc
  }) => {
    await createLocalUser(server.db, {
      id: '00000000-0000-4000-8000-0000000000a3',
      userId: 'inactive-throttle',
      email: 'inactive-throttle@e2e.test',
      is_active: false
    });
    await expect(wrongLogin(orpc, 'inactive-throttle')).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
      message: 'Invalid username or password'
    });
  });

  test('blocks an IP after too many failures across usernames', async ({ server }) => {
    const previousLimit = process.env['LOGIN_IP_MAX_ATTEMPTS'];
    const previousProxy = process.env['TRUST_PROXY'];
    process.env['LOGIN_IP_MAX_ATTEMPTS'] = '3';
    process.env['TRUST_PROXY'] = '1';
    try {
      const attempt = async (username: string) => {
        const response = await fetch(`${server.baseUrl}/api/auth/login`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.7' },
          body: JSON.stringify({ username, password: 'nope' })
        });
        return response;
      };
      for (const name of ['ip-a', 'ip-b', 'ip-c']) {
        expect((await attempt(name)).status).toBe(401);
      }
      const blocked = await attempt('ip-d');
      expect(blocked.status).toBe(429);
      expect(Number(blocked.headers.get('retry-after'))).toBeGreaterThan(0);
    } finally {
      if (previousLimit === undefined) delete process.env['LOGIN_IP_MAX_ATTEMPTS'];
      else process.env['LOGIN_IP_MAX_ATTEMPTS'] = previousLimit;
      if (previousProxy === undefined) delete process.env['TRUST_PROXY'];
      else process.env['TRUST_PROXY'] = previousProxy;
    }
  });

  test('admins can unlock a user and review security events', async ({ server, orpc }) => {
    const { password } = await createLocalUser(server.db, {
      id: '00000000-0000-4000-8000-0000000000a4',
      userId: 'unlock-user',
      email: 'unlock@e2e.test'
    });
    for (let i = 0; i < 5; i++) {
      await expect(wrongLogin(orpc, 'unlock-user')).rejects.toMatchObject({
        code: 'UNAUTHORIZED'
      });
    }
    await expect(wrongLogin(orpc, 'unlock-user', password)).rejects.toMatchObject({
      code: 'TOO_MANY_REQUESTS'
    });

    const users = await orpc.authProtected.listUsers(undefined);
    expect(users.find(u => u.user_id === 'unlock-user')?.locked_until).toEqual(expect.any(String));

    await orpc.authProtected.unlockUser({ params: { id: '00000000-0000-4000-8000-0000000000a4' } });
    await expect(wrongLogin(orpc, 'unlock-user', password)).resolves.toMatchObject({
      token_type: 'Bearer'
    });

    const events = await orpc.authProtected.listEvents({
      query: { user_id: '00000000-0000-4000-8000-0000000000a4' }
    });
    const types = events.map(e => e.event);
    expect(types).toEqual(
      expect.arrayContaining([
        'login_failed',
        'account_locked',
        'login_throttled',
        'account_unlocked',
        'login_success'
      ])
    );
  });

  test('non-admins cannot unlock users or list events', async ({ server }) => {
    const userId = '00000000-0000-4000-8000-0000000000a5';
    await createLocalUser(server.db, { id: userId, userId: 'plain-throttle', email: 'p@e2e.test' });
    const plain = createTestORPCClient(server.baseUrl, await makeAuthHeader(server.db, userId));
    await expect(plain.authProtected.listEvents({ query: {} })).rejects.toMatchObject({
      code: 'FORBIDDEN'
    });
    await expect(
      plain.authProtected.unlockUser({ params: { id: TEST_ADMIN.id } })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
});
