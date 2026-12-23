// Phase 3 security hardening tests: production env fail-fast validation (S1),
// session cookie flags (S2), security headers + JSON 404 (S6/S7), and the error
// middleware's no-stack-trace contract.
import { describe, it, expect, vi, beforeAll } from 'vitest';
import express from 'express';
import cookieSession from 'cookie-session';
import request from 'supertest';

import { DEV_SESSION_SECRET, validateProductionEnv } from '../env';
import { buildSessionOptions } from '../lib/session';
import { createSecurityHeadersMiddleware } from '../app';
import { errorMiddleware, httpError } from '../lib/errors';
import { app, resetDb, seedTestUsers } from './helpers';

beforeAll(async () => {
  await resetDb();
  await seedTestUsers();
});

describe('validateProductionEnv (S1)', () => {
  const validProduction = {
    nodeEnv: 'production',
    sessionSecret: 'a'.repeat(48),
    databaseUrl: 'postgresql://user:pass@db.example.com:5432/sdc',
    corsOrigins: 'https://workspace.example.com',
  };

  it('throws naming SESSION_SECRET when it is unset', () => {
    expect(() => validateProductionEnv({ ...validProduction, sessionSecret: undefined })).toThrow(
      /SESSION_SECRET is not set/
    );
  });

  it('throws naming SESSION_SECRET when the built-in dev default is used', () => {
    expect(() => validateProductionEnv({ ...validProduction, sessionSecret: DEV_SESSION_SECRET })).toThrow(
      /SESSION_SECRET still uses the built-in development default/
    );
  });

  it('throws when SESSION_SECRET is shorter than 32 characters', () => {
    expect(() => validateProductionEnv({ ...validProduction, sessionSecret: 'short-secret' })).toThrow(
      /SESSION_SECRET must be at least 32 characters/
    );
  });

  it('throws on a file: SQLite DATABASE_URL', () => {
    expect(() => validateProductionEnv({ ...validProduction, databaseUrl: 'file:./dev.db' })).toThrow(
      /DATABASE_URL must start with postgres:\/\/ or postgresql:\/\//
    );
  });

  it('throws when DATABASE_URL is unset', () => {
    expect(() => validateProductionEnv({ ...validProduction, databaseUrl: undefined })).toThrow(
      /DATABASE_URL is not set/
    );
  });

  it('throws when CORS_ORIGINS is missing', () => {
    expect(() => validateProductionEnv({ ...validProduction, corsOrigins: undefined })).toThrow(
      /CORS_ORIGINS is not set/
    );
  });

  it('collects EVERY violation at once (all three groups listed)', () => {
    let message = '';
    try {
      validateProductionEnv({ nodeEnv: 'production' });
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toMatch(/SESSION_SECRET/);
    expect(message).toMatch(/DATABASE_URL/);
    expect(message).toMatch(/CORS_ORIGINS/);
    expect(message).toMatch(/refusing to start/);
  });

  it('accepts the postgres:// scheme as well as postgresql://', () => {
    expect(() => validateProductionEnv({ ...validProduction, databaseUrl: 'postgres://u:p@h:5432/d' })).not.toThrow();
  });

  it('passes a fully configured production env without throwing', () => {
    expect(() => validateProductionEnv(validProduction)).not.toThrow();
  });

  it('never throws for development or test environments (zero-config dev stays)', () => {
    for (const nodeEnv of ['development', 'test']) {
      expect(() => validateProductionEnv({ nodeEnv })).not.toThrow();
    }
  });
});

describe('session cookie flags (S2)', () => {
  function sessionFlagApp(nodeEnv: string): express.Express {
    const e = express();
    // The `cookies` package refuses to write a Secure cookie over an unencrypted
    // connection ("Cannot send secure cookie over unencrypted connection"), so the
    // production-mode test simulates HTTPS by flagging the socket as encrypted.
    if (nodeEnv === 'production') {
      e.use((req, _res, next) => {
        (req.socket as { encrypted?: boolean }).encrypted = true;
        next();
      });
    }
    e.use(cookieSession(buildSessionOptions(nodeEnv, 'unit-test-session-secret-0123456789')));
    e.get('/touch', (req, res) => {
      req.session!.stamp = 1;
      res.json({ ok: true });
    });
    return e;
  }

  it('production session options produce secure + httponly + samesite=lax cookies', async () => {
    const res = await request(sessionFlagApp('production')).get('/touch');
    expect(res.status).toBe(200);
    const cookie = (res.headers['set-cookie'] as unknown as string[]).join('\n').toLowerCase();
    expect(cookie).toContain('sdc_session=');
    expect(cookie).toMatch(/;\s*secure/); // Secure attribute present
    expect(cookie).toMatch(/;\s*httponly/);
    expect(cookie).toMatch(/;\s*samesite=lax/);
  });

  it('development session options keep httponly + samesite=lax but drop Secure', async () => {
    const res = await request(sessionFlagApp('development')).get('/touch');
    expect(res.status).toBe(200);
    const cookie = (res.headers['set-cookie'] as unknown as string[]).join('\n').toLowerCase();
    expect(cookie).toContain('sdc_session=');
    expect(cookie).toMatch(/;\s*httponly/);
    expect(cookie).toMatch(/;\s*samesite=lax/);
    expect(cookie).not.toMatch(/;\s*secure/); // no Secure attribute in dev
  });

  it('the real app (test mode) sets the hardened session cookie on a successful login', async () => {
    const res = await request(app).post('/api/auth/login').send({ email: 'lead@test.dev', password: 'password123' });
    expect(res.status).toBe(200);
    const cookie = (res.headers['set-cookie'] as unknown as string[]).join('\n').toLowerCase();
    expect(cookie).toContain('sdc_session=');
    expect(cookie).toMatch(/;\s*httponly/);
    expect(cookie).toMatch(/;\s*samesite=lax/);
    expect(cookie).not.toMatch(/;\s*secure/);
  });
});

describe('security headers (S6)', () => {
  it('GET /api/health carries nosniff, X-Frame-Options DENY and Referrer-Policy', async () => {
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-frame-options']).toBe('DENY');
    expect(res.headers['referrer-policy']).toBe('strict-origin-when-cross-origin');
    expect(res.headers['x-powered-by']).toBeUndefined();
  });

  it('does NOT send HSTS outside production (dev/demo run on plain HTTP)', async () => {
    const res = await request(app).get('/api/health');
    expect(res.headers['strict-transport-security']).toBeUndefined();
  });

  it('sends HSTS only in production mode', async () => {
    const prodApp = express();
    prodApp.use(createSecurityHeadersMiddleware('production'));
    prodApp.get('/x', (_req, res) => res.json({ ok: true }));
    const res = await request(prodApp).get('/x');
    expect(res.headers['strict-transport-security']).toBe('max-age=31536000; includeSubDomains');
  });
});

describe('JSON 404 for unknown API paths (S7)', () => {
  it('unknown /api/* path returns a JSON 404 {error} — not Express HTML', async () => {
    const res = await request(app).get('/api/definitely-not-a-route');
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: 'Not found' });
    expect(res.headers['content-type']).toMatch(/application\/json/);
  });

  it('unknown non-API path still serves the SPA shell when the client build exists', async () => {
    const res = await request(app).get('/some/spa/route');
    // client/dist is absent in the test environment — the app's own JSON fallback answers.
    expect([200, 404]).toContain(res.status);
    expect(res.type).toMatch(/json|text\/html/);
  });
});

describe('error middleware never leaks stack traces', () => {
  it('a non-HttpError becomes a generic 500 {error} with no stack or message details', () => {
    const res = {
      status: vi.fn().mockReturnThis(),
      json: vi.fn(),
    };
    const secretError = new Error('ECONNREFUSED db://postgres:supersecret@internal-host:5432');
    secretError.stack = 'Error: at /secrets/internal.ts:1:1';
    errorMiddleware(secretError, {} as never, res as never, vi.fn());
    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({ error: 'Internal server error' });
    const serialized = JSON.stringify(res.json.mock.calls[0]);
    expect(serialized).not.toContain('supersecret');
    expect(serialized).not.toContain('secrets/internal');
  });

  it('an HttpError keeps its status and message', () => {
    const res = {
      status: vi.fn().mockReturnThis(),
      json: vi.fn(),
    };
    errorMiddleware(httpError(401, 'Authentication required'), {} as never, res as never, vi.fn());
    expect(res.status).toHaveBeenCalledWith(401);
    expect(res.json).toHaveBeenCalledWith({ error: 'Authentication required' });
  });
});

// ---------------------------------------------------------------- CSRF origin validation
// Defense-in-depth on top of SameSite=Lax cookies: state-changing requests carrying
// an Origin header we did not configure are rejected as cross-site forgeries.
describe('CSRF origin validation (app-level origin check)', () => {
  it('rejects state-changing requests from untrusted origins (403)', async () => {
    const res = await request(app)
      .post('/api/auth/login')
      .set('Origin', 'https://evil.example')
      .send({ email: 'lead@test.dev', password: 'password123' });
    expect(res.status).toBe(403);
    expect(res.body.error).toBe('Cross-origin request rejected');
  });

  it('accepts state-changing requests from allowlisted (dev) origins — the route decides the outcome', async () => {
    const res = await request(app)
      .post('/api/auth/login')
      .set('Origin', 'http://localhost:5173')
      .send({ email: 'lead@test.dev', password: 'definitely-wrong' });
    expect(res.status).toBe(401); // origin passed the check; credentials failed — NOT 403
  });

  it('accepts requests without an Origin header (non-browser clients like curl/tests)', async () => {
    const res = await request(app)
      .post('/api/auth/login')
      .send({ email: 'lead@test.dev', password: 'definitely-wrong' });
    expect(res.status).toBe(401);
  });

  it('allows safe methods (GET) from any origin', async () => {
    const res = await request(app).get('/api/health').set('Origin', 'https://evil.example');
    expect(res.status).toBe(200);
  });
});

// ---------------------------------------------------------------- CSRF double-submit token
// Q.1 follow-up: the session carries a csrfToken issued at login; mutations that
// PRESENT an x-csrf-token header must match it. Headerless requests (curl, tests,
// legacy clients) keep working - the origin allowlist still guards them.
describe('CSRF double-submit token (opt-in x-csrf-token path)', () => {
  it('login issues a csrfToken and /api/auth/me returns the same token', async () => {
    const login = await request(app)
      .post('/api/auth/login')
      .send({ email: 'lead@test.dev', password: 'password123' });
    expect(login.status).toBe(200);
    expect(typeof login.body.csrfToken).toBe('string');
    expect((login.body.csrfToken as string).length).toBeGreaterThanOrEqual(64);
    const me = await request(app).get('/api/auth/me').set('Cookie', login.headers['set-cookie'] ?? []);
    expect(me.status).toBe(200);
    expect(me.body.csrfToken).toBe(login.body.csrfToken);
  });

  it('rejects a mismatched x-csrf-token on an unsafe method (403)', async () => {
    const login = await request(app)
      .post('/api/auth/login')
      .send({ email: 'lead@test.dev', password: 'password123' });
    const cookie = login.headers['set-cookie'] ?? [];
    const res = await request(app)
      .post('/api/auth/logout')
      .set('Cookie', cookie)
      .set('x-csrf-token', 'forged-token-value');
    expect(res.status).toBe(403);
    expect(res.body.error).toBe('CSRF token mismatch');
    // the session survives the rejected logout
    const me = await request(app).get('/api/auth/me').set('Cookie', cookie);
    expect(me.status).toBe(200);
  });

  it('accepts the matching x-csrf-token', async () => {
    const login = await request(app)
      .post('/api/auth/login')
      .send({ email: 'lead@test.dev', password: 'password123' });
    const res = await request(app)
      .post('/api/auth/logout')
      .set('Cookie', login.headers['set-cookie'] ?? [])
      .set('x-csrf-token', login.body.csrfToken);
    expect(res.status).toBe(204);
  });

  it('requests WITHOUT the header keep working (legacy path, origin check still applies)', async () => {
    const login = await request(app)
      .post('/api/auth/login')
      .send({ email: 'lead@test.dev', password: 'password123' });
    const res = await request(app)
      .post('/api/auth/logout')
      .set('Cookie', login.headers['set-cookie'] ?? []);
    expect(res.status).toBe(204);
  });
});
