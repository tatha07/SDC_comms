import { Router } from 'express';
import { z } from 'zod';
import { aw, httpError } from '../lib/errors';
import { prisma } from '../db';
import { isLeadership, canOperateInDepartment } from '../lib/auth-middleware';
import { NOTIFICATION_TYPES, TASK_STATUSES } from '../lib/constants';
import { taskCardDTO } from '../lib/serialize';
import { notifyMany } from '../services/notifications.service';
import { sendTaskAssignmentEmails } from '../services/email.service';
import {
  requireUser,
  isoDateSchema,
  getTaskOr404,
  serializeDetail,
  serializeSubtask,
  logActivity,
  emitTaskUpdate,
  maybeMarkInProgress,
  autoReviewIfAllSubmitted,
  requireTaskCreator,
  requireTaskCreatorOrDeptLead,
  requireSubtaskManager,
  activeAssigneeIds,
  findAssignment,
  TASK_INCLUDE,
} from '../services/tasks.service';
import type { TaskDetail } from '../services/tasks.service';

const router = Router();

const createTaskSchema = z.object({
  title: z.string().min(1, 'Title is required'),
  description: z.string().optional().transform((v) => v ?? ''),
  departmentId: z.string().min(1, 'Department is required'),
  deadline: isoDateSchema.optional(),
  tagIds: z.array(z.string()).optional(),
  assigneeIds: z.array(z.string()).min(1, 'At least one assignee is required'),
  coordinatorId: z.string().nullish(),
  projectId: z.string().nullish(),
  subtasks: z
    .array(
      z.object({
        title: z.string().min(1, 'Subtask title is required'),
        description: z.string().optional(),
        assigneeId: z.string().nullish(),
        deadline: isoDateSchema.optional(),
      }),
    )
    .optional(),
});

// GET / — club-wide list with filters (departmentId, status, tagId, q, assigneeId,
// mine=1, projectId), newest-updated first. Any authenticated user may read.
router.get('/', aw(async (req, res) => {
  const user = requireUser(req);
  const { departmentId, status, tagId, q, assigneeId, mine, projectId } = req.query as Record<
    string,
    string | undefined
  >;
  const where: Record<string, unknown> = {};
  if (departmentId) where.departmentId = departmentId;
  if (status) {
    if (!(TASK_STATUSES as readonly string[]).includes(status)) throw httpError(400, 'Invalid status filter');
    where.status = status;
  }
  if (tagId) where.tags = { some: { tagId } };
  if (q) where.title = { contains: q };
  if (mine === '1') where.assignments = { some: { userId: user.id, status: { not: 'REJECTED' } } };
  else if (assigneeId) where.assignments = { some: { userId: assigneeId } };
  if (projectId) where.projectId = projectId;
  const tasks = await prisma.task.findMany({ where, include: TASK_INCLUDE, orderBy: { updatedAt: 'desc' } });
  res.json({ tasks: (tasks as TaskDetail[]).map((t) => taskCardDTO(t)) });
}));

// POST / — create + assign (leadership, dept-scoped). Notifies and EMAILS each
// assignee; email happens ONLY here and on POST /:id/assignees.
router.post('/', aw(async (req, res) => {
  const user = requireUser(req);
  if (!isLeadership(user)) throw httpError(403, 'Only leadership can create and assign tasks');
  const input = createTaskSchema.parse(req.body);
  if (!canOperateInDepartment(user, input.departmentId)) {
    throw httpError(403, 'You can only create tasks in your own department');
  }
  const department = await prisma.department.findUnique({ where: { id: input.departmentId } });
  if (!department) throw httpError(404, 'Department not found');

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
  if (tagIds.length > 0) {
    const tags = await prisma.tag.findMany({ where: { id: { in: tagIds } } });
    if (tags.length !== tagIds.length) throw httpError(400, 'One or more tags do not exist');
  }
  let projectId: string | null = null;
  if (input.projectId) {
    const project = await prisma.project.findUnique({ where: { id: input.projectId } });
    if (!project) throw httpError(404, 'Project not found');
    if (project.departmentId !== input.departmentId) {
      throw httpError(400, 'The project belongs to a different department');
    }
    projectId = project.id;
  }

  const task = await prisma.task.create({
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
      ...(tagIds.length > 0 ? { tags: { create: tagIds.map((tagId) => ({ tagId })) } } : {}),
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

  const nameById = new Map<string, string>(
    assignees.map((a: { id: string; name: string }) => [a.id, a.name] as [string, string]),
  );
  await logActivity(
    task.id,
    user.id,
    'CREATED',
    `Task created and assigned to ${assigneeIds.map((id) => nameById.get(id)).join(', ')}`,
  );

  await notifyMany({
    userIds: assigneeIds,
    type: NOTIFICATION_TYPES.TASK_ASSIGNED,
    title: `New task assigned: ${task.title}`,
    body: input.description,
    taskId: task.id,
    excludeUserId: user.id,
  });
  await sendTaskAssignmentEmails(assigneeIds, {
    taskTitle: task.title,
    taskDescription: input.description,
    departmentName: department.name,
    deadline: input.deadline ?? null,
    taskId: task.id,
    creatorName: user.name,
  });

  const full = await getTaskOr404(task.id);
  res.json({ task: serializeDetail(full, user.id) });
}));

// GET /:id — club-wide read; detail is viewer-relative (myAssignment, roles).
router.get('/:id', aw(async (req, res) => {
  const user = requireUser(req);
  const task = await getTaskOr404(req.params.id);
  res.json({ task: serializeDetail(task, user.id) });
}));

const patchTaskSchema = z.object({
  title: z.string().min(1, 'Title is required').optional(),
  description: z.string().optional(),
  deadline: z.union([isoDateSchema, z.null()]).optional(),
  tagIds: z.array(z.string()).optional(),
  departmentId: z.string().optional(),
  projectId: z.union([z.string(), z.null()]).optional(),
});

// PATCH /:id — creator only. tagIds replaces the whole set; deadline may be null.
router.patch('/:id', aw(async (req, res) => {
  const user = requireUser(req);
  const task = await getTaskOr404(req.params.id);
  requireTaskCreator(task, user.id);
  const input = patchTaskSchema.parse(req.body);

  const data: Record<string, unknown> = {};
  if (input.title !== undefined) data.title = input.title;
  if (input.description !== undefined) data.description = input.description;
  if (input.deadline !== undefined) data.deadline = input.deadline; // null clears the deadline
  if (input.departmentId !== undefined && input.departmentId !== task.departmentId) {
    if (!canOperateInDepartment(user, input.departmentId)) {
      throw httpError(403, 'You can only move tasks to a department you can operate in');
    }
    const department = await prisma.department.findUnique({ where: { id: input.departmentId } });
    if (!department) throw httpError(404, 'Department not found');
    data.departmentId = input.departmentId;
  }
  if (input.projectId !== undefined && input.projectId !== task.projectId) {
    const targetDept = (data.departmentId as string) ?? task.departmentId;
    if (input.projectId !== null) {
      const project = await prisma.project.findUnique({ where: { id: input.projectId } });
      if (!project) throw httpError(404, 'Project not found');
      if (project.departmentId !== targetDept) {
        throw httpError(400, 'The project belongs to a different department');
      }
    }
    data.projectId = input.projectId;
  }

  let tagIds: string[] | null = null;
  if (input.tagIds !== undefined) {
    tagIds = [...new Set(input.tagIds)];
    const tags = await prisma.tag.findMany({ where: { id: { in: tagIds } } });
    if (tags.length !== tagIds.length) throw httpError(400, 'One or more tags do not exist');
  }

  const changed = Object.keys(data).length > 0 || tagIds !== null;
  if (changed) {
    if (Object.keys(data).length === 0) data.updatedAt = new Date(); // tag-only edit still refreshes ordering
    await prisma.task.update({ where: { id: task.id }, data });
    if (tagIds !== null) {
      await prisma.taskTag.deleteMany({ where: { taskId: task.id } });
      if (tagIds.length > 0) {
        await prisma.taskTag.createMany({ data: tagIds.map((tagId) => ({ taskId: task.id, tagId })) });
      }
    }
    await logActivity(task.id, user.id, 'UPDATED', 'Task details updated');
  }

  const fresh = await getTaskOr404(task.id);
  emitTaskUpdate(fresh);
  res.json({ task: serializeDetail(fresh, user.id) });
}));

// DELETE /:id — the original assigner OR a LEAD/CO_LEAD of the task's department.
// Prisma cascades subtasks, assignments, tags, messages; linked notifications are
// purged first. Decision: no new notification is sent on delete.
router.delete('/:id', aw(async (req, res) => {
  const user = requireUser(req);
  const task = await getTaskOr404(req.params.id);
  requireTaskCreatorOrDeptLead(task, user);
  await prisma.notification.deleteMany({ where: { taskId: task.id } });
  await prisma.task.delete({ where: { id: task.id } });
  res.status(204).end();
}));

const addAssigneesSchema = z.object({
  userIds: z.array(z.string()).min(1, 'At least one user id is required'),
});

// POST /:id/assignees — creator only. New assignees get in-app notification + email.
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

  await prisma.taskAssignment.createMany({
    data: userIds.map((userId) => ({ taskId: task.id, userId, status: 'ACTIVE' })),
  });
  await logActivity(task.id, user.id, 'ASSIGNED', `Assignees added: ${users.map((u: { name: string }) => u.name).join(', ')}`);
  await notifyMany({
    userIds,
    type: NOTIFICATION_TYPES.TASK_ASSIGNED,
    title: `New task assigned: ${task.title}`,
    body: task.description ?? '',
    taskId: task.id,
    excludeUserId: user.id,
  });
  await sendTaskAssignmentEmails(userIds, {
    taskTitle: task.title,
    taskDescription: task.description ?? '',
    departmentName: task.department.name,
    deadline: task.deadline,
    taskId: task.id,
    creatorName: user.name,
  });
  const fresh = await getTaskOr404(task.id);
  res.json({ task: serializeDetail(fresh, user.id) });
}));

// DELETE /:id/assignees/:userId — creator only; the removed user's subtasks become
// unassigned. The coordinator must be cleared first (409 otherwise).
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
  await prisma.taskAssignment.delete({ where: { id: assignment.id } });
  await prisma.subtask.updateMany({ where: { taskId: task.id, assigneeId: userId }, data: { assigneeId: null } });
  await logActivity(task.id, user.id, 'ASSIGNMENT_REMOVED', `Assignee removed: ${removed?.name ?? userId}`);
  const fresh = await getTaskOr404(task.id);
  res.json({ task: serializeDetail(fresh, user.id) });
}));

const coordinatorSchema = z.object({ coordinatorId: z.string().nullable() });

// PUT /:id/coordinator — the original assigner OR a LEAD/CO_LEAD of the task's
// department (they may change OR abolish — coordinatorId null — the assigner they
// designated); non-null must be an ACTIVE assignment.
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
  await prisma.task.update({ where: { id: task.id }, data: { coordinatorId: input.coordinatorId } });
  await logActivity(
    task.id,
    user.id,
    input.coordinatorId ? 'COORDINATOR_SET' : 'COORDINATOR_REVOKED',
    input.coordinatorId ? `Coordinator set to ${coordinatorName}` : 'Coordinator revoked',
  );
  if (input.coordinatorId) {
    await notifyMany({
      userIds: [input.coordinatorId],
      type: NOTIFICATION_TYPES.TASK_ASSIGNED,
      title: `You are now coordinator of: ${task.title}`,
      body: 'You now manage subtasks and review for this task.',
      taskId: task.id,
      excludeUserId: user.id,
    });
  }
  const fresh = await getTaskOr404(task.id);
  res.json({ task: serializeDetail(fresh, user.id) });
}));

// POST /:id/submit-assignment — member marks their OWN assignment complete. Only for
// subtask-less tasks; triggers maybeMarkInProgress + autoReviewIfAllSubmitted.
router.post('/:id/submit-assignment', aw(async (req, res) => {
  const user = requireUser(req);
  const task = await getTaskOr404(req.params.id);
  const mine = findAssignment(task, user.id);
  if (!mine) throw httpError(403, 'You are not assigned to this task');
  if (task.subtasks.length > 0) {
    throw httpError(409, 'This task has subtasks — submit your subtask instead');
  }
  if (mine.status !== 'ACTIVE') throw httpError(409, `Your assignment is already ${mine.status.toLowerCase()}`);
  await prisma.taskAssignment.update({ where: { id: mine.id }, data: { status: 'SUBMITTED' } });
  await logActivity(task.id, user.id, 'SUBMITTED', `${user.name} submitted their assignment`);
  await maybeMarkInProgress(task.id, user.id);
  // Notification for the creator happens only when the task is actually submitted
  // for review (autoReviewIfAllSubmitted) — per the notification matrix.
  await autoReviewIfAllSubmitted(task.id, user.id);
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
  const updated = await prisma.task.update({ where: { id: task.id }, data: { status: 'UNDER_REVIEW' } });
  await logActivity(task.id, user.id, 'SUBMITTED_FOR_REVIEW', 'Task submitted for final review');
  await notifyMany({
    userIds: [task.createdById],
    type: NOTIFICATION_TYPES.TASK_SUBMITTED_FOR_REVIEW,
    title: `Work submitted: ${task.title}`,
    body: 'The coordinator submitted the task for final review.',
    taskId: task.id,
    excludeUserId: user.id,
  });
  emitTaskUpdate(updated);
  res.json({ task: serializeDetail(await getTaskOr404(task.id), user.id) });
}));

// POST /:id/approve — creator only, from UNDER_REVIEW. Notifies active assignees +
// coordinator. The parent never auto-completes.
router.post('/:id/approve', aw(async (req, res) => {
  const user = requireUser(req);
  const task = await getTaskOr404(req.params.id);
  requireTaskCreator(task, user.id);
  if (task.status !== 'UNDER_REVIEW') throw httpError(409, 'Only tasks under review can be approved');
  const updated = await prisma.task.update({ where: { id: task.id }, data: { status: 'COMPLETED' } });
  await logActivity(task.id, user.id, 'APPROVED', 'Task approved and completed');
  const recipients = activeAssigneeIds(task);
  if (task.coordinatorId) recipients.push(task.coordinatorId);
  await notifyMany({
    userIds: recipients,
    type: NOTIFICATION_TYPES.TASK_APPROVED,
    title: `Task approved: ${task.title}`,
    body: 'The task has been approved and marked complete.',
    taskId: task.id,
    excludeUserId: user.id,
  });
  emitTaskUpdate(updated);
  res.json({ task: serializeDetail(await getTaskOr404(task.id), user.id) });
}));

const requestChangesSchema = z.object({ note: z.string().min(1, 'A note is required') });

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
  const updated = await prisma.task.update({ where: { id: task.id }, data: { status: 'CHANGES_REQUESTED' } });
  if (task.subtasks.length === 0) {
    await prisma.taskAssignment.updateMany({
      where: { taskId: task.id, status: 'SUBMITTED' },
      data: { status: 'ACTIVE' },
    });
  }
  await logActivity(task.id, user.id, 'CHANGES_REQUESTED', `Changes requested: ${input.note}`);
  const recipients = activeAssigneeIds(task);
  if (task.coordinatorId) recipients.push(task.coordinatorId);
  await notifyMany({
    userIds: recipients,
    type: NOTIFICATION_TYPES.TASK_CHANGES_REQUESTED,
    title: `Changes requested: ${task.title}`,
    body: input.note,
    taskId: task.id,
    excludeUserId: user.id,
  });
  emitTaskUpdate(updated);
  res.json({ task: serializeDetail(await getTaskOr404(task.id), user.id) });
}));

const rejectSchema = z.object({ reason: z.string().min(3, 'Rejection reason must be at least 3 characters') });

// POST /:id/reject — a member rejects their own assignment (coordinator cannot).
// The rejecter's subtasks become unassigned; the task itself continues for others.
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
  await prisma.taskAssignment.update({
    where: { id: mine.id },
    data: { status: 'REJECTED', rejectionReason: input.reason, rejectedAt: new Date() },
  });
  await prisma.subtask.updateMany({ where: { taskId: task.id, assigneeId: user.id }, data: { assigneeId: null } });
  await logActivity(task.id, user.id, 'REJECTED', `${user.name} rejected their assignment: ${input.reason}`);
  const recipients = [task.createdById];
  if (task.coordinatorId) recipients.push(task.coordinatorId);
  await notifyMany({
    userIds: recipients,
    type: NOTIFICATION_TYPES.ASSIGNMENT_REJECTED,
    title: `Assignment rejected: ${task.title}`,
    body: `${user.name} rejected their assignment: ${input.reason}`,
    taskId: task.id,
    excludeUserId: user.id,
  });
  await maybeMarkInProgress(task.id, user.id);
  await autoReviewIfAllSubmitted(task.id, user.id);
  res.json({ task: serializeDetail(await getTaskOr404(task.id), user.id) });
}));

// GET /:id/activity — any authenticated user; newest first.
router.get('/:id/activity', aw(async (req, res) => {
  requireUser(req);
  const exists = await prisma.task.findUnique({ where: { id: req.params.id }, select: { id: true } });
  if (!exists) throw httpError(404, 'Task not found');
  const activity = await prisma.taskActivity.findMany({
    where: { taskId: req.params.id },
    include: { actor: true },
    orderBy: { createdAt: 'desc' },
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
  title: z.string().min(1, 'Subtask title is required'),
  description: z.string().optional(),
  assigneeId: z.string().nullish(),
  deadline: isoDateSchema.optional(),
  tagIds: z.array(z.string()).optional(),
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
      throw httpError(403, 'Subtask assignee must be an active assignee of this task');
    }
    assigneeName = assignment.user.name;
  }
  const tagIds = input.tagIds ? [...new Set(input.tagIds)] : [];
  if (tagIds.length > 0) {
    const tags = await prisma.tag.findMany({ where: { id: { in: tagIds } } });
    if (tags.length !== tagIds.length) throw httpError(400, 'One or more tags do not exist');
  }
  const subtask = await prisma.subtask.create({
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
    task.id,
    user.id,
    'SUBTASK_CREATED',
    `Subtask created: ${input.title}${assigneeName ? ` (assigned to ${assigneeName})` : ''}`,
  );
  if (input.assigneeId) {
    await notifyMany({
      userIds: [input.assigneeId],
      type: NOTIFICATION_TYPES.TASK_ASSIGNED,
      title: `New subtask: ${subtask.title}`,
      body: `In task: ${task.title}`,
      taskId: task.id,
    });
  }
  res.json({ subtask: serializeSubtask(subtask) });
}));

export default router;
