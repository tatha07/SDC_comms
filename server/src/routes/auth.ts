import { Router } from 'express';
import { z } from 'zod';
import { aw, httpError } from '../lib/errors';
import { prisma } from '../db';
import { verifyPassword } from '../lib/password';
import { userDTO } from '../lib/serialize';
import { normalizeRole } from '../lib/constants';
import type { AuthUser } from '../lib/auth-middleware';

const router = Router();

const loginSchema = z.object({
  email: z.string().email('Enter a valid email address'),
  password: z.string().min(1, 'Password is required'),
});

router.post('/login', aw(async (req, res) => {
  const input = loginSchema.parse(req.body);
  const user = await prisma.user.findUnique({
    where: { email: input.email.toLowerCase() },
    include: { department: { select: { id: true, name: true, slug: true } } },
  });
  if (!user || !(await verifyPassword(input.password, user.passwordHash))) {
    throw httpError(401, 'Invalid email or password');
  }
  const authUser: AuthUser = {
    id: user.id,
    name: user.name,
    email: user.email,
    role: normalizeRole(user.role),
    departmentId: user.departmentId,
    department: user.department,
  };
  (req.session as Record<string, unknown>).user = authUser;
  res.json({ user: userDTO(user) });
}));

router.post('/logout', aw((req, res) => {
  // cookie-session clears the session cookie when set to null
  (req as { session?: unknown }).session = null;
  res.status(204).end();
}));

router.get('/me', aw((req, res) => {
  if (!req.user) throw httpError(401, 'Authentication required');
  res.json({ user: req.user });
}));

export default router;
