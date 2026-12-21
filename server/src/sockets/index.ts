import { Server as SocketServer, Socket } from 'socket.io';
import { prisma } from '../db';
import { SOCKET_EVENTS } from '../lib/constants';
import { isTaskParticipant } from '../lib/participants';
import type { AuthUser } from '../lib/auth-middleware';

type JoinAck = (response: { ok: boolean }) => void;

function extractTaskId(payload: unknown): string | null {
  const taskId = (payload as { taskId?: unknown } | null | undefined)?.taskId;
  return typeof taskId === 'string' && taskId.length > 0 ? taskId : null;
}

/** `task:join` — join a task room only after a server-side participant check. */
async function handleTaskJoin(socket: Socket, payload: unknown, ack: unknown): Promise<void> {
  const respond: JoinAck | null = typeof ack === 'function' ? (ack as JoinAck) : null;
  try {
    const taskId = extractTaskId(payload);
    const userId = socket.data.userId as string | undefined;
    if (!taskId || !userId) {
      respond?.({ ok: false });
      return;
    }
    const dbUser = await prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, role: true, departmentId: true },
    });
    if (!dbUser) {
      respond?.({ ok: false });
      return;
    }
    const user = { id: dbUser.id, role: dbUser.role, departmentId: dbUser.departmentId } as AuthUser;
    const allowed = await isTaskParticipant(user, taskId);
    if (allowed) socket.join(`task:${taskId}`);
    respond?.({ ok: allowed });
  } catch {
    respond?.({ ok: false });
  }
}

/**
 * Socket.IO wiring: every authenticated socket joins its personal `user:{id}` room
 * at connect (notification fan-out). Task rooms are entered on demand via
 * `task:join` and only after a participant check, keeping discussions private.
 * `socket.data.userId` is set by the auth middleware in src/index.ts.
 */
export function registerSocketHandlers(io: SocketServer): void {
  io.on('connection', (socket: Socket) => {
    const userId = socket.data.userId as string | undefined;
    if (userId) socket.join(`user:${userId}`);

    socket.on(SOCKET_EVENTS.TASK_JOIN, (payload: unknown, ack?: unknown) => {
      void handleTaskJoin(socket, payload, ack);
    });

    socket.on(SOCKET_EVENTS.TASK_LEAVE, (payload: unknown) => {
      const taskId = extractTaskId(payload);
      if (taskId) socket.leave(`task:${taskId}`);
    });
  });
}
