// Task-workflow core shared by every task/subtask route: the canonical task fetch
// (with includes), DTO serialization, the activity log, realtime emits, and the two
// automatic state-machine rules from docs/CONTRACT.md:
//   • maybeMarkInProgress      — first member action (subtask submit / assignment
//                                submit / rejection) moves ASSIGNED → IN_PROGRESS
//   • autoReviewIfAllSubmitted — subtask-less tasks go UNDER_REVIEW once every
//                                non-rejected assignment is SUBMITTED
import { Request } from 'express';
import { z } from 'zod';
import { prisma } from '../db';
import { httpError } from '../lib/errors';
import { NOTIFICATION_TYPES, SOCKET_EVENTS } from '../lib/constants';
import { pushToTask } from './realtime.service';
import { notifyMany } from './notifications.service';
import { taskCardDTO, assignmentDTO, userDTO, tagRef } from '../lib/serialize';
import { isLeadTeam } from '../lib/auth-middleware';
import type { AuthUser } from '../lib/auth-middleware';
import type { Task, User, TaskAssignment, Subtask, Tag } from '../generated/client';

const DEPT_SELECT = { id: true, name: true, slug: true } as const;

/** Department reference as selected by DEPT_SELECT (id/name/slug only). */
export type DeptRef = { id: string; name: string; slug: string };
/** User with the department reference our `include`/`select` queries produce. */
export type UserRef = User & { department: DeptRef };

/** The task include used by every read/serialization site (list, detail, dashboard). */
export const TASK_INCLUDE = {
  department: { select: DEPT_SELECT },
  creator: true,
  coordinator: true,
  tags: { include: { tag: true } },
  assignments: { include: { user: { include: { department: { select: DEPT_SELECT } } } } },
  subtasks: {
    include: {
      assignee: { include: { department: { select: DEPT_SELECT } } },
      tags: { include: { tag: true } },
    },
  },
  project: { select: { id: true, name: true } },
} as const;

/** Shape produced by `include: TASK_INCLUDE` — mirrors the query exactly (no casts
 *  needed: the types below match what Prisma returns for that include). */
export type TaskDetail = Task & {
  department: DeptRef;
  creator: User;
  coordinator: User | null;
  tags: Array<{ tag: Tag }>;
  assignments: Array<TaskAssignment & { user: UserRef }>;
  subtasks: Array<Subtask & { assignee: UserRef | null; tags: Array<{ tag: Tag }> }>;
  project: { id: string; name: string } | null;
};

export type AssignmentRow = TaskDetail['assignments'][number];

/** 401 that the JSON error middleware renders correctly (requireAuth throws a bare Error). */
export function requireUser(req: Request): AuthUser {
  if (!req.user) throw httpError(401, 'Authentication required');
  return req.user;
}

/** zod helper: any parseable date-time string → Date, otherwise a validation issue. */
export const isoDateSchema = z
  .string()
  .min(1, 'A date is required')
  .transform((value, ctx) => {
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Invalid date value' });
      return z.NEVER;
    }
    return parsed;
  });

export async function getTaskOr404(id: string): Promise<TaskDetail> {
  const task = await prisma.task.findUnique({ where: { id }, include: TASK_INCLUDE });
  if (!task) throw httpError(404, 'Task not found');
  return task;
}

/** SubtaskDTO (docs/CONTRACT.md) — mirrors lib/serialize.subtaskDTO but accepts the
 *  join-row tag include our queries produce ({ tag: Tag }[] instead of Tag[]). */
export function serializeSubtask(
  s: Subtask & { assignee?: UserRef | null; tags?: Array<{ tag: Tag }> },
) {
  return {
    id: s.id,
    title: s.title,
    description: s.description ?? '',
    assignee: s.assignee ? userDTO(s.assignee) : null,
    status: s.status,
    deadline: s.deadline ? s.deadline.toISOString() : null,
    tags: (s.tags ?? []).map((tt) => tagRef(tt.tag)),
    createdById: s.createdById,
    createdAt: s.createdAt.toISOString(),
    updatedAt: s.updatedAt.toISOString(),
  };
}
export type SubtaskDTO = ReturnType<typeof serializeSubtask>;

/** TaskDetailDTO = TaskCardDTO + detail-only fields (myAssignment is viewer-relative). */
export function serializeDetail(task: TaskDetail, viewerId?: string | null) {
  const mine = viewerId ? task.assignments.find((a) => a.userId === viewerId) ?? null : null;
  return {
    ...taskCardDTO(task),
    description: task.description ?? '',
    assignments: task.assignments.map(assignmentDTO),
    subtasks: task.subtasks.map(serializeSubtask),
    project: task.project ?? null,
    myAssignment: mine ? assignmentDTO(mine) : null,
    coordinatorId: task.coordinatorId ?? null,
    isCoordinator: viewerId != null && task.coordinatorId === viewerId,
    isCreator: viewerId != null && task.createdById === viewerId,
  };
}
export type TaskDetailDTO = ReturnType<typeof serializeDetail>;

export function emitTaskUpdate(task: { id: string; status: string; updatedAt: Date }): void {
  pushToTask(task.id, SOCKET_EVENTS.TASK_UPDATE, {
    taskId: task.id,
    status: task.status,
    updatedAt: task.updatedAt.toISOString(),
  });
}

export async function emitTaskUpdateById(taskId: string): Promise<void> {
  const task = await prisma.task.findUnique({
    where: { id: taskId },
    select: { id: true, status: true, updatedAt: true },
  });
  if (task) emitTaskUpdate(task);
}

export async function logActivity(
  taskId: string,
  actorId: string | null,
  type: string,
  detail: string | null = null,
): Promise<void> {
  await prisma.taskActivity.create({ data: { taskId, actorId, type, detail } });
}

/** First member action moves ASSIGNED (or CHANGES_REQUESTED) → IN_PROGRESS. */
export async function maybeMarkInProgress(taskId: string, actorId: string | null): Promise<void> {
  const task = await prisma.task.findUnique({ where: { id: taskId }, select: { status: true } });
  if (!task || (task.status !== 'ASSIGNED' && task.status !== 'CHANGES_REQUESTED')) return;
  const updated = await prisma.task.update({ where: { id: taskId }, data: { status: 'IN_PROGRESS' } });
  await logActivity(taskId, actorId, 'STARTED', 'Task moved to IN_PROGRESS');
  emitTaskUpdate(updated);
}

/** Subtask-less tasks: when every non-rejected assignment is SUBMITTED (and at least
 *  one exists) the task auto-enters UNDER_REVIEW and the creator is notified. */
export async function autoReviewIfAllSubmitted(taskId: string, actorId: string | null = null): Promise<void> {
  const task = await prisma.task.findUnique({
    where: { id: taskId },
    select: {
      title: true,
      status: true,
      createdById: true,
      subtasks: { select: { id: true } },
      assignments: { select: { status: true } },
    },
  });
  if (!task || task.status === 'UNDER_REVIEW' || task.status === 'COMPLETED') return;
  if (task.subtasks.length > 0) return;
  const nonRejected: Array<{ status: string }> = task.assignments.filter(
    (a: { status: string }) => a.status !== 'REJECTED',
  );
  if (nonRejected.length === 0) return;
  if (!nonRejected.every((a) => a.status === 'SUBMITTED')) return;

  const updated = await prisma.task.update({ where: { id: taskId }, data: { status: 'UNDER_REVIEW' } });
  await logActivity(taskId, actorId, 'SUBMITTED_FOR_REVIEW', 'All assignments submitted — task moved to review');
  await notifyMany({
    userIds: [task.createdById],
    type: NOTIFICATION_TYPES.TASK_SUBMITTED_FOR_REVIEW,
    title: `Work submitted: ${task.title}`,
    body: 'Every active assignment has been submitted.',
    taskId,
    excludeUserId: actorId ?? undefined,
  });
  emitTaskUpdate(updated);
}

/** Ids of every non-rejected assignee (notification fan-out audience). */
export function activeAssigneeIds(task: TaskDetail): string[] {
  return task.assignments.filter((a) => a.status !== 'REJECTED').map((a) => a.userId);
}

export function requireTaskCreator(task: Pick<TaskDetail, 'createdById'>, userId: string): void {
  if (task.createdById !== userId) {
    throw httpError(403, 'Only the original task creator can perform this action');
  }
}

/** Gate for DELETE /tasks/:id and PUT /tasks/:id/coordinator: the original assigner,
 *  OR a LEAD/CO_LEAD of the task's department (they may delete tasks in their
 *  department and appoint or abolish the coordinator they designated). */
export function requireTaskCreatorOrDeptLead(
  task: Pick<TaskDetail, 'createdById' | 'departmentId'>,
  user: AuthUser,
): void {
  if (task.createdById === user.id) return;
  if (isLeadTeam(user) && user.departmentId === task.departmentId) return;
  throw httpError(403, 'Only the original assigner or a lead of that department can do this');
}

export function requireSubtaskManager(
  task: Pick<TaskDetail, 'createdById' | 'coordinatorId'>,
  userId: string,
): void {
  if (task.createdById !== userId && task.coordinatorId !== userId) {
    throw httpError(403, 'Only the task creator or coordinator can manage subtasks');
  }
}

export function findAssignment(task: TaskDetail, userId: string): AssignmentRow | null {
  return task.assignments.find((a) => a.userId === userId) ?? null;
}

// ---- subtask fetch (routes/subtasks.ts) ----

export const SUBTASK_INCLUDE = {
  assignee: { include: { department: { select: DEPT_SELECT } } },
  tags: { include: { tag: true } },
  task: { select: { id: true, title: true, createdById: true, coordinatorId: true } },
} as const;

export type SubtaskDetail = Subtask & {
  assignee: UserRef | null;
  tags: Array<{ tag: Tag }>;
  task: { id: string; title: string; createdById: string; coordinatorId: string | null };
};

export async function getSubtaskOr404(id: string): Promise<SubtaskDetail> {
  const subtask = await prisma.subtask.findUnique({ where: { id }, include: SUBTASK_INCLUDE });
  if (!subtask) throw httpError(404, 'Subtask not found');
  return subtask;
}
