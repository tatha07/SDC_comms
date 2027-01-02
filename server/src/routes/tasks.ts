import { Router } from 'express';
import { z } from 'zod';
import { aw, httpError } from '../lib/errors';
import { prisma } from '../db';
import { env } from '../env';
import { isLeadership, canOperateInDepartment } from '../lib/auth-middleware';
import { NOTIFICATION_TYPES, SOCKET_EVENTS, TASK_STATUSES } from '../lib/constants';
import { taskCardDTO } from '../lib/serialize';
import { createNotifications, emitNotificationRows } from '../services/notifications.service';
import { sendTaskAssignmentEmails } from '../services/email.service';
import { pushToTask, pushToAll, evictUserFromTaskRoom } from '../services/realtime.service';
import {
  requireUser,
  isoDateSchema,
  getTaskOr404,
  serializeDetail,
  serializeSubtask,
  logActivity,
  emitTaskUpdate,
  emitTaskUpdateById,
  maybeMarkInProgress,
  autoReviewIfAllSubmitted,
  requireTaskCreator,
  requireTaskCreatorOrDeptLead,
  requireSubtaskManager,
  activeAssigneeIds,
  findAssignment,
  TASK_INCLUDE,
  isUniqueConstraintError,
  parsePagination,
  paginationClauses,
} from '../services/tasks.service';
import type { Notification as NotificationRow } from '../generated/client';

const router = Router();

// Id-typed request-body fields reject the EMPTY STRING at the validation boundary
// (min(1)): JS treats '' as falsy, so without the guard it slips past every truthiness
// check downstream — e.g. `if (input.coordinatorId)` would treat '' as "no coordinator"
// and SILENTLY ABOLISH one, and an '' aimed at a foreign key reaches the DB as a
// constraint violation surfacing as a 500. null/undefined keep their meanings (clear
// the value / field not sent); '' is never a valid id. Query-string filters are
// intentionally exempt — there an empty value legitimately means "no filter".
const createTaskSchema = z.object({
  title: z.string().min(1, 'Title is required').max(200, 'Title is too long (200 characters max)'),
  description: z
    .string()
    .max(10_000, 'Description is too long (10000 characters max)')
    .optional()
    .transform((v) => v ?? ''),
  departmentId: z.string().min(1, 'Department is required').max(200, 'Invalid department id'),
  deadline: isoDateSchema.optional(),
  tagIds: z.array(z.string().min(1, 'Invalid tag id').max(200, 'Invalid tag id')).max(100, 'Too many tags (100 max)').optional(),
  assigneeIds: z
    .array(z.string().min(1, 'Invalid user id').max(200, 'Invalid user id'))
    .min(1, 'At least one assignee is required')
    .max(100, 'Too many assignees (100 max)'),
  coordinatorId: z.string().min(1, 'Invalid user id').max(200, 'Invalid user id').nullish(),
  projectId: z.string().min(1, 'Invalid project id').max(200, 'Invalid project id').nullish(),
  subtasks: z
    .array(
      z.object({
        title: z.string().min(1, 'Subtask title is required').max(200, 'Subtask title is too long (200 characters max)'),
        description: z.string().max(10_000, 'Subtask description is too long (10000 characters max)').optional(),
        assigneeId: z.string().min(1, 'Invalid user id').max(200, 'Invalid user id').nullish(),
        deadline: isoDateSchema.optional(),
      }),
    )
    .max(100, 'Too many subtasks (100 max)')
    .optional(),
});

// Optional Idempotency-Key for POST /api/tasks: any non-empty string up to 200 chars
// (clients typically send a uuid/v4). Absent → behavior identical to before.
const idempotencyKeySchema = z
  .string()
  .min(1, 'Idempotency-Key must be a non-empty string')
  .max(200, 'Idempotency-Key is too long (200 characters max)');
const IDEMPOTENCY_KEY_TTL_MS = 24 * 60 * 60 * 1000;

// GET / — club-wide list with filters (departmentId, status, tagId, q, assigneeId,
// mine=1, projectId), newest-updated first. Any authenticated user may read.
// Optional limit (1..200) / offset (>=0); absent → the full list (frontend unchanged).
router.get('/', aw(async (req, res) => {
  const user = requireUser(req);
  const { departmentId, status, tagId, q, assigneeId, mine, projectId } = req.query as Record<
    string,
    string | undefined
  >;
  const { limit, offset } = parsePagination(req.query);
  const where: Record<string, unknown> = {};
  if (departmentId) where.departmentId = departmentId;
  if (status) {
    if (!(TASK_STATUSES as readonly string[]).includes(status)) throw httpError(400, 'Invalid status filter');
    where.status = status;
  }
  if (tagId) where.tags = { some: { tagId } };
  if (q) {
    // Title search must behave IDENTICALLY on both providers. SQLite LIKE is already
    // ASCII-case-insensitive, but PostgreSQL LIKE (what Prisma generates for a plain
    // `contains`) is case-SENSITIVE — the same query would hit locally and silently
    // find nothing in production. PostgreSQL therefore needs Prisma's
    // `mode: 'insensitive'` (ILIKE); SQLite must NOT send it (its client rejects the
    // argument). The mixed-case regression test for this runs on SQLite locally and
    // PostgreSQL in CI.
    where.title = env.useSqlite
      ? { contains: q }
      : { contains: q, mode: 'insensitive' }; // PostgreSQL ILIKE
  }
  if (mine === '1') where.assignments = { some: { userId: user.id, status: { not: 'REJECTED' } } };
  else if (assigneeId) where.assignments = { some: { userId: assigneeId } };
  if (projectId) where.projectId = projectId;
  const tasks = await prisma.task.findMany({
    where,
    include: TASK_INCLUDE,
    orderBy: { updatedAt: 'desc' },
    ...paginationClauses(limit, offset),
  });
  res.json({ tasks: tasks.map((t) => taskCardDTO(t)) });
}));

// POST / — create + assign (leadership, dept-scoped). Task + assignments + tags +
// subtasks + CREATED activity + TASK_ASSIGNED notifications are written in ONE
// transaction; socket emits and emails run strictly AFTER commit and can never fail
// the request. Optional Idempotency-Key header replays the original task on retry.
router.post('/', aw(async (req, res) => {
  const user = requireUser(req);
  if (!isLeadership(user)) throw httpError(403, 'Only leadership can create and assign tasks');
  const input = createTaskSchema.parse(req.body);
  if (!canOperateInDepartment(user, input.departmentId)) {
    throw httpError(403, 'You can only create tasks in your own department');
  }
  const department = await prisma.department.findUnique({ where: { id: input.departmentId } });
  if (!department) throw httpError(404, 'Department not found');

  const rawKey = req.get('Idempotency-Key');
  let idempotencyKey: string | undefined;
  if (rawKey !== undefined) {
    idempotencyKey = idempotencyKeySchema.parse(rawKey);
    // Replay: this exact key already created a task for this user — return the original.
    const existing = await prisma.taskCreationKey.findUnique({
      where: { key_userId: { key: idempotencyKey, userId: user.id } },
      include: { task: { include: TASK_INCLUDE } },
    });
    if (existing) {
      res.json({ task: serializeDetail(existing.task, user.id) });
      return;
    }
    // Lazy cleanup of stale receipts (older than 24h) — opportunistic, not on the tx path.
    await prisma.taskCreationKey.deleteMany({
      where: { createdAt: { lt: new Date(Date.now() - IDEMPOTENCY_KEY_TTL_MS) } },
    });
  }

  const assigneeIds = [...new Set(input.assigneeIds)];
  const assignees = await prisma.user.findMany({ where: { id: { in: assigneeIds } } });
  if (assignees.length !== assigneeIds.length) throw httpError(400, 'One or more assignees do not exist');
  const outsider = assignees.find((a: { departmentId: string; name: string }) => a.departmentId !== input.departmentId);
  if (outsider) throw httpError(403, `Assignee ${outsider.name} does not belong to ${department.name}`);
  if (input.coordinatorId && !assigneeIds.includes(input.coordinatorId)) {
    throw httpError(400, 'Coordinator must be one of the assignees');
  }
  for (const st of input.subtasks ?? []) {
    if (st.assigneeId && !assigneeIds.includes(st.assigneeId)) {
      throw httpError(400, 'Subtask assignee must be one of the task assignees');
    }
  }
  const tagIds = input.tagIds ? [...new Set(input.tagIds)] : [];
  let projectId: string | null = null;
  if (input.projectId) {
    const project = await prisma.project.findUnique({ where: { id: input.projectId } });
    if (!project) throw httpError(404, 'Project not found');
    if (project.departmentId !== input.departmentId) {
      throw httpError(400, 'The project belongs to a different department');
    }
    projectId = project.id;
  }

  const nameById = new Map<string, string>(
    assignees.map((a: { id: string; name: string }) => [a.id, a.name] as [string, string]),
  );

  let taskId: string;
  let notificationRows: NotificationRow[];
  try {
    const created = await prisma.$transaction(async (tx) => {
      const task = await tx.task.create({
        data: {
          title: input.title,
          description: input.description,
          departmentId: input.departmentId,
          createdById: user.id,
          coordinatorId: input.coordinatorId ?? null,
          deadline: input.deadline ?? null,
          projectId,
          status: 'ASSIGNED',
          assignments: { create: assigneeIds.map((userId) => ({ userId, status: 'ACTIVE' })) },
          ...(input.subtasks && input.subtasks.length > 0
            ? {
                subtasks: {
                  create: input.subtasks.map((st) => ({
                    title: st.title,
                    description: st.description ?? '',
                    assigneeId: st.assigneeId ?? null,
                    createdById: user.id,
                    deadline: st.deadline ?? null,
                  })),
                },
              }
            : {}),
        },
      });

      // Tag existence is re-verified INSIDE the transaction (also closes the
      // tag-deleted-between-check-and-write race) — a failure here rolls back the
      // whole creation: no orphan task/assignment/activity/notification rows.
      if (tagIds.length > 0) {
        const tags = await tx.tag.findMany({ where: { id: { in: tagIds } }, select: { id: true } });
        if (tags.length !== tagIds.length) throw httpError(400, 'One or more tags do not exist');
        await tx.taskTag.createMany({ data: tagIds.map((tagId) => ({ taskId: task.id, tagId })) });
      }

      await logActivity(
        tx,
        task.id,
        user.id,
        'CREATED',
        `Task created and assigned to ${assigneeIds.map((id) => nameById.get(id)).join(', ')}`,
      );

      const rows = await createNotifications(tx, {
        userIds: assigneeIds,
        type: NOTIFICATION_TYPES.TASK_ASSIGNED,
        title: `New task assigned: ${task.title}`,
        body: input.description,
        taskId: task.id,
        excludeUserId: user.id,
      });

      // Idempotency receipt LAST: on a (key, userId) race the unique constraint aborts
      // the whole transaction, including the duplicate task.
      if (idempotencyKey) {
        await tx.taskCreationKey.create({ data: { key: idempotencyKey, userId: user.id, taskId: task.id } });
      }

      return { taskId: task.id, rows };
    });
    taskId = created.taskId;
    notificationRows = created.rows;
  } catch (err) {
    // Two concurrent creates with the same key: the loser hits P2002 on the receipt,
    // rolls back, and replays the winner's original task.
    if (idempotencyKey && isUniqueConstraintError(err)) {
      const existing = await prisma.taskCreationKey.findUnique({
        where: { key_userId: { key: idempotencyKey, userId: user.id } },
        include: { task: { include: TASK_INCLUDE } },
      });
      if (existing) {
        res.json({ task: serializeDetail(existing.task, user.id) });
        return;
      }
    }
    throw err;
  }

  // ---- post-commit side effects: never fail the committed request ----
  emitNotificationRows(notificationRows);
  try {
    await sendTaskAssignmentEmails(assigneeIds, {
      taskTitle: input.title,
      taskDescription: input.description,
      departmentName: department.name,
      deadline: input.deadline ?? null,
      taskId,
      creatorName: user.name,
    });
  } catch (err) {
    console.error('[email] task assignment email dispatch failed', err);
  }

  const full = await getTaskOr404(taskId);
  res.json({ task: serializeDetail(full, user.id) });
}));

// GET /:id — club-wide read; detail is viewer-relative (myAssignment, roles).
router.get('/:id', aw(async (req, res) => {
  const user = requireUser(req);
  const task = await getTaskOr404(req.params.id);
  res.json({ task: serializeDetail(task, user.id) });
}));

const patchTaskSchema = z.object({
  title: z.string().min(1, 'Title is required').max(200, 'Title is too long (200 characters max)').optional(),
  description: z.string().max(10_000, 'Description is too long (10000 characters max)').optional(),
  deadline: z.union([isoDateSchema, z.null()]).optional(),
  tagIds: z.array(z.string().min(1, 'Invalid tag id').max(200, 'Invalid tag id')).max(100, 'Too many tags (100 max)').optional(),
  // Id fields: '' is not a valid id (see the createTaskSchema comment) — without min(1)
  // a '' departmentId would fall into the immutability guard below with a MISLEADING
  // "cannot be changed" 400, and a '' projectId would 404 on a lookup of a nonexistent id.
  departmentId: z.string().min(1, 'Invalid department id').max(200, 'Invalid department id').optional(),
  projectId: z.union([z.string().min(1, 'Invalid project id').max(200, 'Invalid project id'), z.null()]).optional(),
});

// PATCH /:id — creator only. tagIds replaces the whole set; deadline may be null.
// The department is IMMUTABLE after creation: moving a task would strand its
// assignees/coordinator/subtasks/project in the old department (cross-department data
// corruption). Sending the SAME departmentId is a tolerated no-op.
router.patch('/:id', aw(async (req, res) => {
  const user = requireUser(req);
  const task = await getTaskOr404(req.params.id);
  requireTaskCreator(task, user.id);
  const input = patchTaskSchema.parse(req.body);

  if (input.departmentId !== undefined && input.departmentId !== task.departmentId) {
    throw httpError(400, 'Task department cannot be changed after creation');
  }

  const data: Record<string, unknown> = {};
  if (input.title !== undefined) data.title = input.title;
  if (input.description !== undefined) data.description = input.description;
  if (input.deadline !== undefined) data.deadline = input.deadline; // null clears the deadline
  if (input.projectId !== undefined && input.projectId !== task.projectId) {
    if (input.projectId !== null) {
      const project = await prisma.project.findUnique({ where: { id: input.projectId } });
      if (!project) throw httpError(404, 'Project not found');
      if (project.departmentId !== task.departmentId) {
        throw httpError(400, 'The project belongs to a different department');
      }
    }
    data.projectId = input.projectId;
  }

  let tagIds: string[] | null = null;
  if (input.tagIds !== undefined) {
    tagIds = [...new Set(input.tagIds)];
  }

  const changed = Object.keys(data).length > 0 || tagIds !== null;
  if (changed) {
    await prisma.$transaction(async (tx) => {
      if (Object.keys(data).length === 0) data.updatedAt = new Date(); // tag-only edit still refreshes ordering
      await tx.task.update({ where: { id: task.id }, data });
      if (tagIds !== null) {
        await tx.taskTag.deleteMany({ where: { taskId: task.id } });
        if (tagIds.length > 0) {
          // existence re-checked inside the tx (tag-deletion race)
          const tags = await tx.tag.findMany({ where: { id: { in: tagIds } }, select: { id: true } });
          if (tags.length !== tagIds.length) throw httpError(400, 'One or more tags do not exist');
          await tx.taskTag.createMany({ data: tagIds.map((tagId) => ({ taskId: task.id, tagId })) });
        }
      }
      await logActivity(tx, task.id, user.id, 'UPDATED', 'Task details updated');
    });
  }

  const fresh = await getTaskOr404(task.id);
  emitTaskUpdate(fresh);
  res.json({ task: serializeDetail(fresh, user.id) });
}));

// DELETE /:id — the original assigner OR a LEAD/CO_LEAD of the task's department.
// Notification purge + task delete happen in ONE transaction; AFTER commit the
// `task:deleted` event tells every open detail view the task is gone (no stale UI).
// Decision: no new notification is sent on delete.
router.delete('/:id', aw(async (req, res) => {
  const user = requireUser(req);
  const task = await getTaskOr404(req.params.id);
  requireTaskCreatorOrDeptLead(task, user);
  await prisma.$transaction([
    prisma.notification.deleteMany({ where: { taskId: task.id } }),
    prisma.task.delete({ where: { id: task.id } }),
  ]);
  pushToTask(task.id, SOCKET_EVENTS.TASK_DELETED, { taskId: task.id });
  // ALSO broadcast club-wide: the task LIST is readable by every authenticated user,
  // so {taskId} leaks nothing private and open list views remove the row instantly
  // (the room emit above only reaches the already-open detail page).
  pushToAll(SOCKET_EVENTS.TASK_DELETED, { taskId: task.id });
  res.status(204).end();
}));

const addAssigneesSchema = z.object({
  userIds: z
    .array(z.string().min(1, 'Invalid user id').max(200, 'Invalid user id'))
    .min(1, 'At least one user id is required')
    .max(100, 'Too many users (100 max)'),
});

// POST /:id/assignees — creator only. New assignees get in-app notification + email.
// The duplicate pre-check is advisory; the DB unique constraint is the real guard —
// a concurrent duplicate surfaces as P2002 → 409, never a 500.
router.post('/:id/assignees', aw(async (req, res) => {
  const user = requireUser(req);
  const task = await getTaskOr404(req.params.id);
  requireTaskCreator(task, user.id);
  const input = addAssigneesSchema.parse(req.body);
  const userIds = [...new Set(input.userIds)];
  const users = await prisma.user.findMany({ where: { id: { in: userIds } } });
  if (users.length !== userIds.length) throw httpError(400, 'One or more users do not exist');
  const outsider = users.find((u: { departmentId: string; name: string }) => u.departmentId !== task.departmentId);
  if (outsider) throw httpError(403, `User ${outsider.name} does not belong to the task's department`);
  const existing = new Set(task.assignments.map((a) => a.userId));
  if (userIds.some((id) => existing.has(id))) {
    throw httpError(409, 'One or more users are already assigned to this task');
  }

  let notificationRows: NotificationRow[];
  try {
    notificationRows = await prisma.$transaction(async (tx) => {
      await tx.taskAssignment.createMany({
        data: userIds.map((userId) => ({ taskId: task.id, userId, status: 'ACTIVE' })),
      });
      await logActivity(
        tx,
        task.id,
        user.id,
        'ASSIGNED',
        `Assignees added: ${users.map((u: { name: string }) => u.name).join(', ')}`,
      );
      return createNotifications(tx, {
        userIds,
        type: NOTIFICATION_TYPES.TASK_ASSIGNED,
        title: `New task assigned: ${task.title}`,
        body: task.description ?? '',
        taskId: task.id,
        excludeUserId: user.id,
      });
    });
  } catch (err) {
    if (isUniqueConstraintError(err)) {
      throw httpError(409, 'One or more users are already assigned to this task');
    }
    throw err;
  }

  // post-commit side effects — never fail the committed request
  emitNotificationRows(notificationRows);
  try {
    await sendTaskAssignmentEmails(userIds, {
      taskTitle: task.title,
      taskDescription: task.description ?? '',
      departmentName: task.department.name,
      deadline: task.deadline,
      taskId: task.id,
      creatorName: user.name,
    });
  } catch (err) {
    console.error('[email] task assignment email dispatch failed', err);
  }
  const fresh = await getTaskOr404(task.id);
  res.json({ task: serializeDetail(fresh, user.id) });
}));

// DELETE /:id/assignees/:userId — creator only; the removed user's subtasks become
// unassigned (atomically, same tx). The coordinator must be cleared first (409 otherwise).
// Post-commit, the removed user's LIVE task-room sockets are revoked (re-checked —
// they stay if they are still a participant as creator/department lead).
router.delete('/:id/assignees/:userId', aw(async (req, res) => {
  const user = requireUser(req);
  const task = await getTaskOr404(req.params.id);
  requireTaskCreator(task, user.id);
  const { userId } = req.params;
  if (task.coordinatorId === userId) {
    throw httpError(409, 'Cannot remove the coordinator — clear the coordinator first');
  }
  const assignment = task.assignments.find((a) => a.userId === userId);
  if (!assignment) throw httpError(404, 'That user is not assigned to this task');
  const removed = await prisma.user.findUnique({ where: { id: userId } });
  await prisma.$transaction(async (tx) => {
    await tx.taskAssignment.delete({ where: { id: assignment.id } });
    await tx.subtask.updateMany({ where: { taskId: task.id, assigneeId: userId }, data: { assigneeId: null } });
    await logActivity(tx, task.id, user.id, 'ASSIGNMENT_REMOVED', `Assignee removed: ${removed?.name ?? userId}`);
  });
  // Best-effort room revocation — never fails the committed removal.
  evictUserFromTaskRoom(task.id, userId).catch((err) => console.error('[realtime] task room eviction failed', err));
  const fresh = await getTaskOr404(task.id);
  res.json({ task: serializeDetail(fresh, user.id) });
}));

// coordinatorId: null ABOLISHES the coordinator — an empty string must not. Without
// min(1) a '' would sail through the schema and then hit the falsy `if (input.coordinatorId)`
// branch below, which clears the coordinator while the caller asked for an (invalid) id:
// a silent state change on malformed input instead of a 400.
const coordinatorSchema = z.object({
  coordinatorId: z.string().min(1, 'Invalid user id').max(200, 'Invalid user id').nullable(),
});

// PUT /:id/coordinator — the original assigner OR a LEAD/CO_LEAD of the task's
// department (they may change OR abolish — coordinatorId null — the assigner they
// designated); non-null must be an ACTIVE assignment. The ACTIVE check is a CONDITIONAL
// UPDATE inside the transaction: a concurrent rejection/removal of that assignment
// cannot install a REJECTED coordinator (the pre-read snapshot alone never authorizes
// the write — same pattern as the other state-machine transitions).
router.put('/:id/coordinator', aw(async (req, res) => {
  const user = requireUser(req);
  const task = await getTaskOr404(req.params.id);
  requireTaskCreatorOrDeptLead(task, user);
  const input = coordinatorSchema.parse(req.body);
  let coordinatorName: string | null = null;
  if (input.coordinatorId) {
    const assignment = task.assignments.find((a) => a.userId === input.coordinatorId);
    if (!assignment || assignment.status !== 'ACTIVE') {
      throw httpError(400, 'Coordinator must be an active assignee of the task');
    }
    coordinatorName = assignment.user.name;
  }
  const notificationRows = await prisma.$transaction(async (tx) => {
    if (input.coordinatorId) {
      // Real guard: the write only lands while the assignment is STILL ACTIVE.
      const moved = await tx.task.updateMany({
        where: { id: task.id, assignments: { some: { userId: input.coordinatorId, status: 'ACTIVE' } } },
        data: { coordinatorId: input.coordinatorId },
      });
      if (moved.count === 0) {
        throw httpError(400, 'Coordinator must be an active assignee of the task');
      }
    } else {
      await tx.task.update({ where: { id: task.id }, data: { coordinatorId: null } });
    }
    await logActivity(
      tx,
      task.id,
      user.id,
      input.coordinatorId ? 'COORDINATOR_SET' : 'COORDINATOR_REVOKED',
      input.coordinatorId ? `Coordinator set to ${coordinatorName}` : 'Coordinator revoked',
    );
    if (!input.coordinatorId) return [];
    return createNotifications(tx, {
      userIds: [input.coordinatorId],
      type: NOTIFICATION_TYPES.TASK_ASSIGNED,
      title: `You are now coordinator of: ${task.title}`,
      body: 'You now manage subtasks and review for this task.',
      taskId: task.id,
      excludeUserId: user.id,
    });
  });
  emitNotificationRows(notificationRows);
  // The PREVIOUS coordinator may have just lost their last participation capacity
  // (coordinator alone) — revoke their live room membership (re-checked; kept if
  // they remain a participant some other way). Best-effort, post-commit.
  if (task.coordinatorId && task.coordinatorId !== input.coordinatorId) {
    evictUserFromTaskRoom(task.id, task.coordinatorId).catch((err) =>
      console.error('[realtime] task room eviction failed', err)
    );
  }
  const fresh = await getTaskOr404(task.id);
  res.json({ task: serializeDetail(fresh, user.id) });
}));

// POST /:id/submit-assignment — member marks their OWN assignment complete. Only for
// subtask-less tasks; triggers maybeMarkInProgress + autoReviewIfAllSubmitted.
// The status transition is a conditional UPDATE: a duplicate/concurrent submit wins
// exactly once — the loser gets 409, never a second activity/notification set.
router.post('/:id/submit-assignment', aw(async (req, res) => {
  const user = requireUser(req);
  const task = await getTaskOr404(req.params.id);
  const mine = findAssignment(task, user.id);
  if (!mine) throw httpError(403, 'You are not assigned to this task');
  if (task.subtasks.length > 0) {
    throw httpError(409, 'This task has subtasks — submit your subtask instead');
  }
  if (mine.status !== 'ACTIVE') throw httpError(409, `Your assignment is already ${mine.status.toLowerCase()}`);

  const notificationRows = await prisma.$transaction(async (tx) => {
    const moved = await tx.taskAssignment.updateMany({
      where: { id: mine.id, status: 'ACTIVE' },
      data: { status: 'SUBMITTED' },
    });
    if (moved.count === 0) {
      const fresh = await tx.taskAssignment.findUnique({ where: { id: mine.id }, select: { status: true } });
      throw httpError(409, `Your assignment is already ${(fresh?.status ?? 'submitted').toLowerCase()}`);
    }
    await logActivity(tx, task.id, user.id, 'SUBMITTED', `${user.name} submitted their assignment`);
    await maybeMarkInProgress(tx, task.id, user.id);
    // Notification for the creator happens only when the task is actually submitted
    // for review (autoReviewIfAllSubmitted) — per the notification matrix.
    return autoReviewIfAllSubmitted(tx, task.id, user.id);
  });

  emitNotificationRows(notificationRows);
  const fresh = await getTaskOr404(task.id);
  emitTaskUpdate(fresh);
  res.json({ task: serializeDetail(fresh, user.id) });
}));

// POST /:id/submit — coordinator submits the task for final review; every subtask
// must be ACCEPTED (an unassigned subtask is not, and must be reassigned first).
router.post('/:id/submit', aw(async (req, res) => {
  const user = requireUser(req);
  const task = await getTaskOr404(req.params.id);
  if (task.coordinatorId !== user.id) {
    throw httpError(403, 'Only the task coordinator can submit this task for review');
  }
  if (task.status !== 'IN_PROGRESS' && task.status !== 'CHANGES_REQUESTED') {
    throw httpError(409, `Task cannot be submitted for review from status ${task.status}`);
  }
  const notAccepted = task.subtasks.filter((s) => s.status !== 'ACCEPTED');
  if (notAccepted.length > 0) {
    const unassigned = notAccepted.find((s) => !s.assigneeId);
    if (unassigned) {
      throw httpError(409, `Subtask "${unassigned.title}" has no assignee — reassign it before submitting for review`);
    }
    throw httpError(409, `Subtask "${notAccepted[0].title}" is not accepted yet`);
  }

  const notificationRows = await prisma.$transaction(async (tx) => {
    const moved = await tx.task.updateMany({
      where: { id: task.id, status: { in: ['IN_PROGRESS', 'CHANGES_REQUESTED'] } },
      data: { status: 'UNDER_REVIEW' },
    });
    if (moved.count === 0) {
      const fresh = await tx.task.findUnique({ where: { id: task.id }, select: { status: true } });
      throw httpError(409, `Task cannot be submitted for review from status ${fresh?.status ?? task.status}`);
    }
    await logActivity(tx, task.id, user.id, 'SUBMITTED_FOR_REVIEW', 'Task submitted for final review');
    return createNotifications(tx, {
      userIds: [task.createdById],
      type: NOTIFICATION_TYPES.TASK_SUBMITTED_FOR_REVIEW,
      title: `Work submitted: ${task.title}`,
      body: 'The coordinator submitted the task for final review.',
      taskId: task.id,
      excludeUserId: user.id,
    });
  });

  emitNotificationRows(notificationRows);
  const fresh = await getTaskOr404(task.id);
  emitTaskUpdate(fresh);
  res.json({ task: serializeDetail(fresh, user.id) });
}));

// POST /:id/approve — creator only, from UNDER_REVIEW. Notifies active assignees +
// coordinator. The parent never auto-completes.
router.post('/:id/approve', aw(async (req, res) => {
  const user = requireUser(req);
  const task = await getTaskOr404(req.params.id);
  requireTaskCreator(task, user.id);
  if (task.status !== 'UNDER_REVIEW') throw httpError(409, 'Only tasks under review can be approved');

  const notificationRows = await prisma.$transaction(async (tx) => {
    const moved = await tx.task.updateMany({
      where: { id: task.id, status: 'UNDER_REVIEW' },
      data: { status: 'COMPLETED' },
    });
    if (moved.count === 0) {
      // someone else already approved (or moved the task) between our read and write
      throw httpError(409, 'Only tasks under review can be approved');
    }
    await logActivity(tx, task.id, user.id, 'APPROVED', 'Task approved and completed');
    const recipients = activeAssigneeIds(task);
    if (task.coordinatorId) recipients.push(task.coordinatorId);
    return createNotifications(tx, {
      userIds: recipients,
      type: NOTIFICATION_TYPES.TASK_APPROVED,
      title: `Task approved: ${task.title}`,
      body: 'The task has been approved and marked complete.',
      taskId: task.id,
      excludeUserId: user.id,
    });
  });

  emitNotificationRows(notificationRows);
  const fresh = await getTaskOr404(task.id);
  emitTaskUpdate(fresh);
  res.json({ task: serializeDetail(fresh, user.id) });
}));

const requestChangesSchema = z.object({
  note: z.string().min(1, 'A note is required').max(2000, 'Note is too long (2000 characters max)'),
});

// POST /:id/request-changes — creator only, from UNDER_REVIEW. Subtask-less tasks get
// their SUBMITTED assignments reset to ACTIVE so members can rework and resubmit.
router.post('/:id/request-changes', aw(async (req, res) => {
  const user = requireUser(req);
  const task = await getTaskOr404(req.params.id);
  requireTaskCreator(task, user.id);
  if (task.status !== 'UNDER_REVIEW') {
    throw httpError(409, 'Changes can only be requested while the task is under review');
  }
  const input = requestChangesSchema.parse(req.body);

  const notificationRows = await prisma.$transaction(async (tx) => {
    const moved = await tx.task.updateMany({
      where: { id: task.id, status: 'UNDER_REVIEW' },
      data: { status: 'CHANGES_REQUESTED' },
    });
    if (moved.count === 0) {
      throw httpError(409, 'Changes can only be requested while the task is under review');
    }
    if (task.subtasks.length === 0) {
      await tx.taskAssignment.updateMany({
        where: { taskId: task.id, status: 'SUBMITTED' },
        data: { status: 'ACTIVE' },
      });
    }
    await logActivity(tx, task.id, user.id, 'CHANGES_REQUESTED', `Changes requested: ${input.note}`);
    const recipients = activeAssigneeIds(task);
    if (task.coordinatorId) recipients.push(task.coordinatorId);
    return createNotifications(tx, {
      userIds: recipients,
      type: NOTIFICATION_TYPES.TASK_CHANGES_REQUESTED,
      title: `Changes requested: ${task.title}`,
      body: input.note,
      taskId: task.id,
      excludeUserId: user.id,
    });
  });

  emitNotificationRows(notificationRows);
  const fresh = await getTaskOr404(task.id);
  emitTaskUpdate(fresh);
  res.json({ task: serializeDetail(fresh, user.id) });
}));

const rejectSchema = z.object({
  reason: z
    .string()
    .min(3, 'Rejection reason must be at least 3 characters')
    .max(2000, 'Rejection reason is too long (2000 characters max)'),
});

// POST /:id/reject — a member rejects their own assignment (coordinator cannot).
// The rejecter's subtasks become unassigned; the task itself continues for others.
// Conditional UPDATE on the assignment guarantees exactly-one rejection. Post-commit
// the rejecter's LIVE task-room sockets are revoked — DECISIONS.md #8: rejected
// assignees lose discussion access, and that must hold for the socket channel too.
router.post('/:id/reject', aw(async (req, res) => {
  const user = requireUser(req);
  const task = await getTaskOr404(req.params.id);
  const input = rejectSchema.parse(req.body);
  const mine = findAssignment(task, user.id);
  if (!mine) throw httpError(403, 'You are not assigned to this task');
  if (task.coordinatorId === user.id) {
    throw httpError(409, 'The coordinator cannot reject — ask the original assigner to re-designate');
  }
  if (mine.status !== 'ACTIVE') throw httpError(409, `Your assignment is already ${mine.status.toLowerCase()}`);

  const notificationRows = await prisma.$transaction(async (tx) => {
    const moved = await tx.taskAssignment.updateMany({
      where: { id: mine.id, status: 'ACTIVE' },
      data: { status: 'REJECTED', rejectionReason: input.reason, rejectedAt: new Date() },
    });
    if (moved.count === 0) {
      const fresh = await tx.taskAssignment.findUnique({ where: { id: mine.id }, select: { status: true } });
      throw httpError(409, `Your assignment is already ${(fresh?.status ?? 'rejected').toLowerCase()}`);
    }
    await tx.subtask.updateMany({ where: { taskId: task.id, assigneeId: user.id }, data: { assigneeId: null } });
    await logActivity(tx, task.id, user.id, 'REJECTED', `${user.name} rejected their assignment: ${input.reason}`);
    const recipients = [task.createdById];
    if (task.coordinatorId) recipients.push(task.coordinatorId);
    const rows = await createNotifications(tx, {
      userIds: recipients,
      type: NOTIFICATION_TYPES.ASSIGNMENT_REJECTED,
      title: `Assignment rejected: ${task.title}`,
      body: `${user.name} rejected their assignment: ${input.reason}`,
      taskId: task.id,
      excludeUserId: user.id,
    });
    await maybeMarkInProgress(tx, task.id, user.id);
    return rows.concat(await autoReviewIfAllSubmitted(tx, task.id, user.id));
  });

  emitNotificationRows(notificationRows);
  // Best-effort room revocation — the evictor re-checks, so a rejecter who remains a
  // participant (creator / department lead) keeps their live membership.
  evictUserFromTaskRoom(task.id, user.id).catch((err) => console.error('[realtime] task room eviction failed', err));
  const fresh = await getTaskOr404(task.id);
  emitTaskUpdate(fresh);
  res.json({ task: serializeDetail(fresh, user.id) });
}));

// GET /:id/activity — any authenticated user; newest first. Optional limit/offset
// (absent → the full feed, existing frontend untouched).
router.get('/:id/activity', aw(async (req, res) => {
  requireUser(req);
  const { limit, offset } = parsePagination(req.query);
  const exists = await prisma.task.findUnique({ where: { id: req.params.id }, select: { id: true } });
  if (!exists) throw httpError(404, 'Task not found');
  const activity = await prisma.taskActivity.findMany({
    where: { taskId: req.params.id },
    include: { actor: true },
    orderBy: { createdAt: 'desc' },
    ...paginationClauses(limit, offset),
  });
  res.json({
    activity: activity.map(
      (a: { id: string; type: string; detail: string | null; actor?: { name: string } | null; createdAt: Date }) => ({
        id: a.id,
        type: a.type,
        detail: a.detail ?? null,
        actorName: a.actor?.name ?? null,
        createdAt: a.createdAt.toISOString(),
      }),
    ),
  });
}));

// POST /:id/read — upsert the caller's TaskReadState to now (marks discussion read).
// Already atomic (single upsert) — untouched.
router.post('/:id/read', aw(async (req, res) => {
  const user = requireUser(req);
  const exists = await prisma.task.findUnique({ where: { id: req.params.id }, select: { id: true } });
  if (!exists) throw httpError(404, 'Task not found');
  await prisma.taskReadState.upsert({
    where: { taskId_userId: { taskId: req.params.id, userId: user.id } },
    create: { taskId: req.params.id, userId: user.id, lastReadAt: new Date() },
    update: { lastReadAt: new Date() },
  });
  res.status(204).end();
}));

const createSubtaskSchema = z.object({
  title: z.string().min(1, 'Subtask title is required').max(200, 'Subtask title is too long (200 characters max)'),
  description: z.string().max(10_000, 'Subtask description is too long (10000 characters max)').optional(),
  // '' would skip the ACTIVE-assignee gate's truthiness check and reach the DB as an
  // FK violation (500) — rejected at the validation boundary instead (null = unassigned).
  assigneeId: z.string().min(1, 'Invalid user id').max(200, 'Invalid user id').nullish(),
  deadline: isoDateSchema.optional(),
  tagIds: z.array(z.string().min(1, 'Invalid tag id').max(200, 'Invalid tag id')).max(100, 'Too many tags (100 max)').optional(),
});

// POST /:id/subtasks — coordinator or task creator. The assignee must be an ACTIVE
// parent assignee. In-app notification only — subtask assignment never sends email.
router.post('/:id/subtasks', aw(async (req, res) => {
  const user = requireUser(req);
  const task = await getTaskOr404(req.params.id);
  requireSubtaskManager(task, user.id);
  const input = createSubtaskSchema.parse(req.body);
  let assigneeName: string | null = null;
  if (input.assigneeId) {
    const assignment = task.assignments.find((a) => a.userId === input.assigneeId);
    if (!assignment || assignment.status !== 'ACTIVE') {
      throw httpError(403, 'Subtask assignee must be an active assignee of the task');
    }
    assigneeName = assignment.user.name;
  }
  const tagIds = input.tagIds ? [...new Set(input.tagIds)] : [];

  const { subtask, notificationRows } = await prisma.$transaction(async (tx) => {
    // Tags are re-verified INSIDE the tx: a nonexistent tag must fail as a clean 400
    // (not a P2003 FK violation surfacing as 500) and roll the whole creation back.
    if (tagIds.length > 0) {
      const tags = await tx.tag.findMany({ where: { id: { in: tagIds } }, select: { id: true } });
      if (tags.length !== tagIds.length) throw httpError(400, 'One or more tags do not exist');
    }
    if (input.assigneeId) {
      // ACTIVE-assignee gate enforced as a CONDITIONAL UPDATE (the repo's exactly-once
      // pattern), not a re-read: under READ COMMITTED a plain findUnique is still
      // check-then-act — a concurrent rejection could commit between the read and this
      // create, stranding a subtask on a just-REJECTED member. The same-value UPDATE
      // takes the row lock, serializing against the in-flight reject/remove: count===0
      // means the assignment is no longer ACTIVE → 403 and the whole create rolls back.
      // (A rejection that waits for our lock commits AFTER us — and its null-out of the
      // member's subtasks then covers this subtask too, keeping the state consistent.)
      const still = await tx.taskAssignment.updateMany({
        where: { taskId: task.id, userId: input.assigneeId, status: 'ACTIVE' },
        data: { status: 'ACTIVE' },
      });
      if (still.count === 0) {
        throw httpError(403, 'Subtask assignee must be an active assignee of the task');
      }
    }
    const created = await tx.subtask.create({
      data: {
        taskId: task.id,
        title: input.title,
        description: input.description ?? '',
        assigneeId: input.assigneeId ?? null,
        createdById: user.id,
        status: 'ASSIGNED',
        deadline: input.deadline ?? null,
        ...(tagIds.length > 0 ? { tags: { create: tagIds.map((tagId) => ({ tagId })) } } : {}),
      },
      include: {
        assignee: { include: { department: { select: { id: true, name: true, slug: true } } } },
        tags: { include: { tag: true } },
      },
    });
    await logActivity(
      tx,
      task.id,
      user.id,
      'SUBTASK_CREATED',
      `Subtask created: ${input.title}${assigneeName ? ` (assigned to ${assigneeName})` : ''}`,
    );
    const rows = input.assigneeId
      ? await createNotifications(tx, {
          userIds: [input.assigneeId],
          type: NOTIFICATION_TYPES.TASK_ASSIGNED,
          title: `New subtask: ${created.title}`,
          body: `In task: ${task.title}`,
          taskId: task.id,
        })
      : [];
    return { subtask: created, notificationRows: rows };
  });

  emitNotificationRows(notificationRows);
  // realtime refresh for other viewers — best-effort, never fails the committed create
  emitTaskUpdateById(task.id).catch((err) => console.error('[realtime] task:update emit failed', err));
  res.json({ subtask: serializeSubtask(subtask) });
}));

export default router;
