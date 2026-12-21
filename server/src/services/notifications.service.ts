import { prisma } from '../db';
import { SOCKET_EVENTS } from '../lib/constants';

// The Socket.IO server instance is injected at boot (src/index.ts) so services can push
// real-time events without importing the socket layer.
type EmitFn = (userId: string, event: string, payload: unknown) => void;
let emitToUser: EmitFn | null = null;

export function setUserEmitter(fn: EmitFn): void {
  emitToUser = fn;
}

interface NotifyInput {
  userIds: string[];
  type: string;
  title: string;
  body?: string;
  taskId?: string;
  announcementId?: string;
  excludeUserId?: string;
}

/** Create in-app notifications and push them over Socket.IO (deduped per user). */
export async function notifyMany(input: NotifyInput): Promise<void> {
  const ids = [...new Set(input.userIds)].filter((id) => id && id !== input.excludeUserId);
  if (ids.length === 0) return;

  await prisma.notification.createMany({
    data: ids.map((userId) => ({
      userId,
      type: input.type,
      title: input.title,
      body: input.body ?? '',
      taskId: input.taskId ?? null,
      announcementId: input.announcementId ?? null,
    })),
  });

  for (const userId of ids) {
    const latest = await prisma.notification.findFirst({
      where: { userId, type: input.type, taskId: input.taskId ?? undefined, announcementId: input.announcementId ?? undefined },
      orderBy: { createdAt: 'desc' },
    });
    if (latest && emitToUser) emitToUser(userId, SOCKET_EVENTS.NOTIFICATION_NEW, notificationDTO(latest));
  }
}

export function notificationDTO(n: {
  id: string; userId: string; type: string; title: string; body: string;
  taskId: string | null; announcementId: string | null; read: boolean; createdAt: Date;
}) {
  return {
    id: n.id,
    type: n.type,
    title: n.title,
    body: n.body,
    taskId: n.taskId ?? null,
    announcementId: n.announcementId ?? null,
    read: n.read,
    createdAt: n.createdAt.toISOString(),
  };
}
