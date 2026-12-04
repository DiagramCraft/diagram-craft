import type { H3Event } from 'h3';
import { setCookie } from 'h3';

// Scoped to /api/auth (not just /refresh) so the browser also sends it to /api/auth/logout
const REFRESH_COOKIE_PATH = '/api/auth';
// Path used before logout revocation was fixed; cookies issued with it must still be expired
const LEGACY_REFRESH_COOKIE_PATH = '/api/auth/refresh';

const isProduction = () => process.env['NODE_ENV'] === 'production';

export const setAuthCookies = (
  event: H3Event,
  accessToken: string,
  refreshToken: string,
  accessExpiresIn: number,
  refreshExpiresIn: number
) => {
  const secure = isProduction();

  setCookie(event, 'ar_access_token', accessToken, {
    httpOnly: true,
    secure,
    sameSite: 'lax',
    path: '/',
    maxAge: accessExpiresIn
  });

  setCookie(event, 'ar_refresh_token', refreshToken, {
    httpOnly: true,
    secure,
    sameSite: 'lax',
    path: REFRESH_COOKIE_PATH,
    maxAge: refreshExpiresIn
  });

  // Avoid a stale legacy-path cookie shadowing the new one
  setCookie(event, 'ar_refresh_token', '', {
    httpOnly: true,
    secure,
    sameSite: 'lax',
    path: LEGACY_REFRESH_COOKIE_PATH,
    maxAge: 0
  });
};

export const clearAuthCookies = (event: H3Event) => {
  const secure = isProduction();

  setCookie(event, 'ar_access_token', '', {
    httpOnly: true,
    secure,
    sameSite: 'lax',
    path: '/',
    maxAge: 0
  });

  setCookie(event, 'ar_refresh_token', '', {
    httpOnly: true,
    secure,
    sameSite: 'lax',
    path: REFRESH_COOKIE_PATH,
    maxAge: 0
  });

  setCookie(event, 'ar_refresh_token', '', {
    httpOnly: true,
    secure,
    sameSite: 'lax',
    path: LEGACY_REFRESH_COOKIE_PATH,
    maxAge: 0
  });
};
