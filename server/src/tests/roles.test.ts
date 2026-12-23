// Legacy role normalization at the DATA-ACCESS boundary. Sessions normalize
// DEPT_LEAD/DEPT_CO_LEAD/MEMBER (app.ts), but raw DB queries must include the legacy
// values themselves — the historical bug was `role IN ('LEAD','CO_LEAD')` excluding
// DEPT_LEAD users from task participants (discussion auth, socket room auth,
// notification audiences).
import { describe, it, expect, beforeAll } from 'vitest';
import { prisma } from '../db';
import { resetDb, seedTestUsers, loginAgent } from './helpers';
import { getTaskParticipants } from '../lib/participants';
import { setEmailMock } from '../services/email.service';

type Agent = Awaited<ReturnType<typeof loginAgent>>;

describe('legacy role values at the data-access boundary', () => {
  let lead: Agent;
  let deptLead: Agent; // legacy DEPT_LEAD stored in the DB
  let deptColead: Agent; // legacy DEPT_CO_LEAD stored in the DB
  let techDeptId = '';
  let designDeptId = '';
  let deptLeadId = '';
  let deptColeadId = '';
  let member1Id = '';
  let taskId = '';

  beforeAll(async () => {
    await resetDb();
    setEmailMock();
    const ids = await seedTestUsers();
    member1Id = ids['member1@test.dev'];
    const tech = await prisma.department.findUniqueOrThrow({ where: { slug: 'technical' } });
    const design = await prisma.department.findUniqueOrThrow({ where: { slug: 'design' } });
    techDeptId = tech.id;
    designDeptId = design.id;

    const bcrypt = (await import('bcryptjs')).default ?? (await import('bcryptjs'));
    // two users whose DB rows still carry the LEGACY role strings
    deptLeadId = (
      await prisma.user.create({
        data: {
          email: 'legacy.deptlead@test.dev',
          name: 'Lulu Deptlead',
          role: 'DEPT_LEAD',
          departmentId: techDeptId,
          passwordHash: await bcrypt.hash('password123', 4),
        },
      })
    ).id;
    deptColeadId = (
      await prisma.user.create({
        data: {
          email: 'legacy.deptcolead@test.dev',
          name: 'Lino Deptcolead',
          role: 'DEPT_CO_LEAD',
          departmentId: techDeptId,
          passwordHash: await bcrypt.hash('password123', 4),
        },
      })
    ).id;

    lead = await loginAgent('lead@test.dev');
    deptLead = await loginAgent('legacy.deptlead@test.dev');
    deptColead = await loginAgent('legacy.deptcolead@test.dev');

    // a task the legacy leads are NOT part of (not creator/assignee/coordinator)
    const res = await lead.post('/api/tasks').send({
      title: 'Legacy visibility',
      departmentId: techDeptId,
      assigneeIds: [member1Id],
    });
    expect(res.status).toBe(200);
    taskId = res.body.task.id;
  });

  it('getTaskParticipants includes DEPT_LEAD and DEPT_CO_LEAD users of the task department', async () => {
    const participants = await getTaskParticipants(taskId);
    expect(participants).toContain(deptLeadId);
    expect(participants).toContain(deptColeadId);
    expect(participants).toContain(member1Id); // active assignee still included
  });

  it('DEPT_LEAD/DEPT_CO_LEAD can read the discussion of a department task they are not assigned to', async () => {
    const a = await deptLead.get(`/api/tasks/${taskId}/messages`);
    expect(a.status).toBe(200);
    const b = await deptColead.get(`/api/tasks/${taskId}/messages`);
    expect(b.status).toBe(200);
  });

  it('legacy leads of ANOTHER department are still excluded from the discussion', async () => {
    // a design-department DEPT_LEAD is not a participant of a technical task
    const bcrypt = (await import('bcryptjs')).default ?? (await import('bcryptjs'));
    const designDeptLead = await prisma.user.create({
      data: {
        email: 'legacy.designlead@test.dev',
        name: 'Dora Deptlead',
        role: 'DEPT_LEAD',
        departmentId: designDeptId,
        passwordHash: await bcrypt.hash('password123', 4),
      },
    });
    const agent = await loginAgent('legacy.designlead@test.dev');
    const res = await agent.get(`/api/tasks/${taskId}/messages`);
    expect(res.status).toBe(403);
    expect(await getTaskParticipants(taskId)).not.toContain(designDeptLead.id);
  });

  it('DEPT_LEAD receives leadership treatment end-to-end (dashboard, announcements, publish)', async () => {
    // session-normalized role → leadership dashboard
    const dash = await deptLead.get('/api/dashboard');
    expect(dash.status).toBe(200);
    expect(dash.body.kind).toBe('department');
    expect(dash.body.scope.department.id).toBe(techDeptId);

    // a DEPT_CO_LEAD publishing in their own department works (session normalization)
    const pub = await deptColead.post('/api/announcements').send({
      title: 'Legacy co-lead announcement',
      body: 'Still in charge.',
      departmentId: techDeptId,
    });
    expect(pub.status).toBe(200);

    // the DEPT_LEAD user is part of the department AUDIENCE (roster-based fan-out)
    const notif = await prisma.notification.findFirst({
      where: { userId: deptLeadId, type: 'ANNOUNCEMENT_PUBLISHED' },
    });
    expect(notif).toBeTruthy();
  });

  it('LEAD/CO_LEAD parity: co-lead has the same department authority as the lead (delete + coordinator)', async () => {
    const colead = await loginAgent('colead@test.dev');
    const res0 = await lead.post('/api/tasks').send({
      title: 'Parity probe',
      departmentId: techDeptId,
      assigneeIds: [member1Id],
    });
    const id = res0.body.task.id;

    // co-lead (not the creator) can re-designate the coordinator…
    const coord = await colead.put(`/api/tasks/${id}/coordinator`).send({ coordinatorId: member1Id });
    expect(coord.status).toBe(200);
    // …and delete a task in their department, exactly like the lead
    const del = await colead.delete(`/api/tasks/${id}`);
    expect(del.status).toBe(204);

    // and the reverse: the lead can delete a co-lead's creation in the same department
    const res1 = await colead.post('/api/tasks').send({
      title: 'Colead creation',
      departmentId: techDeptId,
      assigneeIds: [member1Id],
    });
    const del2 = await lead.delete(`/api/tasks/${res1.body.task.id}`);
    expect(del2.status).toBe(204);
  });
});
