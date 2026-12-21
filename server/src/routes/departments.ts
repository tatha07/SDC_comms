import { Router } from 'express';
import type { Request } from 'express';
import { aw, httpError } from '../lib/errors';
import { prisma } from '../db';
import type { AuthUser } from '../lib/auth-middleware';

const router = Router();

function requireUser(req: Request): AuthUser {
  if (!req.user) throw httpError(401, 'Authentication required');
  return req.user;
}

interface DepartmentRow {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  _count: { tasks: number; users: number };
}

// GET / — all departments with task/user counts, for any authenticated user.
router.get('/', aw(async (req, res) => {
  requireUser(req);
  const departments = await prisma.department.findMany({
    include: { _count: { select: { tasks: true, users: true } } },
    orderBy: { name: 'asc' },
  });
  const rows = departments as DepartmentRow[];
  res.json({
    departments: rows.map((d) => ({
      id: d.id,
      name: d.name,
      slug: d.slug,
      description: d.description ?? null,
      _count: { tasks: d._count.tasks, users: d._count.users },
    })),
  });
}));

export default router;
