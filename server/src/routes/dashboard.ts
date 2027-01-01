import { Router } from 'express';
import { aw } from '../lib/errors';
import { prisma } from '../db';
import { ROLES } from '../lib/constants';
import { taskCardDTO } from '../lib/serialize';
import { requireUser, TASK_INCLUDE, serializeSubtask } from '../services/tasks.service';
import { isDevAccount } from '../lib/dev-account';
import type { AuthUser } from '../lib/auth-middleware';

const router = Router();

const CORE_MEMBER_UPCOMING_WINDOW_MS = 14 * 24 * 60 * 60 * 1000;

// GET / — role-adaptive dashboard: LEAD/CO_LEAD = their department's stats while
// supervising every club project, CORE_MEMBER = personal work queues.
router.get('/', aw(async (req, res) => {
  const user = requireUser(req);
  if (user.role === ROLES.CORE_MEMBER) {
    res.json(await coreMemberDashboard(user));
    return;
  }
  res.json(await leadershipDashboard(user));
}));

// ---------------------------------------------------------------------------
// Leadership (LEAD/CO_LEAD): stats over their own department's tasks, but
// departmentProgress spans ALL departments — leads supervise all club projects.
// The seeded dev account (lib/dev-account.ts) gets a CLUB-WIDE scope: its task
// list, queues and activity feed drop the department filter entirely (matching
// departmentProgress) so the single dev login sees every domain's stats. Regular
// leads keep their department scope.
// ---------------------------------------------------------------------------

async function leadershipDashboard(user: AuthUser) {
  const clubWide = isDevAccount(user);
  const tasks = await prisma.task.findMany({
    where: clubWide ? {} : { departmentId: user.departmentId },
    include: TASK_INCLUDE,
    orderBy: { updatedAt: 'desc' },
  });
  const now = new Date();
  const isOverdue = (t: { deadline: Date | null; status: string }) =>
    !!t.deadline && t.deadline.getTime() < now.getTime() && t.status !== 'COMPLETED';

  const stats = {
    total: tasks.length,
    completed: tasks.filter((t) => t.status === 'COMPLETED').length,
    inProgress: tasks.filter((t) => t.status === 'IN_PROGRESS').length,
    underReview: tasks.filter((t) => t.status === 'UNDER_REVIEW').length,
    changesRequested: tasks.filter((t) => t.status === 'CHANGES_REQUESTED').length,
    overdue: tasks.filter(isOverdue).length,
    pendingApproval: tasks.filter((t) => t.status === 'UNDER_REVIEW' && t.createdById === user.id).length,
    rejectedAssignments: tasks.reduce((sum, t) => sum + t.assignments.filter((a) => a.status === 'REJECTED').length, 0),
  };

  // Per-department progress. Leads supervise all club projects: every department is
  // listed with progress computed over the WHOLE club's tasks, even though the stats
  // and queues above only cover the lead's own department.
  const scopeDepartments = await prisma.department.findMany({
    select: { id: true, name: true, slug: true },
    orderBy: { name: 'asc' },
  });
  type DeptRef = { id: string; name: string; slug: string };
  type DeptProgress = { department: DeptRef; total: number; completed: number; overdue: number };
  const progressIndex = new Map<string, DeptProgress>(
    scopeDepartments.map(
      (d) => [d.id, { department: d, total: 0, completed: 0, overdue: 0 }] as [string, DeptProgress],
    ),
  );
  const clubTasks = await prisma.task.findMany({
    select: { departmentId: true, status: true, deadline: true },
  });
  for (const t of clubTasks) {
    const row = progressIndex.get(t.departmentId);
    if (!row) continue;
    row.total += 1;
    if (t.status === 'COMPLETED') row.completed += 1;
    if (isOverdue(t)) row.overdue += 1;
  }

  const upcomingDeadlines = tasks
    .filter((t) => t.status !== 'COMPLETED' && t.deadline)
    .sort((a, b) => (a.deadline as Date).getTime() - (b.deadline as Date).getTime())
    .slice(0, 8)
    .map(taskCardDTO);

  const pendingApprovals = tasks
    .filter((t) => t.status === 'UNDER_REVIEW' && t.createdById === user.id)
    .sort((a, b) => a.updatedAt.getTime() - b.updatedAt.getTime())
    .slice(0, 8)
    .map(taskCardDTO);

  const rejections = tasks
    .filter((t) => t.assignments.some((a) => a.status === 'REJECTED'))
    .slice(0, 8)
    .map(taskCardDTO);

  const recentActivity = await prisma.taskActivity.findMany({
    where: clubWide ? {} : { task: { departmentId: user.departmentId } },
    include: { actor: true },
    orderBy: { createdAt: 'desc' },
    take: 12,
  });

  return {
    kind: 'department',
    scope: { department: user.department },
    stats,
    departmentProgress: [...progressIndex.values()],
    upcomingDeadlines,
    pendingApprovals,
    recentActivity: recentActivity.map(
      (a: { id: string; type: string; detail: string | null; actor?: { name: string } | null; createdAt: Date }) => ({
        id: a.id,
        type: a.type,
        detail: a.detail ?? null,
        actorName: a.actor?.name ?? null,
        createdAt: a.createdAt.toISOString(),
      }),
    ),
    rejections,
  };
}

// ---------------------------------------------------------------------------
// Core member: my open tasks, subtasks in hand, completed history, upcoming deadlines.
// ---------------------------------------------------------------------------

async function coreMemberDashboard(user: AuthUser) {
  const assignedWhere = { assignments: { some: { userId: user.id, status: { not: 'REJECTED' } } } };

  const assignedTasks = await prisma.task.findMany({
    where: { ...assignedWhere, status: { not: 'COMPLETED' } },
    include: TASK_INCLUDE,
    orderBy: { updatedAt: 'desc' },
  });

  const completedTasks = await prisma.task.findMany({
    where: { ...assignedWhere, status: 'COMPLETED' },
    include: TASK_INCLUDE,
    orderBy: { updatedAt: 'desc' },
    take: 20,
  });

  const inHandRows = await prisma.subtask.findMany({
    where: { assigneeId: user.id, status: { not: 'ACCEPTED' } },
    include: {
      assignee: { include: { department: { select: { id: true, name: true, slug: true } } } },
      tags: { include: { tag: true } },
      task: { select: { id: true, title: true } },
    },
    orderBy: { updatedAt: 'desc' },
  });
  const inHand = inHandRows.map((s) => ({
    ...serializeSubtask(s),
    taskTitle: s.task.title,
    taskId: s.taskId,
  }));

  const now = new Date();
  const upcomingDeadlines = await prisma.task.findMany({
    where: {
      ...assignedWhere,
      status: { not: 'COMPLETED' },
      deadline: { gte: now, lte: new Date(now.getTime() + CORE_MEMBER_UPCOMING_WINDOW_MS) },
    },
    include: TASK_INCLUDE,
    orderBy: { deadline: 'asc' },
  });

  return {
    kind: 'member',
    assignedTasks: assignedTasks.map(taskCardDTO),
    inHand,
    completedTasks: completedTasks.map(taskCardDTO),
    upcomingDeadlines: upcomingDeadlines.map(taskCardDTO),
  };
}

export default router;
