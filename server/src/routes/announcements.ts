import { Router } from 'express';
import type { Request } from 'express';
import { z } from 'zod';
import { aw, httpError } from '../lib/errors';
import { prisma } from '../db';
import { NOTIFICATION_TYPES, ROLES } from '../lib/constants';
import { notifyMany } from '../services/notifications.service';
import type { AuthUser } from '../lib/auth-middleware';

const router = Router();

function requireUser(req: Request): AuthUser {
  if (!req.user) throw httpError(401, 'Authentication required');
  return req.user;
}

const createSchema = z.object({
  title: z.string().min(1, 'Title is required'),
  body: z.string().min(1, 'Body is required'),
  pinned: z.boolean().optional(),
  departmentId: z.string().nullable().default(null),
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
router.get('/', aw(async (req, res) => {
  const user = requireUser(req);
  const announcements = await prisma.announcement.findMany({
    where: { OR: [{ departmentId: null }, { departmentId: user.departmentId }] },
    include: {
      author: { select: { id: true, name: true } },
      department: { select: { id: true, name: true, slug: true } },
    },
    orderBy: [{ pinned: 'desc' }, { createdAt: 'desc' }],
    take: 100,
  });
  res.json({ announcements: (announcements as AnnouncementRow[]).map(announcementDTO) });
}));

// POST / — MANAGEMENT may publish anywhere (departmentId null = club-wide);
// DEPT_LEAD/DEPT_CO_LEAD only their own department; members never.
router.post('/', aw(async (req, res) => {
  const user = requireUser(req);
  const input = createSchema.parse(req.body);

  if (user.role === ROLES.MEMBER) throw httpError(403, 'Members cannot publish announcements');
  if (user.role !== ROLES.MANAGEMENT && input.departmentId !== user.departmentId) {
    throw httpError(403, 'Department leads can only publish announcements for their own department');
  }

  if (input.departmentId) {
    const department = await prisma.department.findUnique({ where: { id: input.departmentId } });
    if (!department) throw httpError(404, 'Department not found');
  }

  const announcement = await prisma.announcement.create({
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
  const row = announcement as AnnouncementRow;

  const audience = (await prisma.user.findMany({
    where: input.departmentId ? { departmentId: input.departmentId } : undefined,
    select: { id: true },
  })) as Array<{ id: string }>;

  await notifyMany({
    userIds: audience.map((u) => u.id),
    type: NOTIFICATION_TYPES.ANNOUNCEMENT_PUBLISHED,
    title: `Announcement: ${input.title}`,
    body: input.body.slice(0, 100),
    announcementId: row.id,
  });

  res.json({ announcement: announcementDTO(row) });
}));

export default router;
