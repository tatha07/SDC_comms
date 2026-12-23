import { prisma } from '../db';
import { LEAD_TEAM_ROLE_VALUES } from './constants';
import type { AuthUser } from './auth-middleware';

/**
 * Participants of a task — used for discussion authorization and notification fan-out:
 * original assigner, ACTIVE (non-rejected) assignees, coordinator, and the LEAD/CO_LEAD
 * users of the task's department. (Subtask assignees are parent assignees by rule, so
 * they are already covered.)
 *
 * The lead-team DB filter includes the legacy DEPT_LEAD/DEPT_CO_LEAD role values: they
 * normalize to LEAD/CO_LEAD in sessions, but a raw `role IN ('LEAD','CO_LEAD')` query
 * would silently exclude them from participants (discussion auth, socket room auth,
 * notification audiences).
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

  const leads = await prisma.user.findMany({
    where: { role: { in: LEAD_TEAM_ROLE_VALUES }, departmentId: task.departmentId },
    select: { id: true },
  });

  const ids = new Set<string>([
    task.createdById,
    ...(task.coordinatorId ? [task.coordinatorId] : []),
    ...task.assignments.map((a: { userId: string }) => a.userId),
    ...leads.map((l: { id: string }) => l.id),
  ]);
  ids.delete(''); // defensive
  return [...ids];
}

export async function isTaskParticipant(user: AuthUser, taskId: string): Promise<boolean> {
  const participants = await getTaskParticipants(taskId);
  return participants.includes(user.id);
}
