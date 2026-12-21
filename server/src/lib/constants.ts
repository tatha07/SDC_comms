// Domain constants shared across services and routes. String values are persisted
// in the database (see docs/CONTRACT.md) and validated with zod at the edges.

export const ROLES = {
  MANAGEMENT: 'MANAGEMENT',
  DEPT_LEAD: 'DEPT_LEAD',
  DEPT_CO_LEAD: 'DEPT_CO_LEAD',
  MEMBER: 'MEMBER',
} as const;
export type Role = (typeof ROLES)[keyof typeof ROLES];

export const LEADERSHIP_ROLES: string[] = [ROLES.MANAGEMENT, ROLES.DEPT_LEAD, ROLES.DEPT_CO_LEAD];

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
  TASK_JOIN: 'task:join',
  TASK_LEAVE: 'task:leave',
} as const;
