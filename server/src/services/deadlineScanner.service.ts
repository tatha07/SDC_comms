import { prisma } from '../db';
import { NOTIFICATION_TYPES, SOCKET_EVENTS } from '../lib/constants';
import { pushToUser } from './realtime.service';

/**
 * Deadline watchdog: periodically find tasks due within the next 48 hours that are
 * still open, and remind their creator, active (non-rejected) assignees and
 * coordinator — exactly once per user+task (dedupe via an existing
 * DEADLINE_APPROACHING notification).
 */

const SCAN_WINDOW_MS = 48 * 60 * 60 * 1000;
const SCAN_INTERVAL_MS = 60 * 60 * 1000;
const BOOT_DELAY_MS = 5_000;

interface DeadlineTaskRow {
  id: string;
  title: string;
  deadline: Date;
  createdById: string;
  coordinatorId: string | null;
  assignments: Array<{ userId: string }>;
}

function formatDeadline(deadline: Date): string {
  return `${deadline.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}

/** One scan pass. Returns how many notifications were created. */
export async function scanDeadlines(): Promise<number> {
  const now = new Date();
  const until = new Date(now.getTime() + SCAN_WINDOW_MS);

  const tasks = (await prisma.task.findMany({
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
  })) as DeadlineTaskRow[];

  let created = 0;
  for (const task of tasks) {
    const recipients = new Set<string>([
      task.createdById,
      ...task.assignments.map((a) => a.userId),
      ...(task.coordinatorId ? [task.coordinatorId] : []),
    ]);

    const title = `Deadline approaching: ${task.title}`;
    const body = `Due ${formatDeadline(task.deadline)}`;

    for (const userId of recipients) {
      const existing = await prisma.notification.findFirst({
        where: { userId, type: NOTIFICATION_TYPES.DEADLINE_APPROACHING, taskId: task.id },
      });
      if (existing) continue;

      const notification = (await prisma.notification.create({
        data: { userId, type: NOTIFICATION_TYPES.DEADLINE_APPROACHING, title, body, taskId: task.id },
      })) as { id: string; createdAt: Date };

      created += 1;
      pushToUser(userId, SOCKET_EVENTS.NOTIFICATION_NEW, {
        id: notification.id,
        type: NOTIFICATION_TYPES.DEADLINE_APPROACHING,
        title,
        body,
        taskId: task.id,
        announcementId: null,
        read: false,
        createdAt: notification.createdAt.toISOString(),
      });
    }
  }
  return created;
}

let bootTimer: ReturnType<typeof setTimeout> | null = null;
let scanInterval: ReturnType<typeof setInterval> | null = null;

/** Start the hourly scan (first pass shortly after boot so the server settles). */
export async function startDeadlineScanner(): Promise<void> {
  if (scanInterval) return; // already running
  bootTimer = setTimeout(() => {
    void scanDeadlines().catch((err) => console.error('[deadlineScanner] scan failed', err));
  }, BOOT_DELAY_MS);
  scanInterval = setInterval(() => {
    void scanDeadlines().catch((err) => console.error('[deadlineScanner] scan failed', err));
  }, SCAN_INTERVAL_MS);
}
