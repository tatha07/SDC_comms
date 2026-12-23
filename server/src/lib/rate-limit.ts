/**
 * Login brute-force protection (S5): fixed-window in-memory limiter mounted on
 * POST /api/auth/login. TWO buckets are checked together — per source IP and per
 * normalized (lowercased) email — so a single attacker cannot pivot around either:
 *  - hammering one account from many IPs still trips the EMAIL bucket;
 *  - spraying many accounts from one IP still trips the IP bucket.
 *
 * Design decisions (documented for the audit):
 *  - Only FAILED logins are counted. A successful login proves the credentials are
 *    legitimate — charging quota for it would lock out busy shared-NAT offices, and
 *    every existing workflow test logs in repeatedly. A successful login additionally
 *    RESETS the email bucket (a real user who mistyped their password a few times
 *    recovers immediately). The IP bucket is never reset by a success: otherwise an
 *    attacker holding one valid password could alternate "1 success / 9 guesses" on
 *    other accounts and never hit the limit.
 *  - Zod-level rejections (malformed email/missing password → 400) never reach the
 *    password check and are not counted — they also never reach bcrypt, so they are
 *    cheap and not a brute-force vector.
 *  - Blocked attempts are not counted (they are rejected before any password work),
 *    but they ARE logged as suspicious activity (S8) together with the
 *    threshold-crossing event. No secrets are ever logged — only email, IP and counts.
 *
 * Scope limitation (documented): the store is a plain Map inside this process. It
 * covers the single-instance deployment this project runs; a multi-instance cluster
 * would need a shared store (Redis) — out of scope for V1.
 */

import { env } from '../env';

export interface RateLimitConfig {
  max: number;
  windowMs: number;
}

export interface RateLimitDecision {
  allowed: boolean;
  /** Seconds until the blocking window resets (0 when allowed). */
  retryAfterSeconds: number;
}

interface Bucket {
  count: number;
  resetAt: number;
}

/** Sweep the whole store occasionally to bound memory under key flooding. */
const SWEEP_EVERY = 128;

export class LoginRateLimiter {
  private readonly buckets = new Map<string, Bucket>();
  private opsSinceSweep = 0;

  constructor(readonly config: RateLimitConfig) {}

  private key(kind: 'ip' | 'email', value: string): string {
    return `${kind}:${value.toLowerCase()}`;
  }

  private bucketFor(key: string, now: number): Bucket {
    const existing = this.buckets.get(key);
    if (!existing) return { count: 0, resetAt: now + this.config.windowMs };
    if (existing.resetAt <= now) {
      // Fixed window: an expired bucket starts a fresh window on next touch.
      existing.count = 0;
      existing.resetAt = now + this.config.windowMs;
    }
    return existing;
  }

  private sweepIfDue(now: number): void {
    this.opsSinceSweep += 1;
    if (this.opsSinceSweep < SWEEP_EVERY) return;
    this.opsSinceSweep = 0;
    for (const [key, bucket] of this.buckets) {
      if (bucket.resetAt <= now) this.buckets.delete(key);
    }
  }

  /**
   * Decide whether a login attempt may proceed. Does not consume quota; expired
   * windows are lazily reset here, so a call may advance internal bucket state.
   * Blocked when EITHER bucket has already reached `max` failures in the window.
   */
  check(ip: string, email: string, now: number = Date.now()): RateLimitDecision {
    this.sweepIfDue(now);
    const ipBucket = this.bucketFor(this.key('ip', ip), now);
    const emailBucket = this.bucketFor(this.key('email', email), now);
    if (ipBucket.count >= this.config.max || emailBucket.count >= this.config.max) {
      const blockedBy = ipBucket.count >= this.config.max ? ipBucket : emailBucket;
      const retryAfterSeconds = Math.max(1, Math.ceil((blockedBy.resetAt - now) / 1000));
      console.warn(
        `[security] login rate limit: blocked attempt ip=${ip} email=${email} ` +
          `ipCount=${ipBucket.count} emailCount=${emailBucket.count} max=${this.config.max} ` +
          `retryAfter=${retryAfterSeconds}s`
      );
      return { allowed: false, retryAfterSeconds };
    }
    return { allowed: true, retryAfterSeconds: 0 };
  }

  /** Count one failed login against BOTH buckets; logs the threshold-crossing (S8). */
  recordFailure(ip: string, email: string, now: number = Date.now()): void {
    this.sweepIfDue(now);
    let crossed = false;
    for (const key of [this.key('ip', ip), this.key('email', email)]) {
      const bucket = this.bucketFor(key, now);
      bucket.count += 1;
      this.buckets.set(key, bucket);
      if (bucket.count === this.config.max) crossed = true;
    }
    if (crossed) {
      console.warn(
        `[security] login brute-force threshold reached ip=${ip} email=${email} ` +
          `max=${this.config.max} windowMs=${this.config.windowMs} — further attempts in this window get HTTP 429`
      );
    }
  }

  /** Successful login: reset the EMAIL bucket (legit user recovers); IP bucket untouched. */
  recordSuccess(email: string, now: number = Date.now()): void {
    this.buckets.delete(this.key('email', email));
    this.sweepIfDue(now);
  }

  /** Test/admin hook: forget everything (per-process store). */
  clear(): void {
    this.buckets.clear();
    this.opsSinceSweep = 0;
  }
}

export function createLoginRateLimiter(config: RateLimitConfig): LoginRateLimiter {
  if (!Number.isFinite(config.max) || config.max < 1) throw new Error('rate limit max must be >= 1');
  if (!Number.isFinite(config.windowMs) || config.windowMs < 1) throw new Error('rate limit windowMs must be >= 1');
  return new LoginRateLimiter({ max: Math.floor(config.max), windowMs: Math.floor(config.windowMs) });
}

// Route-mounted instance (POST /api/auth/login only). Defaults from env:
// LOGIN_RATE_LIMIT_MAX (10) failures / LOGIN_RATE_LIMIT_WINDOW_MS (900000 = 15 min).
export const loginLimiter = createLoginRateLimiter(env.loginRateLimit);
