import { Router } from 'express';
import { z } from 'zod';
import { aw, httpError } from '../lib/errors';
import { prisma } from '../db';
import { verifyPassword } from '../lib/password';
import { userDTO } from '../lib/serialize';
import { normalizeRole } from '../lib/constants';
import { loginLimiter } from '../lib/rate-limit';
import { generateCsrfToken } from '../lib/session';
import type { AuthUser } from '../lib/auth-middleware';

const router = Router();

const loginSchema = z.object({
  email: z.string().email('Enter a valid email address'),
  password: z.string().min(1, 'Password is required'),
});

router.post('/login', aw(async (req, res) => {
  // Brute-force gate (S5): two fixed windows — per source IP and per email — checked
  // together BEFORE any password work. Blocked attempts get 429 + Retry-After with a
  // generic message; only FAILED logins consume quota (see lib/rate-limit.ts).
  const ip = req.ip ?? 'unknown';
  const rawEmail = (req.body as { email?: unknown } | undefined)?.email;
  const emailKey = typeof rawEmail === 'string' ? rawEmail.trim().toLowerCase() : '';
  const decision = loginLimiter.check(ip, emailKey);
  if (!decision.allowed) {
    res.setHeader('Retry-After', String(decision.retryAfterSeconds));
    throw httpError(429, 'Too many login attempts. Try again later.');
  }

  const input = loginSchema.parse(req.body);
  const user = await prisma.user.findUnique({
    where: { email: input.email.toLowerCase() },
    include: { department: { select: { id: true, name: true, slug: true } } },
  });
  if (!user || !(await verifyPassword(input.password, user.passwordHash))) {
    loginLimiter.recordFailure(ip, emailKey);
    // Deliberately identical for unknown email vs wrong password — no account enumeration.
    throw httpError(401, 'Invalid email or password');
  }
  loginLimiter.recordSuccess(emailKey);
  const authUser: AuthUser = {
    id: user.id,
    name: user.name,
    email: user.email,
    role: normalizeRole(user.role),
    departmentId: user.departmentId,
    department: user.department,
  };
  (req.session as Record<string, unknown>).user = authUser;
  // Double-submit CSRF token: stored in the (signed, HttpOnly) session and returned to
  // the SPA so it can echo it back on mutations via the x-csrf-token header.
  const csrfToken = generateCsrfToken();
  (req.session as Record<string, unknown>).csrfToken = csrfToken;
  res.json({ user: userDTO(user), csrfToken });
}));

router.post('/logout', aw((req, res) => {
  // cookie-session clears the session cookie when set to null
  (req as { session?: unknown }).session = null;
  res.status(204).end();
}));

router.get('/me', aw((req, res) => {
  if (!req.user) throw httpError(401, 'Authentication required');
  // Sessions issued before the CSRF-token feature have none — null keeps those clients
  // on the legacy (headerless) path instead of forcing a re-login.
  const csrfToken = (req.session as { csrfToken?: string } | undefined)?.csrfToken ?? null;
  res.json({ user: req.user, csrfToken });
}));

export default router;
