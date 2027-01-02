import { Router } from 'express';
import type { Request } from 'express';
import { z } from 'zod';
import { aw, httpError } from '../lib/errors';
import { prisma } from '../db';
import { userRef } from '../lib/serialize';
import { getTaskParticipants, isTaskParticipant } from '../lib/participants';
import { createNotifications, emitNotificationRows } from '../services/notifications.service';
import { pushToTask } from '../services/realtime.service';
import { NOTIFICATION_TYPES, SOCKET_EVENTS } from '../lib/constants';
import { parsePagination, paginationClauses } from '../services/tasks.service';
import type { AuthUser } from '../lib/auth-middleware';

// Mounted directly under /api (see app.ts) so these paths live next to /api/tasks.
const router = Router();

function requireUser(req: Request): AuthUser {
  if (!req.user) throw httpError(401, 'Authentication required');
  return req.user;
}

type MessageRow = {
  id: string;
  taskId: string;
  body: string;
  parentId: string | null;
  createdAt: Date;
  author: Parameters<typeof userRef>[0];
};

function messageDTO(m: MessageRow) {
  return {
    id: m.id,
    taskId: m.taskId,
    author: userRef(m.author),
    body: m.body,
    parentId: m.parentId ?? null,
    createdAt: m.createdAt.toISOString(),
  };
}

const createSchema = z.object({
  body: z.string().min(1, 'Message body is required').max(2000, 'Message body is too long (2000 characters max)'),
  // '' is not a valid message id: it previously 400'd via the same-task parent lookup
  // below, but only incidentally and deep in the transaction — the validation-level 400
  // is the consistent contract for malformed ids (null/undefined = root message, as
  // before). The downstream lookup STAYS: it is what enforces same-task parenting for
  // real ids.
  parentId: z.string().min(1, 'Invalid parent message id').max(100, 'Parent message id is too long').optional().nullable(),
});

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Exact `@Full Name` match: the participant's full name followed by a word boundary. */
function mentionsName(body: string, name: string): boolean {
  if (!name) return false;
  return new RegExp(`@${escapeRegex(name)}(?![A-Za-z0-9_])`).test(body);
}

async function requireParticipant(user: AuthUser, taskId: string): Promise<void> {
  if (!(await isTaskParticipant(user, taskId))) {
    throw httpError(403, 'Only task participants can access the discussion');
  }
}

// GET /tasks/:id/messages — the full discussion, oldest first (participants only).
// Optional limit (1..200) / offset (>=0); absent → the whole thread (frontend unchanged).
router.get('/tasks/:id/messages', aw(async (req, res) => {
  const user = requireUser(req);
  const taskId = req.params.id;
  await requireParticipant(user, taskId);
  const { limit, offset } = parsePagination(req.query);
  const messages = await prisma.message.findMany({
    where: { taskId },
    include: { author: true },
    orderBy: { createdAt: 'asc' },
    ...paginationClauses(limit, offset),
  });
  res.json({ messages: messages.map(messageDTO) });
}));

// POST /tasks/:id/messages — participants only. Mentions notify just the mentioned
// participants; otherwise every other participant gets a discussion notification.
router.post('/tasks/:id/messages', aw(async (req, res) => {
  const user = requireUser(req);
  const taskId = req.params.id;
  await requireParticipant(user, taskId);
  const input = createSchema.parse(req.body);

  const task = await prisma.task.findUnique({
    where: { id: taskId },
    select: { title: true },
  });
  const taskTitle = task?.title ?? 'a task';

  const participantIds = await getTaskParticipants(taskId);
  const participants = await prisma.user.findMany({
    where: { id: { in: participantIds } },
    select: { id: true, name: true },
  });

  // Message + its notification rows commit atomically; socket emits run post-commit.
  const { dto, notificationRows } = await prisma.$transaction(async (tx) => {
    if (input.parentId != null) {
      const parent = await tx.message.findFirst({ where: { id: input.parentId, taskId } });
      if (!parent) throw httpError(400, 'Parent message must belong to the same task');
    }
    const message = await tx.message.create({
      data: { taskId, authorId: user.id, body: input.body, parentId: input.parentId ?? null },
      include: { author: true },
    });
    const dto = messageDTO(message);

    const mentioned = participants.filter((p) => p.id !== user.id && mentionsName(input.body, p.name));
    const rows = mentioned.length > 0
      ? await createNotifications(tx, {
          userIds: mentioned.map((p) => p.id),
          type: NOTIFICATION_TYPES.MENTION,
          title: `${user.name} mentioned you in: ${taskTitle}`,
          body: input.body.slice(0, 200),
          taskId,
        })
      : await createNotifications(tx, {
          userIds: participantIds,
          excludeUserId: user.id,
          type: NOTIFICATION_TYPES.DISCUSSION_MESSAGE,
          title: `New message in: ${taskTitle}`,
          body: input.body.slice(0, 200),
          taskId,
        });
    return { dto, notificationRows: rows };
  });

  emitNotificationRows(notificationRows);
  pushToTask(taskId, SOCKET_EVENTS.TASK_MESSAGE_NEW, { message: dto });
  res.json({ message: dto });
}));

// GET /tasks/:id/unread — messages newer than the caller's last read state,
// excluding the caller's own messages.
router.get('/tasks/:id/unread', aw(async (req, res) => {
  const user = requireUser(req);
  const taskId = req.params.id;
  await requireParticipant(user, taskId);

  const readState = await prisma.taskReadState.findUnique({
    where: { taskId_userId: { taskId, userId: user.id } },
  });
  const lastReadAt = readState?.lastReadAt ?? new Date(0);

  const unread = await prisma.message.count({
    where: { taskId, createdAt: { gt: lastReadAt }, authorId: { not: user.id } },
  });
  res.json({ unread });
}));

export default router;
