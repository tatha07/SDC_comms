// The seeded dev account (src/lib/dev-account.ts): the dev@sdc.dev email marker
// carries lead-team powers across EVERY department on dev/demo databases. These
// tests pin each bypass (task creation in any department, delete + coordinator
// changes, announcements for any department, discussion participation + its
// notification fan-out, the club-wide dashboard) AND the regression guards that
// prove the powers are marker-only — every regular role keeps its
// department-scoped behavior, and club-wide announcements stay rejected even for
// the dev account.
import { describe, it, expect, beforeAll } from 'vitest';
import { prisma } from '../db';
import { resetDb, seedTestUsers, loginAgent } from './helpers';
import { getTaskParticipants } from '../lib/participants';
import { isDevAccount } from '../lib/dev-account';
import { setEmailMock } from '../services/email.service';

type Agent = Awaited<ReturnType<typeof loginAgent>>;

// The marker account is created directly with prisma (not via a helper): its exact
// email dev@sdc.dev IS the marker, and its home department is Technical while its
// powers must extend to every other department.
const DEV_EMAIL = 'dev@sdc.dev';

describe('dev account — club-wide powers', () => {
  let lead: Agent; // regular Technical LEAD
  let dev: Agent; // the seeded dev account (LEAD, Technical)
  let designLead: Agent;
  let designMember: Agent;
  let techDeptId = '';
  let designDeptId = '';
  let devId = '';
  let member1Id = '';
  let designMemberId = '';

  beforeAll(async () => {
    await resetDb();
    setEmailMock();
    const ids = await seedTestUsers();
    member1Id = ids['member1@test.dev'];
    designMemberId = ids['designmember@test.dev'];
    const tech = await prisma.department.findUniqueOrThrow({ where: { slug: 'technical' } });
    const design = await prisma.department.findUniqueOrThrow({ where: { slug: 'design' } });
    techDeptId = tech.id;
    designDeptId = design.id;

    const bcrypt = (await import('bcryptjs')).default ?? (await import('bcryptjs'));
    devId = (
      await prisma.user.create({
        data: {
          email: DEV_EMAIL,
          name: 'SDC Dev',
          role: 'LEAD',
          departmentId: techDeptId,
          passwordHash: await bcrypt.hash('password123', 4),
        },
      })
    ).id;

    lead = await loginAgent('lead@test.dev');
    dev = await loginAgent(DEV_EMAIL);
    designLead = await loginAgent('designlead@test.dev');
    designMember = await loginAgent('designmember@test.dev');
  });

  it('dev account (LEAD, Technical) can create a task in the Design department', async () => {
    const res = await dev.post('/api/tasks').send({
      title: 'Dev cross-domain task',
      departmentId: designDeptId,
      assigneeIds: [designMemberId],
    });
    expect(res.status).toBe(200);
    expect(res.body.task.department.id).toBe(designDeptId);
    expect(res.body.task.createdById).toBe(devId);
    expect(res.body.task.creatorName).toBe('SDC Dev');
  });

  it('a regular Technical LEAD still cannot create a task in Design (403)', async () => {
    const res = await lead.post('/api/tasks').send({
      title: 'Wrong dept',
      departmentId: designDeptId,
      assigneeIds: [designMemberId],
    });
    expect(res.status).toBe(403);
  });

  it('dev account can publish an announcement for ANY department — but not club-wide', async () => {
    const res = await dev.post('/api/announcements').send({
      title: 'Dev announcement for Design',
      body: 'Published by the dev account for a department it does not belong to.',
      departmentId: designDeptId,
    });
    expect(res.status).toBe(200);
    expect(res.body.announcement.department.id).toBe(designDeptId);

    // Only the department-mismatch check is bypassed: club-wide (null) stays rejected.
    const clubWide = await dev.post('/api/announcements').send({
      title: 'Club-wide attempt',
      body: 'Must stay rejected — there is no club-wide role.',
      departmentId: null,
    });
    expect(clubWide.status).toBe(403);
  });

  it('dev account is a participant of another department\'s task (discussion + notification fan-out)', async () => {
    const res0 = await designLead.post('/api/tasks').send({
      title: 'Design discussion probe',
      departmentId: designDeptId,
      assigneeIds: [designMemberId],
    });
    const taskId = res0.body.task.id;

    // marker-based membership: dev is neither creator, assignee, coordinator nor a
    // Design lead, yet is in the participant set (discussion auth, socket rooms).
    expect(await getTaskParticipants(taskId)).toContain(devId);

    // read + write on the discussion of a task in another department
    const read = await dev.get(`/api/tasks/${taskId}/messages`);
    expect(read.status).toBe(200);
    const posted = await dev.post(`/api/tasks/${taskId}/messages`).send({ body: 'Dev joining the discussion' });
    expect(posted.status).toBe(200);

    // fan-out side effect: the dev account receives task notifications for tasks it
    // has no other relationship with (here: DISCUSSION_MESSAGE as a participant).
    const fromMember = await designMember.post(`/api/tasks/${taskId}/messages`).send({ body: 'Hello dev' });
    expect(fromMember.status).toBe(200);
    const notif = await prisma.notification.findFirst({
      where: { userId: devId, type: 'DISCUSSION_MESSAGE', taskId },
    });
    expect(notif).toBeTruthy();
  });

  it('dev account can change the coordinator of — and delete — a task it did not create in another department', async () => {
    const res0 = await designLead.post('/api/tasks').send({
      title: 'Dev override probe',
      departmentId: designDeptId,
      assigneeIds: [designMemberId],
    });
    const id = res0.body.task.id;

    const coord = await dev.put(`/api/tasks/${id}/coordinator`).send({ coordinatorId: designMemberId });
    expect(coord.status).toBe(200);
    expect(coord.body.task.coordinatorId).toBe(designMemberId);

    const del = await dev.delete(`/api/tasks/${id}`);
    expect(del.status).toBe(204);
    expect(await prisma.task.count({ where: { id } })).toBe(0);
  });

  it('dev dashboard counts tasks from every department (club-wide scope)', async () => {
    // one more task per department, created by the regular (department-scoped) leads
    const designTask = await designLead.post('/api/tasks').send({
      title: 'Design dash task',
      departmentId: designDeptId,
      assigneeIds: [designMemberId],
    });
    expect(designTask.status).toBe(200);
    const techTask = await lead.post('/api/tasks').send({
      title: 'Tech dash task',
      departmentId: techDeptId,
      assigneeIds: [member1Id],
    });
    expect(techTask.status).toBe(200);

    const allTasks = await prisma.task.count();
    const techTasks = await prisma.task.count({ where: { departmentId: techDeptId } });
    const designTasks = await prisma.task.count({ where: { departmentId: designDeptId } });
    expect(techTasks).toBeGreaterThan(0);
    expect(designTasks).toBeGreaterThan(0);

    const devDash = await dev.get('/api/dashboard');
    expect(devDash.status).toBe(200);
    expect(devDash.body.kind).toBe('department');
    expect(devDash.body.stats.total).toBe(allTasks); // tasks from BOTH departments
    expect(devDash.body.departmentProgress).toHaveLength(2);

    // regular lead stays department-scoped: only its own department's tasks
    const leadDash = await lead.get('/api/dashboard');
    expect(leadDash.status).toBe(200);
    expect(leadDash.body.stats.total).toBe(techTasks);
    expect(leadDash.body.stats.total).toBeLessThan(devDash.body.stats.total);

    // recentActivity is club-wide for the dev account too: the fixtures above stay
    // under the take-12 cap, so every activity row in the club shows up for dev.
    const allActivity = await prisma.taskActivity.count();
    expect(allActivity).toBeLessThanOrEqual(12);
    expect(devDash.body.recentActivity).toHaveLength(allActivity);
  });

  it('dev account READS announcements from every department (read scope matches write scope)', async () => {
    // The Design announcement published earlier in this suite must be visible to the
    // dev account (it authored it), while a regular Technical lead cannot see it.
    const devFeed = await dev.get('/api/announcements');
    expect(devFeed.status).toBe(200);
    const devTitles = devFeed.body.announcements.map((a: { title: string }) => a.title);
    expect(devTitles).toContain('Dev announcement for Design');

    const leadFeed = await lead.get('/api/announcements');
    expect(leadFeed.status).toBe(200);
    const leadTitles = leadFeed.body.announcements.map((a: { title: string }) => a.title);
    expect(leadTitles).not.toContain('Dev announcement for Design');
  });

  it('the marker is inert when NODE_ENV=production (structural dev/demo-only guarantee)', () => {
    const markerUser = { email: DEV_EMAIL };
    expect(isDevAccount(markerUser)).toBe(true); // vitest runs with NODE_ENV=test
    const prev = process.env.NODE_ENV;
    try {
      process.env.NODE_ENV = 'production';
      expect(isDevAccount(markerUser)).toBe(false);
      expect(isDevAccount({ email: 'tech.lead@sdc.dev' })).toBe(false);
    } finally {
      process.env.NODE_ENV = prev; // restore for the rest of the suite
    }
    expect(isDevAccount(markerUser)).toBe(true);
  });
});
