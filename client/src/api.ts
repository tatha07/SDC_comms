export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/**
 * Dispatched on `window` when a request OUTSIDE /api/auth/* fails with 401 —
 * the session expired or was revoked mid-use. AuthProvider listens, signs the
 * user out and routes to /login. Auth-endpoint 401s (bad credentials on the
 * login form, /api/auth/me probes) deliberately never dispatch it: the login
 * page renders its own inline error and must not enter redirect handling.
 */
export const SESSION_EXPIRED_EVENT = 'sdc:session-expired';

/**
 * Double-submit CSRF token issued by the server at login (also served by /api/auth/me).
 * Held in module scope (never in a readable cookie or localStorage) and attached to
 * every non-GET request once set. Cleared on logout. Requests without it are still
 * accepted by the server (origin-check + SameSite=Lax guard them); the SPA opts in
 * to the stronger synchronizer-token defense.
 */
let csrfToken: string | null = null;

export function setCsrfToken(token: string | null | undefined): void {
  csrfToken = typeof token === 'string' && token.length > 0 ? token : null;
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (csrfToken && method !== 'GET') headers['x-csrf-token'] = csrfToken;
  const res = await fetch(path, {
    method,
    credentials: 'include',
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let data: unknown = null;
  try { data = await res.json(); } catch { data = null; }
  if (!res.ok) {
    if (res.status === 401 && !path.startsWith('/api/auth/')) {
      window.dispatchEvent(new CustomEvent(SESSION_EXPIRED_EVENT));
    }
    const msg = (data as { error?: string } | null)?.error ?? `Request failed (${res.status})`;
    throw new ApiError(res.status, msg);
  }
  return data as T;
}

export const api = {
  get: <T>(path: string) => request<T>('GET', path),
  post: <T>(path: string, body?: unknown) => request<T>('POST', path, body ?? {}),
  put: <T>(path: string, body?: unknown) => request<T>('PUT', path, body ?? {}),
  patch: <T>(path: string, body?: unknown) => request<T>('PATCH', path, body ?? {}),
  del: <T>(path: string) => request<T>('DELETE', path),
};
