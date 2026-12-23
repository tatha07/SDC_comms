import express from 'express';
import cookieSession from 'cookie-session';
import path from 'node:path';
import { env, normalizeOrigin } from './env';
import { errorMiddleware } from './lib/errors';
import { buildSessionOptions } from './lib/session';
import { normalizeRole } from './lib/constants';
import { buildAllowedOrigins } from './sockets';
import { prisma } from './db';
import type { AuthUser } from './lib/auth-middleware';
import type { RequestHandler } from 'express';

import authRoutes from './routes/auth';
import usersRoutes from './routes/users';
import departmentsRoutes from './routes/departments';
import tagsRoutes from './routes/tags';
import tasksRoutes from './routes/tasks';
import subtasksRoutes from './routes/subtasks';
import projectsRoutes from './routes/projects';
import announcementsRoutes from './routes/announcements';
import messagesRoutes from './routes/messages';
import notificationsRoutes from './routes/notifications';
import dashboardRoutes from './routes/dashboard';

/**
 * Security headers (S6), built per-nodeEnv so tests can exercise both modes:
 *  - X-Content-Type-Options: nosniff — no MIME sniffing on API/SPA responses.
 *  - X-Frame-Options: DENY — the app is never legitimately framed (clickjacking).
 *  - Referrer-Policy: strict-origin-when-cross-origin — no full URLs leaked cross-origin.
 *  - HSTS ONLY in production — dev/demo run on plain http://localhost where forcing
 *    HTTPS would break the browser session. max-age 1 year + includeSubDomains is the
 *    baseline recommendation for an HTTPS-only deployment.
 * CSP is deliberately NOT set yet: a strict policy needs a full audit of every SPA
 * asset (bundled/inline styles+scripts) first; shipping a half-tested CSP that breaks
 * the UI is worse than shipping none (documented as a remaining limitation).
 */
export function createSecurityHeadersMiddleware(nodeEnv: string): RequestHandler {
  return (_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    if (nodeEnv === 'production') {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    next();
  };
}

/**
 * CSRF protection via Origin validation (OWASP-recommended defense for cookie-session
 * apps, layered on top of SameSite=Lax cookies): browsers attach an Origin header to
 * every cross-site state-changing request, so any POST/PUT/PATCH/DELETE carrying an
 * Origin we did not configure is a cross-site forgery attempt and is rejected.
 *  - Safe methods (GET/HEAD/OPTIONS) pass — they are idempotent and cannot forge state.
 *  - Requests WITHOUT an Origin header are non-browser clients (curl, tests, server-to-
 *    server) — not CSRF-able, and authentication is still enforced downstream.
 * The allowlist is the SAME one Socket.IO uses (buildAllowedOrigins): CORS_ORIGINS +
 * APP_URL in production, the documented local dev origins in dev/test.
 */
export function createOriginCheckMiddleware(
  nodeEnv: string,
  corsOrigins: string[],
  appUrl: string,
  appUrlExplicit = true,
): RequestHandler {
  const allowed = new Set(buildAllowedOrigins(nodeEnv, corsOrigins, appUrl, appUrlExplicit));
  return (req, res, next) => {
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next();
    const origin = req.headers.origin;
    if (!origin) return next();
    if (allowed.has(normalizeOrigin(origin))) return next();
    res.status(403).json({ error: 'Cross-origin request rejected' });
  };
}

/**
 * CSRF double-submit verification (Q.1 follow-up, layered under the origin check
 * and SameSite=Lax cookies): the session carries a random csrfToken issued at
 * login; a mutation that PRESENTS an x-csrf-token header must match it (403 on
 * mismatch). Requests without the header — non-browser tools, legacy clients —
 * keep today's behavior and remain guarded by the origin allowlist, so no
 * existing API consumer breaks. Browsers cannot attach custom headers to
 * cross-site form posts, so once the SPA echoes the token this is a complete
 * synchronizer-token defense independent of Origin/SameSite support.
 */
export function createCsrfTokenMiddleware(): RequestHandler {
  return (req, res, next) => {
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next();
    const sessionToken = (req.session as { csrfToken?: string } | undefined)?.csrfToken;
    const headerToken = req.headers['x-csrf-token'];
    if (typeof sessionToken !== 'string' || headerToken === undefined) {
      return next(); // legacy path: no token in session, or client does not participate
    }
    const presented = Array.isArray(headerToken) ? headerToken[0] : headerToken;
    if (sessionToken === presented) return next();
    res.status(403).json({ error: 'CSRF token mismatch' });
  };
}

export function createApp(): express.Express {
  const app = express();

  app.disable('x-powered-by');
  // When TRUST_PROXY is enabled we sit behind exactly ONE trusted reverse-proxy hop, so
  // Express derives req.ip from X-Forwarded-For. Without it (default) proxy headers are
  // ignored — a spoofed X-Forwarded-For cannot dodge the login rate limiter.
  app.set('trust proxy', env.trustProxy ? 1 : false);
  app.use(express.json({ limit: '1mb' }));
  app.use(createSecurityHeadersMiddleware(env.nodeEnv));
  app.use(createOriginCheckMiddleware(env.nodeEnv, env.corsOrigins, env.appUrl, env.appUrlExplicit));

  app.use(cookieSession(buildSessionOptions(env.nodeEnv, env.sessionSecret)));
  // After cookieSession so req.session is populated; before the routes so every
  // mutation is guarded.
  app.use(createCsrfTokenMiddleware());

  // Load the session user (if any) onto req.user.
  app.use((req, _res, next) => {
    const sessionUser = (req.session as Record<string, unknown> | undefined)?.user as AuthUser | undefined;
    if (sessionUser?.id) {
      // refresh role/department from DB (cheap single query, keeps stale sessions safe)
      prisma.user
        .findUnique({
          where: { id: sessionUser.id },
          include: { department: { select: { id: true, name: true, slug: true } } },
        })
        .then((u: { id: string; name: string; email: string; role: string; departmentId: string; department: { id: string; name: string; slug: string } } | null) => {
          (req as express.Request & { user?: AuthUser }).user = u
            ? {
                id: u.id,
                name: u.name,
                email: u.email,
                role: normalizeRole(u.role),
                departmentId: u.departmentId,
                department: u.department,
              }
            : undefined;
          next();
        })
        .catch(() => next());
    } else {
      next();
    }
  });

  app.get('/api/health', (_req, res) => res.json({ ok: true, name: 'SDC Workspace API' }));

  app.use('/api/auth', authRoutes);
  app.use('/api/users', usersRoutes);
  app.use('/api/departments', departmentsRoutes);
  app.use('/api/tags', tagsRoutes);
  app.use('/api/tasks', tasksRoutes);
  app.use('/api/subtasks', subtasksRoutes);
  app.use('/api/projects', projectsRoutes);
  app.use('/api/announcements', announcementsRoutes);
  app.use('/api', messagesRoutes); // /api/tasks/:id/messages lives under the task path
  app.use('/api/notifications', notificationsRoutes);
  app.use('/api/dashboard', dashboardRoutes);

  // Serve the built SPA (client/dist) when present — one-origin deploys.
  const clientDist = path.resolve(__dirname, '..', '..', 'client', 'dist');
  app.use(express.static(clientDist));
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api') || req.path.startsWith('/socket.io')) return next();
    res.sendFile(path.join(clientDist, 'index.html'), (err) => {
      if (err) res.status(404).json({ error: 'Client build not found — run the client build first' });
    });
  });

  // Anything that fell through (unknown /api/* paths, stray methods) gets a JSON 404
  // (S7) — the SPA catch-all above next()s on /api + /socket.io, and this must sit
  // before the error middleware so it, not Express's default HTML page, answers.
  app.use((_req, res) => {
    res.status(404).json({ error: 'Not found' });
  });

  app.use(errorMiddleware);
  return app;
}
