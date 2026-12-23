import { prisma } from '../db';
import { NOTIFICATION_TYPES, SOCKET_EVENTS } from '../lib/constants';
import { pushToUser } from './realtime.service';
import { isUniqueConstraintError } from './tasks.service';

/**
 * Deadline watchdog: periodically find tasks due within the next 48 hours that are
 * still open, and remind their creator, active (non-rejected) assignees and
 * coordinator — exactly once per user+task.
 *
 * Concurrency-safe dedupe: every reminder row carries
 * `dedupeKey = "${userId}:DEADLINE_APPROACHING:${taskId}"` (nullable UNIQUE column —
 * all other notification types keep NULL and are exempt). Overlapping scans, restarts
 * or multi-process workers racing on the same user+task collide on the unique index:
 * the loser's create throws Prisma P2002, which is treated as "already reminded".
 * Existing keys for the whole scan set are batch-loaded with ONE query.
 */

const SCAN_WINDOW_MS = 48 * 60 * 60 * 1000;
const SCAN_INTERVAL_MS = 60 * 60 * 1000;
const BOOT_DELAY_MS = 5_000;

function formatDeadline(deadline: Date): string {
  return `${deadline.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}

function deadlineDedupeKey(userId: string, taskId: string): string {
  return `${userId}:DEADLINE_APPROACHING:${taskId}`;
}

/** One scan pass. Returns how many notifications were created. */
export async function scanDeadlines(): Promise<number> {
  const now = new Date();
  const until = new Date(now.getTime() + SCAN_WINDOW_MS);

  const tasks = await prisma.task.findMany({
    where: {
      deadline: { gte: now, lte: until },
      status: { not: 'COMPLETED' },
    },
    select: {
      id: true,
      title: true,
      deadline: true,
      createdById: true,
      coordinatorId: true,
      assignments: { where: { status: { not: 'REJECTED' } }, select: { userId: true } },
    },
  });

  // Flatten the scan set into one (userId, task) list up front.
  const wanted: Array<{ userId: string; taskId: string; title: string; body: string; key: string }> = [];
  for (const task of tasks) {
    // The where clause above guarantees a non-null deadline within the scan window.
    if (!task.deadline) continue;
    const recipients = new Set<string>([
      task.createdById,
      ...task.assignments.map((a) => a.userId),
      ...(task.coordinatorId ? [task.coordinatorId] : []),
    ]);
    const title = `Deadline approaching: ${task.title}`;
    const body = `Due ${formatDeadline(task.deadline)}`;
    for (const userId of recipients) {
      wanted.push({ userId, taskId: task.id, title, body, key: deadlineDedupeKey(userId, task.id) });
    }
  }
  if (wanted.length === 0) return 0;

  // Batch-load every existing dedupe key for the scan set in ONE query (no findFirst
  // per user per task). Rows with dedupeKey NULL (all other types) never match.
  const existing = await prisma.notification.findMany({
    where: { dedupeKey: { in: wanted.map((w) => w.key) } },
    select: { dedupeKey: true },
  });
  const seen = new Set(existing.map((e) => e.dedupeKey));

  let created = 0;
  for (const w of wanted) {
    if (seen.has(w.key)) continue;
    try {
      const notification = await prisma.notification.create({
        data: {
          userId: w.userId,
          type: NOTIFICATION_TYPES.DEADLINE_APPROACHING,
          title: w.title,
          body: w.body,
          taskId: w.taskId,
          dedupeKey: w.key,
        },
      });
      created += 1;
      pushToUser(w.userId, SOCKET_EVENTS.NOTIFICATION_NEW, {
        id: notification.id,
        type: NOTIFICATION_TYPES.DEADLINE_APPROACHING,
        title: w.title,
        body: w.body,
        taskId: w.taskId,
        announcementId: null,
        read: false,
        createdAt: notification.createdAt.toISOString(),
      });
    } catch (err) {
      if (isUniqueConstraintError(err)) continue; // a concurrent scan already reminded this user
      throw err;
    }
  }
  return created;
}

let scanInterval: ReturnType<typeof setInterval> | null = null;

/** Start the hourly scan (first pass shortly after boot so the server settles). */
export function startDeadlineScanner(): void {
  if (scanInterval) return; // already running
  setTimeout(() => {
    void scanDeadlines().catch((err) => console.error('[deadlineScanner] scan failed', err));
  }, BOOT_DELAY_MS);
  scanInterval = setInterval(() => {
    void scanDeadlines().catch((err) => console.error('[deadlineScanner] scan failed', err));
  }, SCAN_INTERVAL_MS);
}
