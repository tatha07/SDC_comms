// Login brute-force protection tests (S5/S8): the limiter mounted on
// POST /api/auth/login. Class-level tests cover the two-bucket semantics with
// independent IPs; route-level tests go through the real middleware chain.
import { describe, it, expect, vi, beforeEach, afterEach, beforeAll } from 'vitest';

import { createLoginRateLimiter, loginLimiter } from '../lib/rate-limit';
import { app, request, resetDb, seedTestUsers } from './helpers';

beforeAll(async () => {
  await resetDb();
  await seedTestUsers();
});

describe('login route rate limiting (S5)', () => {
  beforeEach(() => {
    loginLimiter.clear();
  });

  it('below-threshold failures return the GENERIC 401 — identical for unknown email vs wrong password', async () => {
    const unknownEmail = await request(app)
      .post('/api/auth/login')
      .send({ email: 'ghost@nowhere.dev', password: 'wrong-password' });
    const wrongPassword = await request(app)
      .post('/api/auth/login')
      .send({ email: 'lead@test.dev', password: 'wrong-password' });

    expect(unknownEmail.status).toBe(401);
    expect(wrongPassword.status).toBe(401);
    expect(unknownEmail.body).toEqual(wrongPassword.body);
    expect(unknownEmail.body).toEqual({ error: 'Invalid email or password' });
  });

  it('after max failures the next attempt gets 429 + Retry-After + a generic message', async () => {
    // max failures on one email from the test IP (10 = LOGIN_RATE_LIMIT_MAX default)
    for (let i = 0; i < 10; i++) {
      const res = await request(app)
        .post('/api/auth/login')
        .send({ email: 'bruteforce-target@test.dev', password: 'guess-' + i });
      expect(res.status).toBe(401);
    }
    const blocked = await request(app)
      .post('/api/auth/login')
      .send({ email: 'bruteforce-target@test.dev', password: 'guess-11' });

    expect(blocked.status).toBe(429);
    expect(blocked.body).toEqual({ error: 'Too many login attempts. Try again later.' });
    const retryAfter = Number(blocked.headers['retry-after']);
    expect(Number.isFinite(retryAfter)).toBe(true);
    expect(retryAfter).toBeGreaterThan(0);
    expect(retryAfter).toBeLessThanOrEqual(900); // 15-minute default window
  });

  it('the per-IP bucket blocks a DIFFERENT email from the same source', async () => {
    for (let i = 0; i < 10; i++) {
      await request(app).post('/api/auth/login').send({ email: 'first-target@test.dev', password: 'nope' });
    }
    const otherEmail = await request(app)
      .post('/api/auth/login')
      .send({ email: 'second-target@test.dev', password: 'nope' });

    expect(otherEmail.status).toBe(429);
    expect(Number(otherEmail.headers['retry-after'])).toBeGreaterThan(0);
  });

  it('a legitimate login WITHIN the limits still succeeds and returns the user', async () => {
    for (let i = 0; i < 3; i++) {
      const failed = await request(app)
        .post('/api/auth/login')
        .send({ email: 'member1@test.dev', password: 'typo-' + i });
      expect(failed.status).toBe(401);
    }
    const ok = await request(app)
      .post('/api/auth/login')
      .send({ email: 'member1@test.dev', password: 'password123' });

    expect(ok.status).toBe(200);
    expect(ok.body.user).toMatchObject({ email: 'member1@test.dev', name: 'Meera Member' });
  });
});

describe('LoginRateLimiter two-bucket semantics (unit)', () => {
  it('the EMAIL bucket blocks a second IP hammering the same account', () => {
    const limiter = createLoginRateLimiter({ max: 3, windowMs: 60_000 });
    for (let i = 0; i < 3; i++) limiter.recordFailure('9.9.9.9', 'victim@test.dev');
    expect(limiter.check('9.9.9.9', 'victim@test.dev').allowed).toBe(false);
    // a DIFFERENT IP is still blocked by the shared email bucket
    expect(limiter.check('8.8.8.8', 'victim@test.dev').allowed).toBe(false);
    // …but that other IP may attack a different account
    expect(limiter.check('8.8.8.8', 'other@test.dev').allowed).toBe(true);
  });

  it('the IP bucket blocks a second email from the same source', () => {
    const limiter = createLoginRateLimiter({ max: 3, windowMs: 60_000 });
    for (let i = 0; i < 3; i++) limiter.recordFailure('7.7.7.7', 'first@test.dev');
    expect(limiter.check('7.7.7.7', 'second@test.dev').allowed).toBe(false);
    expect(limiter.check('6.6.6.6', 'second@test.dev').allowed).toBe(true);
  });

  it('email keys are normalized to lowercase (CaseVariants share one bucket)', () => {
    const limiter = createLoginRateLimiter({ max: 2, windowMs: 60_000 });
    limiter.recordFailure('1.1.1.1', 'Victim@Test.Dev');
    limiter.recordFailure('1.1.1.1', 'victim@test.dev');
    expect(limiter.check('2.2.2.2', 'VICTIM@test.dev').allowed).toBe(false);
  });

  it('a successful login RESETS the email bucket but not the IP bucket', () => {
    const limiter = createLoginRateLimiter({ max: 3, windowMs: 60_000 });
    for (let i = 0; i < 3; i++) limiter.recordFailure('5.5.5.5', 'user@test.dev'); // both buckets now full
    expect(limiter.check('5.5.5.5', 'user@test.dev').allowed).toBe(false);
    limiter.recordSuccess('user@test.dev'); // user proved identity → email bucket reset
    // A different IP may now reach the account again: without the reset the shared
    // email bucket would still hold 3 failures and block.
    expect(limiter.check('4.4.4.4', 'user@test.dev').allowed).toBe(true);
    // The IP bucket was NOT reset — 5.5.5.5 keeps its failures for the window.
    expect(limiter.check('5.5.5.5', 'anyone-else@test.dev').allowed).toBe(false);
  });

  it('counters expire with the fixed window (fake timers)', () => {
    vi.useFakeTimers();
    try {
      const limiter = createLoginRateLimiter({ max: 1, windowMs: 60_000 });
      limiter.recordFailure('1.2.3.4', 'a@test.dev');
      expect(limiter.check('1.2.3.4', 'a@test.dev').allowed).toBe(false);
      vi.advanceTimersByTime(60_001); // window elapsed
      expect(limiter.check('1.2.3.4', 'a@test.dev').allowed).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('stale buckets are dropped on access (lazy fixed-window reset)', () => {
    const t0 = 1_000_000;
    const limiter = createLoginRateLimiter({ max: 1, windowMs: 1_000 });
    limiter.recordFailure('1.1.1.1', 'stale@test.dev', t0);
    expect(limiter.check('1.1.1.1', 'stale@test.dev', t0 + 500).allowed).toBe(false);
    // past the window the same key starts a fresh bucket
    expect(limiter.check('1.1.1.1', 'stale@test.dev', t0 + 1_001).allowed).toBe(true);
  });

  it('logs suspicious activity on threshold-cross with email + IP but never the password', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const limiter = createLoginRateLimiter({ max: 2, windowMs: 60_000 });
      limiter.recordFailure('9.9.9.9', 'watched@test.dev');
      expect(warn).not.toHaveBeenCalled(); // below threshold → quiet
      limiter.recordFailure('9.9.9.9', 'watched@test.dev'); // crosses the threshold
      const logged = warn.mock.calls.flat().join(' ');
      expect(logged).toContain('watched@test.dev');
      expect(logged).toContain('9.9.9.9');
      expect(logged).not.toContain('password'); // no credentials in logs
      // a BLOCKED attempt is also logged (S8 suspicious-activity trail)
      limiter.check('9.9.9.9', 'watched@test.dev');
      const blockedLog = warn.mock.calls.flat().join(' ');
      expect(blockedLog).toMatch(/blocked attempt/);
    } finally {
      warn.mockRestore();
    }
  });
});

describe('rate-limit config guardrails', () => {
  it('rejects invalid configs instead of silently disabling protection', () => {
    expect(() => createLoginRateLimiter({ max: 0, windowMs: 1000 })).toThrow(/max/);
    expect(() => createLoginRateLimiter({ max: 1, windowMs: 0 })).toThrow(/windowMs/);
  });
});

afterEach(() => {
  loginLimiter.clear();
});
