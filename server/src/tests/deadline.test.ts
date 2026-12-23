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

  it('stamps every reminder with a unique per-user+task dedupeKey; other types keep NULL', async () => {
    const reminders = await prisma.notification.findMany({ where: { type: 'DEADLINE_APPROACHING' } });
    expect(reminders.length).toBeGreaterThanOrEqual(4);
    for (const n of reminders) {
      expect(n.dedupeKey).toBe(`${n.userId}:DEADLINE_APPROACHING:${n.taskId}`);
    }
    const keys = reminders.map((n) => n.dedupeKey);
    expect(new Set(keys).size).toBe(keys.length); // globally unique — enforced by the DB

    // every other notification type is exempt (nullable unique → multiple NULLs allowed)
    const others = await prisma.notification.findMany({ where: { type: { not: 'DEADLINE_APPROACHING' } } });
    for (const n of others) expect(n.dedupeKey).toBeNull();
  });

  it('OVERLAPPING scans cannot duplicate reminders (dedupeKey unique index is the guard)', async () => {
    const before = await prisma.notification.count({ where: { type: 'DEADLINE_APPROACHING' } });
    // simulate two workers scanning the same window at the same time
    const [a, b] = await Promise.all([scanDeadlines(), scanDeadlines()]);
    expect(a + b).toBe(0); // nothing new — every user+task already reminded
    const after = await prisma.notification.count({ where: { type: 'DEADLINE_APPROACHING' } });
    expect(after).toBe(before);

    // a brand-new in-window task still gets exactly one reminder per recipient under overlap
    const fresh = await prisma.task.create({
      data: {
        title: 'Fresh deadline',
        description: '',
        departmentId: technicalId,
        createdById: id('lead@test.dev'),
        status: 'IN_PROGRESS',
        deadline: new Date(Date.now() + 6 * 60 * 60 * 1000),
      },
    });
    await prisma.taskAssignment.create({ data: { taskId: fresh.id, userId: id('member1@test.dev') } });
    const [c, d] = await Promise.all([scanDeadlines(), scanDeadlines()]);
    expect(c + d).toBe(2); // lead (creator) + member1 (assignee) — created exactly once
    expect(
      await prisma.notification.count({ where: { taskId: fresh.id, type: 'DEADLINE_APPROACHING' } }),
    ).toBe(2);
  });
});
