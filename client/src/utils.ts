import type { UserDTO } from './types';

export function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]!.toUpperCase())
    .join('');
}

export function avatarColor(name: string): string {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) % 360;
  return `hsl(${h}, 62%, 45%)`;
}

export function fmtDate(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

export function fmtDateTime(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

export function relTime(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  return fmtDate(iso);
}

export interface DeadlineMeta { label: string; overdue: boolean; soon: boolean; days: number }

export function deadlineMeta(iso: string | null | undefined): DeadlineMeta | null {
  if (!iso) return null;
  const d = new Date(iso);
  const days = Math.ceil((d.getTime() - Date.now()) / 86400000);
  return {
    label: fmtDate(iso),
    overdue: d.getTime() < Date.now(),
    soon: days >= 0 && days <= 2,
    days,
  };
}

/** True when the user holds a lead-team role (LEAD or CO_LEAD). */
export function isLeadTeam(user: Pick<UserDTO, 'role'> | null | undefined): boolean {
  return !!user && (user.role === 'LEAD' || user.role === 'CO_LEAD');
}

/**
 * True when the user is the single seeded dev account (dev@sdc.dev — mirrors
 * server/src/lib/dev-account.ts). It carries lead-team powers across EVERY department
 * (dev/demo only), so the client must NOT lock its creation forms to its home
 * department the way regular leads are locked. Regular users never match. Inert in
 * production builds (import.meta.env.PROD) exactly like the server's NODE_ENV gate —
 * the UI stays department-scoped wherever the powers are off.
 */
export function isDevAccount(user: Pick<UserDTO, 'email'> | null | undefined): boolean {
  if (import.meta.env.PROD) return false;
  return !!user && user.email.toLowerCase() === 'dev@sdc.dev';
}

/** True when the user is the lead/co-lead OF the given department (the seeded dev
 *  account counts for every department — it can operate club-wide). */
export function isDeptLeadOf(user: UserDTO | null | undefined, departmentId: string | undefined | null): boolean {
  if (isDevAccount(user)) return true;
  return !!user && isLeadTeam(user) && !!user.department && user.department.id === departmentId;
}
