import { Request } from 'express';
import { LEADERSHIP_ROLES, ROLES } from './constants';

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

export function isLeadership(user: AuthUser | undefined | null): boolean {
  return !!user && LEADERSHIP_ROLES.includes(user.role);
}

export function isManagement(user: AuthUser | undefined | null): boolean {
  return user?.role === ROLES.MANAGEMENT;
}

export function isDeptLead(user: AuthUser | undefined | null): boolean {
  return !!user && (user.role === ROLES.DEPT_LEAD || user.role === ROLES.DEPT_CO_LEAD);
}

export function requireAuth(req: Request): AuthUser {
  if (!req.user) {
    const err = new Error('Authentication required') as Error & { status?: number };
    err.status = 401;
    throw err;
  }
  return req.user;
}

// Leadership may operate in any department; dept leads/co-leads only in their own.
export function canOperateInDepartment(user: AuthUser, departmentId: string): boolean {
  if (user.role === ROLES.MANAGEMENT) return true;
  if (user.role === ROLES.DEPT_LEAD || user.role === ROLES.DEPT_CO_LEAD) return user.departmentId === departmentId;
  return false;
}
