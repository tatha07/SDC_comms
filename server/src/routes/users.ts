import { Router } from 'express';
import type { Request } from 'express';
import { aw, httpError } from '../lib/errors';
import { prisma } from '../db';
import { userDTO } from '../lib/serialize';
import type { AuthUser } from '../lib/auth-middleware';

const router = Router();

function requireUser(req: Request): AuthUser {
  if (!req.user) throw httpError(401, 'Authentication required');
  return req.user;
}

// GET / — club roster for any authenticated user (no secrets), optional department filter.
router.get('/', aw(async (req, res) => {
  requireUser(req);
  const raw = req.query.departmentId;
  const departmentId = typeof raw === 'string' && raw.length > 0 ? raw : undefined;

  const users = await prisma.user.findMany({
    where: departmentId ? { departmentId } : undefined,
    include: { department: { select: { id: true, name: true, slug: true } } },
    orderBy: { name: 'asc' },
  });
  const rows = users as Array<Parameters<typeof userDTO>[0]>;
  res.json({ users: rows.map(userDTO) });
}));

export default router;
