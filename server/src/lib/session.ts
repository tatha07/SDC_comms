/**
 * Single source of truth for cookie-session options (S2): the HTTP app (app.ts) and the
 * Socket.IO handshake middleware (sockets/index.ts) previously built two separate
 * configs that could drift. Both now call buildSessionOptions, so the cookie behavior
 * is identical whether a request arrives over HTTP or over a socket handshake.
 *
 * The option type comes from the ambient CookieSessionInterfaces namespace declared by
 * @types/cookie-session (not re-exported by the module itself).
 */

export const SESSION_COOKIE_NAME = 'sdc_session';
export const SESSION_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

import crypto from 'node:crypto';

/**
 * Random 256-bit hex token issued into the session at login. Consumed by the
 * double-submit CSRF middleware (app.ts): mutations that PRESENT an x-csrf-token
 * header must match it. Requests without the header remain valid (legacy path,
 * still guarded by the origin allowlist + SameSite=Lax), so existing API
 * consumers are unaffected while the SPA opts into the stronger token defense.
 */
export function generateCsrfToken(): string {
  return crypto.randomBytes(32).toString('hex');
}

export function buildSessionOptions(nodeEnv: string, secret: string): CookieSessionInterfaces.CookieSessionOptions {
  return {
    name: SESSION_COOKIE_NAME,
    keys: [secret],
    maxAge: SESSION_MAX_AGE_MS,
    sameSite: 'lax',
    httpOnly: true,
    // Production is served over HTTPS — the cookie must never travel over plain HTTP.
    // Development/demo run on http://localhost, where a Secure cookie would be dropped.
    secure: nodeEnv === 'production',
  };
}
