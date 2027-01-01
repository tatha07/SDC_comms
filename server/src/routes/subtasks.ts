import { Router } from 'express';
import { z } from 'zod';
import { aw, httpError } from '../lib/errors';
import { prisma } from '../db';
import { NOTIFICATION_TYPES } from '../lib/constants';
import { createNotifications, emitNotificationRows } from '../services/notifications.service';
import {
  requireUser,
  isoDateSchema,
  getSubtaskOr404,
  serializeSubtask,
  logActivity,
  emitTaskUpdateById,
  maybeMarkInProgress,
  requireSubtaskManager,
} from '../services/tasks.service';

const router = Router();

/** Post-commit realtime refresh — best-effort, never fails a committed mutation. */
function emitTaskRefresh(taskId: string): void {
  emitTaskUpdateById(taskId).catch((err) => console.error('[realtime] task:update emit failed', err));
}

const patchSubtaskSchema = z.object({
  title: z.string().min(1, 'Subtask title is required').max(200, 'Subtask title is too long (200 characters max)').optional(),
  description: z.string().max(10_000, 'Subtask description is too long (10000 characters max)').optional(),
  deadline: z.union([isoDateSchema, z.null()]).optional(),
  assigneeId: z.string().max(200, 'Invalid user id').nullish(),
});

// PATCH /:id — coordinator or task creator. Reassignment must stay within the
// parent task's ACTIVE assignees (re-checked inside the tx).
router.patch('/:id', aw(async (req, res) => {
  const user = requireUser(req);
  const sub = await getSubtaskOr404(req.params.id);
  requireSubtaskManager(sub.task, user.id);
  const input = patchSubtaskSchema.parse(req.body);

  const data: Record<string, unknown> = {};
  if (input.title !== undefined) data.title = input.title;
  if (input.description !== undefined) data.description = input.description;
  if (input.deadline !== undefined) data.deadline = input.deadline; // null clears
  if (input.assigneeId !== undefined) data.assigneeId = input.assigneeId ?? null;
  if (Object.keys(data).length === 0) throw httpError(400, 'No subtask changes provided');

  await prisma.$transaction(async (tx) => {
    if (input.assigneeId) {
      // active-assignee gate re-read inside the tx (assignment may have changed since)
      const assignment = await tx.taskAssignment.findUnique({
        where: { taskId_userId: { taskId: sub.taskId, userId: input.assigneeId } },
      });
      if (!assignment || assignment.status !== 'ACTIVE') {
        throw httpError(403, 'Subtask assignee must be an active assignee of the parent task');
      }
    }
    await tx.subtask.update({ where: { id: sub.id }, data });
    await logActivity(tx, sub.taskId, user.id, 'SUBTASK_UPDATED', `Subtask updated: ${input.title ?? sub.title}`);
  });
  emitTaskRefresh(sub.taskId);
  res.json({ subtask: serializeSubtask(await getSubtaskOr404(sub.id)) });
}));

// DELETE /:id — coordinator or task creator.
router.delete('/:id', aw(async (req, res) => {
  const user = requireUser(req);
  const sub = await getSubtaskOr404(req.params.id);
  requireSubtaskManager(sub.task, user.id);
  await prisma.$transaction(async (tx) => {
    await logActivity(tx, sub.taskId, user.id, 'SUBTASK_DELETED', `Subtask deleted: ${sub.title}`);
    await tx.subtask.delete({ where: { id: sub.id } });
  });
  emitTaskRefresh(sub.taskId);
  res.status(204).end();
}));

// POST /:id/submit — the subtask assignee only (ASSIGNED | IN_PROGRESS |
// CHANGES_REQUESTED → SUBMITTED). Notifies coordinator + creator, then runs the
// parent auto-in-progress rule. Conditional UPDATE: a duplicate/concurrent submit
// succeeds exactly once — the loser gets 409, never a second notification set.
// The assigneeId is PINNED in the conditional UPDATE: a submit racing a concurrent
// reassignment only lands while the caller is STILL the assignee — a stale caller
// gets 403, never submits someone else's freshly reassigned subtask.
router.post('/:id/submit', aw(async (req, res) => {
  const user = requireUser(req);
  const sub = await getSubtaskOr404(req.params.id);
  if (sub.assigneeId !== user.id) throw httpError(403, 'Only the subtask assignee can submit it');
  if (!['ASSIGNED', 'IN_PROGRESS', 'CHANGES_REQUESTED'].includes(sub.status)) {
    throw httpError(409, `Subtask cannot be submitted from status ${sub.status}`);
  }

  const notificationRows = await prisma.$transaction(async (tx) => {
    const moved = await tx.subtask.updateMany({
      where: {
        id: sub.id,
        assigneeId: user.id,
        status: { in: ['ASSIGNED', 'IN_PROGRESS', 'CHANGES_REQUESTED'] },
      },
      data: { status: 'SUBMITTED' },
    });
    if (moved.count === 0) {
      const fresh = await tx.subtask.findUnique({
        where: { id: sub.id },
        select: { status: true, assigneeId: true },
      });
      if (fresh && fresh.assigneeId !== user.id) {
        throw httpError(403, 'You are no longer the assignee of this subtask');
      }
      throw httpError(409, `Subtask cannot be submitted from status ${fresh?.status ?? sub.status}`);
    }
    await logActivity(tx, sub.taskId, user.id, 'SUBTASK_SUBMITTED', `Subtask submitted: ${sub.title}`);
    const recipients = [sub.task.createdById];
    if (sub.task.coordinatorId) recipients.push(sub.task.coordinatorId);
    const rows = await createNotifications(tx, {
      userIds: recipients,
      type: NOTIFICATION_TYPES.SUBTASK_SUBMITTED,
      title: `Subtask completed: ${sub.title}`,
      body: `${user.name} submitted subtask "${sub.title}" in task "${sub.task.title}".`,
      taskId: sub.taskId,
      excludeUserId: user.id,
    });
    await maybeMarkInProgress(tx, sub.taskId, user.id);
    return rows;
  });

  emitNotificationRows(notificationRows);
  emitTaskRefresh(sub.taskId);
  res.json({ subtask: serializeSubtask(await getSubtaskOr404(sub.id)) });
}));

// POST /:id/accept — coordinator or creator; SUBMITTED → ACCEPTED (exactly once).
router.post('/:id/accept', aw(async (req, res) => {
  const user = requireUser(req);
  const sub = await getSubtaskOr404(req.params.id);
  requireSubtaskManager(sub.task, user.id);
  if (sub.status !== 'SUBMITTED') throw httpError(409, 'Only submitted subtasks can be accepted');

  await prisma.$transaction(async (tx) => {
    const moved = await tx.subtask.updateMany({
      where: { id: sub.id, status: 'SUBMITTED' },
      data: { status: 'ACCEPTED' },
    });
    if (moved.count === 0) {
      throw httpError(409, 'Only submitted subtasks can be accepted');
    }
    await logActivity(tx, sub.taskId, user.id, 'SUBTASK_ACCEPTED', `Subtask accepted: ${sub.title}`);
  });
  emitTaskRefresh(sub.taskId);
  res.json({ subtask: serializeSubtask(await getSubtaskOr404(sub.id)) });
}));

const subtaskChangesSchema = z.object({
  note: z.string().min(1, 'A note is required').max(2000, 'Note is too long (2000 characters max)'),
});

// POST /:id/request-changes — coordinator or creator; SUBMITTED → CHANGES_REQUESTED
// with a note that is logged and sent to the subtask assignee (exactly once).
router.post('/:id/request-changes', aw(async (req, res) => {
  const user = requireUser(req);
  const sub = await getSubtaskOr404(req.params.id);
  requireSubtaskManager(sub.task, user.id);
  if (sub.status !== 'SUBMITTED') {
    throw httpError(409, 'Changes can only be requested on submitted subtasks');
  }
  const input = subtaskChangesSchema.parse(req.body);

  const notificationRows = await prisma.$transaction(async (tx) => {
    const moved = await tx.subtask.updateMany({
      where: { id: sub.id, status: 'SUBMITTED' },
      data: { status: 'CHANGES_REQUESTED' },
    });
    if (moved.count === 0) {
      throw httpError(409, 'Changes can only be requested on submitted subtasks');
    }
    await logActivity(
      tx,
      sub.taskId,
      user.id,
      'SUBTASK_CHANGES_REQUESTED',
      `Changes requested on subtask "${sub.title}": ${input.note}`,
    );
    if (!sub.assigneeId) return [];
    return createNotifications(tx, {
      userIds: [sub.assigneeId],
      type: NOTIFICATION_TYPES.SUBTASK_CHANGES_REQUESTED,
      title: `Changes requested: ${sub.title}`,
      body: input.note,
      taskId: sub.taskId,
      excludeUserId: user.id,
    });
  });

  emitNotificationRows(notificationRows);
  emitTaskRefresh(sub.taskId);
  res.json({ subtask: serializeSubtask(await getSubtaskOr404(sub.id)) });
}));

export default router;
