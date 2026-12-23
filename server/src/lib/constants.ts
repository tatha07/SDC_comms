// Domain constants shared across services and routes. String values are persisted
// in the database (see docs/CONTRACT.md) and validated with zod at the edges.

export const ROLES = {
  LEAD: 'LEAD',
  CO_LEAD: 'CO_LEAD',
  CORE_MEMBER: 'CORE_MEMBER',
} as const;
export type Role = (typeof ROLES)[keyof typeof ROLES];

export const LEADERSHIP_ROLES: string[] = [ROLES.LEAD, ROLES.CO_LEAD];

// Role values as they may appear in the DATABASE. Sessions (app.ts) normalize legacy
// aliases via normalizeRole() before any in-memory check, but raw Prisma queries must
// include the legacy values themselves — filtering on [LEAD, CO_LEAD] alone silently
// excludes DEPT_LEAD/DEPT_CO_LEAD rows (e.g. task participants, socket room auth).
export const LEAD_TEAM_ROLE_VALUES: string[] = [ROLES.LEAD, ROLES.CO_LEAD, 'DEPT_LEAD', 'DEPT_CO_LEAD'];
export const CORE_MEMBER_ROLE_VALUES: string[] = [ROLES.CORE_MEMBER, 'MEMBER'];

export function normalizeRole(role: string): string {
  switch (role) {
    case 'DEPT_LEAD':
      return ROLES.LEAD;
    case 'DEPT_CO_LEAD':
      return ROLES.CO_LEAD;
    case 'MEMBER':
      return ROLES.CORE_MEMBER;
    default:
      return role;
  }
}

export const TASK_STATUSES = ['ASSIGNED', 'IN_PROGRESS', 'UNDER_REVIEW', 'CHANGES_REQUESTED', 'COMPLETED'] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

export const ASSIGNMENT_STATUSES = ['ACTIVE', 'SUBMITTED', 'REJECTED'] as const;
export type AssignmentStatus = (typeof ASSIGNMENT_STATUSES)[number];

export const SUBTASK_STATUSES = ['ASSIGNED', 'IN_PROGRESS', 'SUBMITTED', 'ACCEPTED', 'CHANGES_REQUESTED'] as const;
export type SubtaskStatus = (typeof SUBTASK_STATUSES)[number];

export const NOTIFICATION_TYPES = {
  TASK_ASSIGNED: 'TASK_ASSIGNED',
  ASSIGNMENT_REJECTED: 'ASSIGNMENT_REJECTED',
  SUBTASK_SUBMITTED: 'SUBTASK_SUBMITTED',
  SUBTASK_CHANGES_REQUESTED: 'SUBTASK_CHANGES_REQUESTED',
  TASK_SUBMITTED_FOR_REVIEW: 'TASK_SUBMITTED_FOR_REVIEW',
  TASK_APPROVED: 'TASK_APPROVED',
  TASK_CHANGES_REQUESTED: 'TASK_CHANGES_REQUESTED',
  DISCUSSION_MESSAGE: 'DISCUSSION_MESSAGE',
  MENTION: 'MENTION',
  DEADLINE_APPROACHING: 'DEADLINE_APPROACHING',
  ANNOUNCEMENT_PUBLISHED: 'ANNOUNCEMENT_PUBLISHED',
} as const;
export type NotificationType = (typeof NOTIFICATION_TYPES)[keyof typeof NOTIFICATION_TYPES];

// Socket event names (client + server)
export const SOCKET_EVENTS = {
  NOTIFICATION_NEW: 'notification:new',
  TASK_MESSAGE_NEW: 'task:message:new',
  TASK_UPDATE: 'task:update',
  TASK_DELETED: 'task:deleted',
  TASK_JOIN: 'task:join',
  TASK_LEAVE: 'task:leave',
} as const;
