import { beforeEach, describe, expect, it, vi } from 'vitest';
import { clearAuthCookies, setAuthCookies } from './cookies';

vi.mock('h3', () => ({
  setCookie: vi.fn()
}));

import { setCookie } from 'h3';

const mockSetCookie = vi.mocked(setCookie);

const mockEvent = {} as Parameters<typeof setAuthCookies>[0];

beforeEach(() => {
  mockSetCookie.mockClear();
  delete process.env['NODE_ENV'];
});

describe('setAuthCookies', () => {
  it('sets access and refresh tokens with correct names and values', () => {
    setAuthCookies(mockEvent, 'access-tok', 'refresh-tok', 900, 604800);

    expect(mockSetCookie).toHaveBeenCalledTimes(3);
    expect(mockSetCookie).toHaveBeenCalledWith(
      mockEvent,
      'ar_access_token',
      'access-tok',
      expect.any(Object)
    );
    expect(mockSetCookie).toHaveBeenCalledWith(
      mockEvent,
      'ar_refresh_token',
      'refresh-tok',
      expect.any(Object)
    );
  });

  it('sets access token options correctly', () => {
    setAuthCookies(mockEvent, 'access-tok', 'refresh-tok', 900, 604800);

    const accessCall = mockSetCookie.mock.calls[0];
    expect(accessCall).toBeDefined();
    const [, , , accessOpts] = accessCall!;
    expect(accessOpts).toMatchObject({
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
      maxAge: 900
    });
  });

  it('sets refresh token with 7-day maxAge and scoped path', () => {
    setAuthCookies(mockEvent, 'access-tok', 'refresh-tok', 900, 604800);

    const refreshCall = mockSetCookie.mock.calls[1];
    expect(refreshCall).toBeDefined();
    const [, , , refreshOpts] = refreshCall!;
    expect(refreshOpts).toMatchObject({
      httpOnly: true,
      sameSite: 'lax',
      path: '/api/auth',
      maxAge: 7 * 24 * 3600
    });
  });

  it('expires the legacy-path refresh cookie', () => {
    setAuthCookies(mockEvent, 'access-tok', 'refresh-tok', 900, 604800);

    expect(mockSetCookie).toHaveBeenCalledWith(
      mockEvent,
      'ar_refresh_token',
      '',
      expect.objectContaining({ path: '/api/auth/refresh', maxAge: 0 })
    );
  });

  it('sets secure=false outside production', () => {
    process.env['NODE_ENV'] = 'development';
    setAuthCookies(mockEvent, 'a', 'r', 60, 604800);

    for (const call of mockSetCookie.mock.calls) {
      expect(call[3]).toMatchObject({ secure: false });
    }
  });

  it('sets secure=true in production', () => {
    process.env['NODE_ENV'] = 'production';
    setAuthCookies(mockEvent, 'a', 'r', 60, 604800);

    for (const call of mockSetCookie.mock.calls) {
      expect(call[3]).toMatchObject({ secure: true });
    }
  });
});

describe('clearAuthCookies', () => {
  it('clears both cookies by setting empty values and maxAge 0', () => {
    clearAuthCookies(mockEvent);

    expect(mockSetCookie).toHaveBeenCalledTimes(3);
    expect(mockSetCookie).toHaveBeenCalledWith(
      mockEvent,
      'ar_access_token',
      '',
      expect.objectContaining({ maxAge: 0 })
    );
    expect(mockSetCookie).toHaveBeenCalledWith(
      mockEvent,
      'ar_refresh_token',
      '',
      expect.objectContaining({ maxAge: 0 })
    );
  });

  it('preserves correct paths when clearing', () => {
    clearAuthCookies(mockEvent);

    const accessCall = mockSetCookie.mock.calls.find(c => c[1] === 'ar_access_token');
    const refreshPaths = mockSetCookie.mock.calls
      .filter(c => c[1] === 'ar_refresh_token')
      .map(c => (c[3] as { path: string }).path);

    expect(accessCall?.[3]).toMatchObject({ path: '/' });
    expect(refreshPaths).toEqual(['/api/auth', '/api/auth/refresh']);
  });
});
