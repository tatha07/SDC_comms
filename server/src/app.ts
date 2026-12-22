import express from 'express';
import cookieSession from 'cookie-session';
import path from 'node:path';
import { env } from './env';
import { errorMiddleware } from './lib/errors';
import { normalizeRole } from './lib/constants';
import { prisma } from './db';
import type { AuthUser } from './lib/auth-middleware';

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

export function createApp(): express.Express {
  const app = express();

  app.disable('x-powered-by');
  app.use(express.json({ limit: '1mb' }));

  app.use(
    cookieSession({
      name: 'sdc_session',
      keys: [env.sessionSecret],
      maxAge: 7 * 24 * 60 * 60 * 1000,
      sameSite: 'lax',
      httpOnly: true,
    })
  );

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

  app.use(errorMiddleware);
  return app;
}
