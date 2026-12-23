import { prisma } from '../db';
import { SOCKET_EVENTS } from '../lib/constants';
import type { Prisma, Notification as NotificationRow } from '../generated/client';

// The Socket.IO server instance is injected at boot (src/index.ts) so services can push
// real-time events without importing the socket layer.
type EmitFn = (userId: string, event: string, payload: unknown) => void;
let emitToUser: EmitFn | null = null;

export function setUserEmitter(fn: EmitFn): void {
  emitToUser = fn;
}

export interface NotifyInput {
  userIds: string[];
  type: string;
  title: string;
  body?: string;
  taskId?: string;
  announcementId?: string;
  excludeUserId?: string;
  /** Optional uniqueness key (deadline scanner dedupe); NULL/absent for all other types. */
  dedupeKey?: string;
}

/** Recipient list: deduped, blanks removed, excluded user stripped. Order preserved. */
function resolveRecipients(input: NotifyInput): string[] {
  return [...new Set(input.userIds)].filter((id) => id && id !== input.excludeUserId);
}

/**
 * DB-only fan-out: create one Notification row per recipient **inside the caller's
 * transaction** (`tx`) and return the created rows so the route can emit them AFTER the
 * commit. Recipient lists are small (task audiences, department rosters), so per-row
 * `create` beats `createMany` + a re-query, and it keeps every write atomic with the
 * mutation that caused it.
 *
 * NOTE: a duplicate `dedupeKey` surfaces as Prisma P2002 — callers that use dedupe keys
 * must catch it (see deadlineScanner.service.ts).
 */
export async function createNotifications(
  client: Prisma.TransactionClient,
  input: NotifyInput,
): Promise<NotificationRow[]> {
  const ids = resolveRecipients(input);
  const rows: NotificationRow[] = [];
  for (const userId of ids) {
    rows.push(
      await client.notification.create({
        data: {
          userId,
          type: input.type,
          title: input.title,
          body: input.body ?? '',
          taskId: input.taskId ?? null,
          announcementId: input.announcementId ?? null,
          ...(input.dedupeKey ? { dedupeKey: input.dedupeKey } : {}),
        },
      }),
    );
  }
  return rows;
}

/**
 * Post-commit socket fan-out. Strictly best-effort: a socket/emit failure is logged and
 * swallowed — the notification rows are already committed, and a delivery glitch must
 * never reject a committed HTTP request or crash the process.
 */
export function emitNotificationRows(rows: NotificationRow[]): void {
  for (const row of rows) {
    try {
      emitToUser?.(row.userId, SOCKET_EVENTS.NOTIFICATION_NEW, notificationDTO(row));
    } catch (err) {
      console.error('[notify] socket emit failed for notification', row.id, err);
    }
  }
}

/**
 * Compatibility one-shot helper: persist the rows with the root client and emit
 * immediately. Transactional call sites should prefer createNotifications() inside their
 * tx + emitNotificationRows() after commit.
 */
export async function notifyMany(input: NotifyInput): Promise<void> {
  emitNotificationRows(await createNotifications(prisma, input));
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
