import { describe, it, expect, beforeAll } from 'vitest';
import { resetDb, seedTestUsers } from './helpers';
import { prisma } from '../db';
import { scanDeadlines } from '../services/deadlineScanner.service';

describe('deadline scanner', () => {
  let ids: Record<string, string>;
  let technicalId: string;
  let nearTaskId: string;

  const id = (email: string): string => ids[email];

  beforeAll(async () => {
    await resetDb();
    ids = await seedTestUsers();
    const technical = await prisma.department.findUniqueOrThrow({ where: { slug: 'technical' } });
    technicalId = technical.id;

    const task = await prisma.task.create({
      data: {
        title: 'Ship the checklist',
        description: '',
        departmentId: technicalId,
        createdById: id('lead@test.dev'),
        status: 'IN_PROGRESS',
        deadline: new Date(Date.now() + 24 * 60 * 60 * 1000),
      },
    });
    nearTaskId = task.id;
    await prisma.taskAssignment.create({ data: { taskId: nearTaskId, userId: id('member1@test.dev') } });
  });

  it('notifies the creator and active assignees for deadlines within 48h', async () => {
    const created = await scanDeadlines();
    expect(created).toBe(2);

    const leadNotif = await prisma.notification.findFirst({
      where: { userId: id('lead@test.dev'), type: 'DEADLINE_APPROACHING', taskId: nearTaskId },
    });
    expect(leadNotif).toBeTruthy();
    expect((leadNotif as any).title).toBe('Deadline approaching: Ship the checklist');
    expect((leadNotif as any).body).toMatch(/^Due /);
    expect((leadNotif as any).read).toBe(false);
    expect((leadNotif as any).announcementId).toBeNull();

    const memberNotif = await prisma.notification.findFirst({
      where: { userId: id('member1@test.dev'), type: 'DEADLINE_APPROACHING', taskId: nearTaskId },
    });
    expect(memberNotif).toBeTruthy();

    expect(await prisma.notification.count({ where: { type: 'DEADLINE_APPROACHING' } })).toBe(2);
  });

  it('does not duplicate reminders on repeated scans', async () => {
    expect(await scanDeadlines()).toBe(0);
    expect(await prisma.notification.count({ where: { type: 'DEADLINE_APPROACHING' } })).toBe(2);
  });

  it('ignores deadlines beyond the 48h window', async () => {
    const far = await prisma.task.create({
      data: {
        title: 'Next quarter planning',
        description: '',
        departmentId: technicalId,
        createdById: id('lead@test.dev'),
        status: 'IN_PROGRESS',
        deadline: new Date(Date.now() + 72 * 60 * 60 * 1000),
      },
    });
    await prisma.taskAssignment.create({ data: { taskId: far.id, userId: id('member2@test.dev') } });

    expect(await scanDeadlines()).toBe(0);
    expect(await prisma.notification.count({ where: { userId: id('member2@test.dev'), type: 'DEADLINE_APPROACHING' } })).toBe(0);
  });

  it('includes the coordinator and skips completed tasks', async () => {
    const coordinated = await prisma.task.create({
      data: {
        title: 'Led by a coordinator',
        description: '',
        departmentId: technicalId,
        createdById: id('colead@test.dev'),
        coordinatorId: id('member3@test.dev'),
        status: 'IN_PROGRESS',
        deadline: new Date(Date.now() + 12 * 60 * 60 * 1000),
      },
    });
    await prisma.taskAssignment.create({ data: { taskId: coordinated.id, userId: id('member3@test.dev') } });

    const completed = await prisma.task.create({
      data: {
        title: 'Already done',
        description: '',
        departmentId: technicalId,
        createdById: id('lead@test.dev'),
        status: 'COMPLETED',
        deadline: new Date(Date.now() + 12 * 60 * 60 * 1000),
      },
    });
    await prisma.taskAssignment.create({ data: { taskId: completed.id, userId: id('member2@test.dev') } });

    // colead (creator) + member3 (assignee & coordinator) — the completed task is ignored
    expect(await scanDeadlines()).toBe(2);
    expect(await prisma.notification.count({ where: { userId: id('member3@test.dev'), type: 'DEADLINE_APPROACHING' } })).toBe(1);
    expect(await prisma.notification.count({ where: { userId: id('member2@test.dev'), type: 'DEADLINE_APPROACHING' } })).toBe(0);
    expect(await prisma.notification.count({ where: { type: 'DEADLINE_APPROACHING' } })).toBe(4);
  });
});
