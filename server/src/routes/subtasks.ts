import { Router } from 'express';
import { z } from 'zod';
import { aw, httpError } from '../lib/errors';
import { prisma } from '../db';
import { NOTIFICATION_TYPES } from '../lib/constants';
import { notifyMany } from '../services/notifications.service';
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

const patchSubtaskSchema = z.object({
  title: z.string().min(1, 'Subtask title is required').optional(),
  description: z.string().optional(),
  deadline: z.union([isoDateSchema, z.null()]).optional(),
  assigneeId: z.string().nullish(),
});

// PATCH /:id — coordinator or task creator. Reassignment must stay within the
// parent task's ACTIVE assignees.
router.patch('/:id', aw(async (req, res) => {
  const user = requireUser(req);
  const sub = await getSubtaskOr404(req.params.id);
  requireSubtaskManager(sub.task, user.id);
  const input = patchSubtaskSchema.parse(req.body);

  const data: Record<string, unknown> = {};
  if (input.title !== undefined) data.title = input.title;
  if (input.description !== undefined) data.description = input.description;
  if (input.deadline !== undefined) data.deadline = input.deadline; // null clears
  if (input.assigneeId !== undefined) {
    if (input.assigneeId === null) {
      data.assigneeId = null;
    } else {
      const assignment = await prisma.taskAssignment.findUnique({
        where: { taskId_userId: { taskId: sub.taskId, userId: input.assigneeId } },
      });
      if (!assignment || assignment.status !== 'ACTIVE') {
        throw httpError(403, 'Subtask assignee must be an active assignee of the parent task');
      }
      data.assigneeId = input.assigneeId;
    }
  }
  if (Object.keys(data).length === 0) throw httpError(400, 'No subtask changes provided');
  await prisma.subtask.update({ where: { id: sub.id }, data });
  await logActivity(sub.taskId, user.id, 'SUBTASK_UPDATED', `Subtask updated: ${input.title ?? sub.title}`);
  await emitTaskUpdateById(sub.taskId);
  res.json({ subtask: serializeSubtask(await getSubtaskOr404(sub.id)) });
}));

// DELETE /:id — coordinator or task creator.
router.delete('/:id', aw(async (req, res) => {
  const user = requireUser(req);
  const sub = await getSubtaskOr404(req.params.id);
  requireSubtaskManager(sub.task, user.id);
  await logActivity(sub.taskId, user.id, 'SUBTASK_DELETED', `Subtask deleted: ${sub.title}`);
  await prisma.subtask.delete({ where: { id: sub.id } });
  await emitTaskUpdateById(sub.taskId);
  res.status(204).end();
}));

// POST /:id/submit — the subtask assignee only (ASSIGNED | IN_PROGRESS |
// CHANGES_REQUESTED → SUBMITTED). Notifies coordinator + creator, then runs the
// parent auto-in-progress rule.
router.post('/:id/submit', aw(async (req, res) => {
  const user = requireUser(req);
  const sub = await getSubtaskOr404(req.params.id);
  if (sub.assigneeId !== user.id) throw httpError(403, 'Only the subtask assignee can submit it');
  if (!['ASSIGNED', 'IN_PROGRESS', 'CHANGES_REQUESTED'].includes(sub.status)) {
    throw httpError(409, `Subtask cannot be submitted from status ${sub.status}`);
  }
  await prisma.subtask.update({ where: { id: sub.id }, data: { status: 'SUBMITTED' } });
  await logActivity(sub.taskId, user.id, 'SUBTASK_SUBMITTED', `Subtask submitted: ${sub.title}`);
  const recipients = [sub.task.createdById];
  if (sub.task.coordinatorId) recipients.push(sub.task.coordinatorId);
  await notifyMany({
    userIds: recipients,
    type: NOTIFICATION_TYPES.SUBTASK_SUBMITTED,
    title: `Subtask completed: ${sub.title}`,
    body: `${user.name} submitted subtask "${sub.title}" in task "${sub.task.title}".`,
    taskId: sub.taskId,
    excludeUserId: user.id,
  });
  await maybeMarkInProgress(sub.taskId, user.id);
  await emitTaskUpdateById(sub.taskId);
  res.json({ subtask: serializeSubtask(await getSubtaskOr404(sub.id)) });
}));

// POST /:id/accept — coordinator or creator; SUBMITTED → ACCEPTED.
router.post('/:id/accept', aw(async (req, res) => {
  const user = requireUser(req);
  const sub = await getSubtaskOr404(req.params.id);
  requireSubtaskManager(sub.task, user.id);
  if (sub.status !== 'SUBMITTED') throw httpError(409, 'Only submitted subtasks can be accepted');
  await prisma.subtask.update({ where: { id: sub.id }, data: { status: 'ACCEPTED' } });
  await logActivity(sub.taskId, user.id, 'SUBTASK_ACCEPTED', `Subtask accepted: ${sub.title}`);
  await emitTaskUpdateById(sub.taskId);
  res.json({ subtask: serializeSubtask(await getSubtaskOr404(sub.id)) });
}));

const subtaskChangesSchema = z.object({ note: z.string().min(1, 'A note is required') });

// POST /:id/request-changes — coordinator or creator; SUBMITTED → CHANGES_REQUESTED
// with a note that is logged and sent to the subtask assignee.
router.post('/:id/request-changes', aw(async (req, res) => {
  const user = requireUser(req);
  const sub = await getSubtaskOr404(req.params.id);
  requireSubtaskManager(sub.task, user.id);
  if (sub.status !== 'SUBMITTED') {
    throw httpError(409, 'Changes can only be requested on submitted subtasks');
  }
  const input = subtaskChangesSchema.parse(req.body);
  await prisma.subtask.update({ where: { id: sub.id }, data: { status: 'CHANGES_REQUESTED' } });
  await logActivity(
    sub.taskId,
    user.id,
    'SUBTASK_CHANGES_REQUESTED',
    `Changes requested on subtask "${sub.title}": ${input.note}`,
  );
  if (sub.assigneeId) {
    await notifyMany({
      userIds: [sub.assigneeId],
      type: NOTIFICATION_TYPES.SUBTASK_CHANGES_REQUESTED,
      title: `Changes requested: ${sub.title}`,
      body: input.note,
      taskId: sub.taskId,
      excludeUserId: user.id,
    });
  }
  await emitTaskUpdateById(sub.taskId);
  res.json({ subtask: serializeSubtask(await getSubtaskOr404(sub.id)) });
}));

export default router;
