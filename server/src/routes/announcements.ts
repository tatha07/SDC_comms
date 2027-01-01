import { Router } from 'express';
import type { Request } from 'express';
import { z } from 'zod';
import { aw, httpError } from '../lib/errors';
import { prisma } from '../db';
import { NOTIFICATION_TYPES, ROLES } from '../lib/constants';
import { isLeadTeam } from '../lib/auth-middleware';
import { isDevAccount } from '../lib/dev-account';
import { createNotifications, emitNotificationRows } from '../services/notifications.service';
import type { AuthUser } from '../lib/auth-middleware';

const router = Router();

function requireUser(req: Request): AuthUser {
  if (!req.user) throw httpError(401, 'Authentication required');
  return req.user;
}

const createSchema = z.object({
  title: z.string().min(1, 'Title is required').max(200, 'Title is too long (200 characters max)'),
  body: z.string().min(1, 'Body is required').max(10_000, 'Body is too long (10000 characters max)'),
  pinned: z.boolean().optional(),
  departmentId: z.string().max(200, 'Invalid department id').nullable().default(null),
});

interface AnnouncementRow {
  id: string;
  title: string;
  body: string;
  pinned: boolean;
  createdAt: Date;
  author: { id: string; name: string };
  department: { id: string; name: string; slug: string } | null;
}

function announcementDTO(a: AnnouncementRow) {
  return {
    id: a.id,
    title: a.title,
    body: a.body,
    author: { id: a.author.id, name: a.author.name },
    department: a.department
      ? { id: a.department.id, name: a.department.name, slug: a.department.slug }
      : null,
    pinned: a.pinned,
    createdAt: a.createdAt.toISOString(),
  };
}

// GET / — club-wide announcements plus the caller's department's; pinned first, then newest.
// The seeded dev account sees EVERY department's feed (it can publish for any department —
// a read scope narrower than its write scope would silently hide its own posts).
router.get('/', aw(async (req, res) => {
  const user = requireUser(req);
  const announcements = await prisma.announcement.findMany({
    where: isDevAccount(user) ? undefined : { OR: [{ departmentId: null }, { departmentId: user.departmentId }] },
    include: {
      author: { select: { id: true, name: true } },
      department: { select: { id: true, name: true, slug: true } },
    },
    orderBy: [{ pinned: 'desc' }, { createdAt: 'desc' }],
    take: 100,
  });
  res.json({ announcements: announcements.map(announcementDTO) });
}));

// POST / — only LEAD/CO_LEAD may publish, and only for their own department
// (input.departmentId must equal the publisher's). Core members cannot publish,
// club-wide (departmentId null) is rejected: there is no club-wide role anymore.
// The ONE exception is the seeded dev account (lib/dev-account.ts): it may publish
// for ANY department — one login covers every domain. Club-wide (null) stays
// rejected for it too: only the department-mismatch check is bypassed, nothing else.
router.post('/', aw(async (req, res) => {
  const user = requireUser(req);
  const input = createSchema.parse(req.body);

  if (user.role === ROLES.CORE_MEMBER) throw httpError(403, 'Core members cannot publish announcements');
  if (!isLeadTeam(user)) throw httpError(403, 'Only leads and co-leads can publish announcements');
  if (input.departmentId == null) {
    throw httpError(403, 'Club-wide publishing is not available — choose your department');
  }
  if (input.departmentId !== user.departmentId && !isDevAccount(user)) {
    throw httpError(403, 'You can only publish announcements for your own department');
  }

  if (input.departmentId) {
    const department = await prisma.department.findUnique({ where: { id: input.departmentId } });
    if (!department) throw httpError(404, 'Department not found');
  }

  const audience = await prisma.user.findMany({
    where: input.departmentId ? { departmentId: input.departmentId } : undefined,
    select: { id: true },
  });

  // Announcement + its notification rows commit atomically; socket emits run post-commit.
  const { row, notificationRows } = await prisma.$transaction(async (tx) => {
    const created = await tx.announcement.create({
      data: {
        title: input.title,
        body: input.body,
        pinned: input.pinned ?? false,
        authorId: user.id,
        departmentId: input.departmentId,
      },
      include: {
        author: { select: { id: true, name: true } },
        department: { select: { id: true, name: true, slug: true } },
      },
    });
    const rows = await createNotifications(tx, {
      userIds: audience.map((u) => u.id),
      type: NOTIFICATION_TYPES.ANNOUNCEMENT_PUBLISHED,
      title: `Announcement: ${input.title}`,
      body: input.body.slice(0, 100),
      announcementId: created.id,
    });
    return { row: created, notificationRows: rows };
  });
  emitNotificationRows(notificationRows);

  res.json({ announcement: announcementDTO(row) });
}));

export default router;
