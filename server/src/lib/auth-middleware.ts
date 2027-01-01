import { Request } from 'express';
import { LEADERSHIP_ROLES, normalizeRole, ROLES } from './constants';
import { isDevAccount } from './dev-account';

// Express augmentation for the session user.
declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

export interface AuthUser {
  id: string;
  name: string;
  email: string;
  role: string;
  departmentId: string;
  department: { id: string; name: string; slug: string };
}

/** LEAD or CO_LEAD — the leadership profiles that run a department. */
export function isLeadership(user: AuthUser | undefined | null): boolean {
  return !!user && LEADERSHIP_ROLES.includes(normalizeRole(user.role));
}

/** LEAD or CO_LEAD — identical powers, so they are checked together. */
export function isLeadTeam(user: AuthUser | undefined | null): boolean {
  if (!user) return false;
  const role = normalizeRole(user.role);
  return role === ROLES.LEAD || role === ROLES.CO_LEAD;
}

export function requireAuth(req: Request): AuthUser {
  if (!req.user) {
    const err = new Error('Authentication required') as Error & { status?: number };
    err.status = 401;
    throw err;
  }
  return req.user;
}

// There is no club-wide role anymore: leads/co-leads operate ONLY in their own department.
// The ONE exception is the seeded dev account (see lib/dev-account.ts): its email marker
// grants lead-team powers across EVERY department so a single login covers every domain
// on dev/demo databases — task/project creation, milestones, everything this gate guards.
// Regular roles stay department-scoped.
export function canOperateInDepartment(user: AuthUser, departmentId: string): boolean {
  if (isDevAccount(user)) return true;
  return isLeadTeam(user) && user.departmentId === departmentId;
}
