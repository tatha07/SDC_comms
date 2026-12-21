import { prisma } from '../db';
import { ROLES } from './constants';
import type { AuthUser } from './auth-middleware';

/**
 * Participants of a task — used for discussion authorization and notification fan-out:
 * original assigner, ACTIVE (non-rejected) assignees, coordinator, MANAGEMENT users,
 * and DEPT_LEAD/DEPT_CO_LEAD of the task's department. (Subtask assignees are parent
 * assignees by rule, so they are already covered.)
 */
export async function getTaskParticipants(taskId: string): Promise<string[]> {
  const task = await prisma.task.findUnique({
    where: { id: taskId },
    select: {
      createdById: true,
      coordinatorId: true,
      departmentId: true,
      assignments: { where: { status: { not: 'REJECTED' } }, select: { userId: true } },
    },
  });
  if (!task) return [];

  const leadership = await prisma.user.findMany({
    where: {
      OR: [
        { role: ROLES.MANAGEMENT },
        { role: { in: [ROLES.DEPT_LEAD, ROLES.DEPT_CO_LEAD] }, departmentId: task.departmentId },
      ],
    },
    select: { id: true },
  });

  const ids = new Set<string>([
    task.createdById,
    ...(task.coordinatorId ? [task.coordinatorId] : []),
    ...task.assignments.map((a: { userId: string }) => a.userId),
    ...leadership.map((l: { id: string }) => l.id),
  ]);
  ids.delete(''); // defensive
  return [...ids];
}

export async function isTaskParticipant(user: AuthUser, taskId: string): Promise<boolean> {
  const participants = await getTaskParticipants(taskId);
  return participants.includes(user.id);
}
