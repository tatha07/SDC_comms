import { Router } from 'express';
import type { Request } from 'express';
import { aw, httpError } from '../lib/errors';
import { prisma } from '../db';
import { notificationDTO } from '../services/notifications.service';
import type { AuthUser } from '../lib/auth-middleware';

const router = Router();

function requireUser(req: Request): AuthUser {
  if (!req.user) throw httpError(401, 'Authentication required');
  return req.user;
}

type NotificationRow = Parameters<typeof notificationDTO>[0];

// GET / — the caller's notifications, newest first (capped at 100).
router.get('/', aw(async (req, res) => {
  const user = requireUser(req);
  const notifications = await prisma.notification.findMany({
    where: { userId: user.id },
    orderBy: { createdAt: 'desc' },
    take: 100,
  });
  res.json({ notifications: (notifications as NotificationRow[]).map(notificationDTO) });
}));

// POST /read-all — mark every own notification as read.
router.post('/read-all', aw(async (req, res) => {
  const user = requireUser(req);
  await prisma.notification.updateMany({
    where: { userId: user.id, read: false },
    data: { read: true },
  });
  res.status(204).end();
}));

// POST /:id/read — mark one own notification as read (404 for other users' rows).
router.post('/:id/read', aw(async (req, res) => {
  const user = requireUser(req);
  const existing = (await prisma.notification.findUnique({
    where: { id: req.params.id },
  })) as NotificationRow | null;
  if (!existing || existing.userId !== user.id) throw httpError(404, 'Notification not found');

  const notification = await prisma.notification.update({
    where: { id: existing.id },
    data: { read: true },
  });
  res.json({ notification: notificationDTO(notification as NotificationRow) });
}));

export default router;
