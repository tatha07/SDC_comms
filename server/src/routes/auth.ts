import { Router } from 'express';
import { z } from 'zod';
import { aw, httpError } from '../lib/errors';
import { prisma } from '../db';
import { verifyPassword, hashPassword } from '../lib/password';
import { userDTO } from '../lib/serialize';
import { normalizeRole } from '../lib/constants';
import { loginLimiter } from '../lib/rate-limit';
import { generateCsrfToken } from '../lib/session';
import type { AuthUser } from '../lib/auth-middleware';

const router = Router();

/**
 * Timing equalizer: a REAL bcrypt hash (cost 10, same as hashPassword) of a value no
 * account could ever have as its password. Verified against when the email is
 * UNKNOWN, so the response pays the same bcrypt cost as the wrong-password path —
 * otherwise the `!user ||` short-circuit skips bcrypt entirely and the response-time
 * difference (~one DB round-trip vs ~100ms of bcrypt) lets an unauthenticated
 * attacker enumerate which emails have accounts. The 401 message stays identical.
 */
const DUMMY_BCRYPT_HASH = '$2a$10$1tgUYn9hYBu3zvTMsWQT/.jTYZ2Eb2FMglXQxMEnEYfLuw47VmOz2';

const loginSchema = z.object({
  email: z.string().email('Enter a valid email address'),
  password: z.string().min(1, 'Password is required'),
});

// The /login and /change-password handlers below are rate-limited by the custom
// two-bucket LoginRateLimiter (lib/rate-limit.ts, hardening item S5): FAILED attempts
// are counted per source IP AND per normalized email, blocked with 429 + Retry-After,
// and the behavior is covered by rate-limit.test.ts. CodeQL's
// js/missing-rate-limiting query flags both handlers because it only models known
// rate-limiting LIBRARIES (express-rate-limit and friends) and cannot recognize a
// hand-rolled limiter — those two findings are false positives and are dismissed as
// such on the PR; the limiting is real, it is just not a recognizable library call.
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
  // Unknown email burns the same bcrypt work against the dummy hash (see comment above);
  // wrong password pays it against the real hash. Identical timing, identical 401.
  const passwordOk = await verifyPassword(input.password, user ? user.passwordHash : DUMMY_BCRYPT_HASH);
  if (!user || !passwordOk) {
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

const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, 'Current password is required'),
  newPassword: z
    .string()
    .min(8, 'New password must be at least 8 characters')
    .max(200, 'New password is too long (200 characters max)'),
});

// POST /change-password — closes the "seeded demo password forever" hole: accounts are
// provisioned via seed/DB (DECISIONS.md #2) and until now had NO way to change the
// published demo password, so any deployment that seeded its users kept a publicly
// known credential for the life of the account. Authenticated callers prove the
// CURRENT password first; failures feed the same two-bucket rate limiter as login
// (per-IP + per-email), so the endpoint cannot be used to brute-force the old one.
// Rate-limited by the same two-bucket loginLimiter as /login (see the comment above
// for why CodeQL cannot see it).
router.post('/change-password', aw(async (req, res) => {
  const user = req.user;
  if (!user) throw httpError(401, 'Authentication required');
  const ip = req.ip ?? 'unknown';
  const emailKey = user.email.toLowerCase();
  const decision = loginLimiter.check(ip, emailKey);
  if (!decision.allowed) {
    res.setHeader('Retry-After', String(decision.retryAfterSeconds));
    throw httpError(429, 'Too many attempts. Try again later.');
  }
  const input = changePasswordSchema.parse(req.body);

  const row = await prisma.user.findUnique({ where: { id: user.id } });
  if (!row) throw httpError(401, 'Authentication required');
  if (!(await verifyPassword(input.currentPassword, row.passwordHash))) {
    loginLimiter.recordFailure(ip, emailKey);
    throw httpError(401, 'Current password is incorrect');
  }
  if (input.currentPassword === input.newPassword) {
    throw httpError(400, 'New password must be different from the current password');
  }
  await prisma.user.update({
    where: { id: user.id },
    data: { passwordHash: await hashPassword(input.newPassword) },
  });
  // Rotate the CSRF token alongside the credential change (fresh session material;
  // the client re-reads it from /api/auth/me on next load).
  const csrfToken = generateCsrfToken();
  (req.session as Record<string, unknown>).csrfToken = csrfToken;
  loginLimiter.recordSuccess(emailKey);
  res.json({ ok: true, csrfToken });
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
