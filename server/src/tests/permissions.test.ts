// Permission matrix enforcement for tasks, projects and dashboards.
import { describe, it, expect, beforeAll } from 'vitest';
import { prisma } from '../db';
import { resetDb, seedTestUsers, loginAgent, request, app } from './helpers';
import { setEmailMock, emailLog } from '../services/email.service';

type Agent = Awaited<ReturnType<typeof loginAgent>>;

describe('task permissions', () => {
  let lead: Agent;
  let colead: Agent;
  let member1: Agent;
  let member2: Agent;
  let member3: Agent;
  let designLead: Agent;
  let designMember: Agent;
  let techDeptId = '';
  let designDeptId = '';
  let leadId = '';
  let member1Id = '';
  let member2Id = '';
  let member3Id = '';
  let designMemberId = '';
  let lockboxId = '';

  beforeAll(async () => {
    await resetDb();
    setEmailMock();
    const ids = await seedTestUsers();
    leadId = ids['lead@test.dev'];
    member1Id = ids['member1@test.dev'];
    member2Id = ids['member2@test.dev'];
    member3Id = ids['member3@test.dev'];
    designMemberId = ids['designmember@test.dev'];
    lead = await loginAgent('lead@test.dev');
    colead = await loginAgent('colead@test.dev');
    member1 = await loginAgent('member1@test.dev');
    member2 = await loginAgent('member2@test.dev');
    member3 = await loginAgent('member3@test.dev');
    designLead = await loginAgent('designlead@test.dev');
    designMember = await loginAgent('designmember@test.dev');
    const departments = await prisma.department.findMany();
    const tech = departments.find((d: { slug: string }) => d.slug === 'technical');
    const design = departments.find((d: { slug: string }) => d.slug === 'design');
    if (!tech || !design) throw new Error('seeded departments missing');
    techDeptId = tech.id;
    designDeptId = design.id;
  });

  it('member cannot create tasks (403)', async () => {
    const res = await member1.post('/api/tasks').send({
      title: 'Mine',
      departmentId: techDeptId,
      assigneeIds: [member2Id],
    });
    expect(res.status).toBe(403);
  });

  it('legacy department-lead role retains task-creation access', async () => {
    await prisma.user.update({ where: { id: leadId }, data: { role: 'DEPT_LEAD' } });
    let taskId: string | undefined;
    try {
      const me = await lead.get('/api/auth/me');
      expect(me.body.user.role).toBe('LEAD');

      const res = await lead.post('/api/tasks').send({
        title: 'Legacy role task',
        departmentId: techDeptId,
        assigneeIds: [member2Id],
      });
      expect(res.status).toBe(200);
      taskId = res.body.task.id;
    } finally {
      if (taskId) await lead.delete(`/api/tasks/${taskId}`);
      await prisma.user.update({ where: { id: leadId }, data: { role: 'LEAD' } });
    }
  });

  it('lead cannot create a task in another department (403)', async () => {
    const res = await lead.post('/api/tasks').send({
      title: 'Wrong dept',
      departmentId: designDeptId,
      assigneeIds: [designMemberId],
    });
    expect(res.status).toBe(403);
  });

  it('assignees must belong to the task department (403)', async () => {
    const res = await lead.post('/api/tasks').send({
      title: 'Bad roster',
      departmentId: techDeptId,
      assigneeIds: [designMemberId],
    });
    expect(res.status).toBe(403);
  });

  it('unknown assignees are rejected (400)', async () => {
    const res = await lead.post('/api/tasks').send({
      title: 'Ghost',
      departmentId: techDeptId,
      assigneeIds: ['ghost-user-id'],
    });
    expect(res.status).toBe(400);
  });

  it('coordinator must be one of the assignees (400)', async () => {
    const res = await lead.post('/api/tasks').send({
      title: 'Bad coord',
      departmentId: techDeptId,
      assigneeIds: [member1Id],
      coordinatorId: member2Id,
    });
    expect(res.status).toBe(400);
  });

  it('member cannot edit the parent task (403)', async () => {
    const res0 = await lead.post('/api/tasks').send({
      title: 'Lockbox',
      departmentId: techDeptId,
      assigneeIds: [member1Id, member2Id],
      coordinatorId: member1Id,
    });
    lockboxId = res0.body.task.id;
    const res = await member1.patch(`/api/tasks/${lockboxId}`).send({ title: 'Hacked' });
    expect(res.status).toBe(403);
    const res2 = await member2.patch(`/api/tasks/${lockboxId}`).send({ title: 'Hacked' });
    expect(res2.status).toBe(403);
    const res3 = await lead.patch(`/api/tasks/${lockboxId}`).send({ title: 'Lockbox v2' });
    expect(res3.status).toBe(200);
    expect(res3.body.task.title).toBe('Lockbox v2');
  });

  it('coordinator cannot edit the parent, approve it or request changes — but can manage subtasks', async () => {
    const res0 = await lead.post('/api/tasks').send({
      title: 'Coord box',
      departmentId: techDeptId,
      assigneeIds: [member1Id, member2Id],
      coordinatorId: member2Id,
    });
    const id = res0.body.task.id;

    let res = await member2.patch(`/api/tasks/${id}`).send({ title: 'Hacked' });
    expect(res.status).toBe(403);
    res = await member2.post(`/api/tasks/${id}/approve`);
    expect(res.status).toBe(403);
    res = await member2.post(`/api/tasks/${id}/request-changes`).send({ note: 'not my call' });
    expect(res.status).toBe(403);

    // coordinator CAN create subtasks within their task
    res = await member2.post(`/api/tasks/${id}/subtasks`).send({ title: 'Coord subtask', assigneeId: member2Id });
    expect(res.status).toBe(200);
    expect(res.body.subtask.assignee.id).toBe(member2Id);

    // plain members cannot create subtasks
    res = await member1.post(`/api/tasks/${id}/subtasks`).send({ title: 'Nope' });
    expect(res.status).toBe(403);
    res = await member3.post(`/api/tasks/${id}/subtasks`).send({ title: 'Nope' });
    expect(res.status).toBe(403);
  });

  it('only the original creator can approve (403 for everyone else, incl. the co-lead)', async () => {
    const res0 = await lead.post('/api/tasks').send({
      title: 'Review gate',
      departmentId: techDeptId,
      assigneeIds: [member3Id],
    });
    const id = res0.body.task.id;
    const res1 = await member3.post(`/api/tasks/${id}/submit-assignment`);
    expect(res1.status).toBe(200);
    expect(res1.body.task.status).toBe('UNDER_REVIEW');

    for (const agent of [member1, member2, member3, colead]) {
      const res = await agent.post(`/api/tasks/${id}/approve`);
      expect(res.status).toBe(403);
    }
    const ok = await lead.post(`/api/tasks/${id}/approve`);
    expect(ok.status).toBe(200);
    expect(ok.body.task.status).toBe('COMPLETED');
  });

  it('coordinator cannot reject their assignment (409)', async () => {
    const res0 = await lead.post('/api/tasks').send({
      title: 'Coord reject',
      departmentId: techDeptId,
      assigneeIds: [member1Id, member2Id],
      coordinatorId: member1Id,
    });
    const id = res0.body.task.id;
    const res = await member1.post(`/api/tasks/${id}/reject`).send({ reason: 'I am done here' });
    expect(res.status).toBe(409);
    expect(res.body.error.toLowerCase()).toContain('coordinator');
  });

  it('member rejects with a reason; other assignments untouched; rejecter subtasks unassigned', async () => {
    const res0 = await lead.post('/api/tasks').send({
      title: 'Drop out',
      departmentId: techDeptId,
      assigneeIds: [member1Id, member2Id],
      coordinatorId: member2Id,
      subtasks: [{ title: 'Orphaned', assigneeId: member1Id }],
    });
    const id = res0.body.task.id;

    // reason too short → 400
    let res = await member1.post(`/api/tasks/${id}/reject`).send({ reason: 'no' });
    expect(res.status).toBe(400);

    res = await member1.post(`/api/tasks/${id}/reject`).send({ reason: 'Swamped with exams' });
    expect(res.status).toBe(200);

    const detail = (await lead.get(`/api/tasks/${id}`)).body.task;
    const m1a = detail.assignments.find((a: { user: { id: string } }) => a.user.id === member1Id);
    const m2a = detail.assignments.find((a: { user: { id: string } }) => a.user.id === member2Id);
    expect(m1a.status).toBe('REJECTED');
    expect(m1a.rejectionReason).toBe('Swamped with exams');
    expect(m1a.rejectedAt).not.toBeNull();
    expect(m2a.status).toBe('ACTIVE');
    expect(detail.status).toBe('IN_PROGRESS'); // rejection counts as a member action
    const orphan = detail.subtasks.find((s: { title: string }) => s.title === 'Orphaned');
    expect(orphan.assignee).toBeNull();

    // creator + coordinator notified
    const notifs = await prisma.notification.findMany({ where: { taskId: id, type: 'ASSIGNMENT_REJECTED' } });
    expect(notifs.map((n: { userId: string }) => n.userId).sort()).toEqual([leadId, member2Id].sort());
  });

  it('emails are sent ONLY on task assignment', async () => {
    const before = emailLog().length;
    const res0 = await lead.post('/api/tasks').send({
      title: 'Email probe',
      departmentId: techDeptId,
      assigneeIds: [member1Id, member2Id],
    });
    expect(res0.status).toBe(200);
    expect(emailLog().length).toBe(before + 2); // one email per assignee

    // reject, submit, approve — none of these send email
    const id = res0.body.task.id;
    const r1 = await member2.post(`/api/tasks/${id}/reject`).send({ reason: 'Leaving the team' });
    expect(r1.status).toBe(200);
    const r2 = await member1.post(`/api/tasks/${id}/submit-assignment`);
    expect(r2.status).toBe(200);
    expect(r2.body.task.status).toBe('UNDER_REVIEW');
    const r3 = await lead.post(`/api/tasks/${id}/approve`);
    expect(r3.status).toBe(200);
    expect(emailLog().length).toBe(before + 2);
  });

  it('cross-department reads are club-wide; unauthenticated is 401', async () => {
    const res = await designMember.get(`/api/tasks/${lockboxId}`);
    expect(res.status).toBe(200);
    expect(res.body.task.title).toBe('Lockbox v2');
    expect(res.body.task.isCreator).toBe(false);
    expect(res.body.task.isCoordinator).toBe(false);

    const res2 = await designMember.get('/api/tasks');
    expect(res2.status).toBe(200);
    expect(res2.body.tasks.length).toBeGreaterThanOrEqual(1);

    const res3 = await request(app).get('/api/tasks');
    expect(res3.status).toBe(401);

    // read-only: a cross-department member cannot act on it
    const res4 = await designMember.patch(`/api/tasks/${lockboxId}`).send({ title: 'Nope' });
    expect(res4.status).toBe(403);
  });

  it('co-lead can delete a task in their department (lead-created), cascading + purging notifications', async () => {
    const res0 = await lead.post('/api/tasks').send({
      title: 'Doomed',
      departmentId: techDeptId,
      assigneeIds: [member1Id],
      subtasks: [{ title: 'Doomed sub', assigneeId: member1Id }],
    });
    const id = res0.body.task.id;
    expect(await prisma.notification.count({ where: { taskId: id } })).toBeGreaterThanOrEqual(1);
    const res = await colead.delete(`/api/tasks/${id}`);
    expect(res.status).toBe(204);
    const gone = await lead.get(`/api/tasks/${id}`);
    expect(gone.status).toBe(404);
    expect(await prisma.taskAssignment.count({ where: { taskId: id } })).toBe(0);
    expect(await prisma.subtask.count({ where: { taskId: id } })).toBe(0);
    expect(await prisma.notification.count({ where: { taskId: id } })).toBe(0); // linked notifications purged
  });

  it('lead can delete a task created by the co-lead in the same department (204)', async () => {
    const res0 = await colead.post('/api/tasks').send({
      title: 'Colead creation',
      departmentId: techDeptId,
      assigneeIds: [member2Id],
    });
    expect(res0.status).toBe(200);
    const res = await lead.delete(`/api/tasks/${res0.body.task.id}`);
    expect(res.status).toBe(204);
  });

  it('lead cannot delete (or re-coordinate) a cross-department task (403)', async () => {
    const res0 = await designLead.post('/api/tasks').send({
      title: 'Design-only',
      departmentId: designDeptId,
      assigneeIds: [designMemberId],
    });
    const id = res0.body.task.id;
    const res = await lead.delete(`/api/tasks/${id}`);
    expect(res.status).toBe(403);
    const res2 = await colead.delete(`/api/tasks/${id}`);
    expect(res2.status).toBe(403);
    const res3 = await lead.put(`/api/tasks/${id}/coordinator`).send({ coordinatorId: designMemberId });
    expect(res3.status).toBe(403);
    expect(await prisma.task.count({ where: { id } })).toBe(1);
  });

  it('core member cannot delete a task (403)', async () => {
    const res0 = await lead.post('/api/tasks').send({
      title: 'Member proof',
      departmentId: techDeptId,
      assigneeIds: [member1Id],
    });
    const id = res0.body.task.id;
    const res = await member1.delete(`/api/tasks/${id}`);
    expect(res.status).toBe(403);
    expect(await prisma.task.count({ where: { id } })).toBe(1);
  });

  it('co-lead can set and abolish the coordinator for a task in their department (not the creator)', async () => {
    const res0 = await lead.post('/api/tasks').send({
      title: 'Coordinator swap',
      departmentId: techDeptId,
      assigneeIds: [member1Id, member2Id],
    });
    const id = res0.body.task.id;
    const res = await colead.put(`/api/tasks/${id}/coordinator`).send({ coordinatorId: member2Id });
    expect(res.status).toBe(200);
    expect(res.body.task.coordinatorId).toBe(member2Id);
    expect(res.body.task.coordinatorName).toBe('Manoj Member');

    const res2 = await colead.put(`/api/tasks/${id}/coordinator`).send({ coordinatorId: null });
    expect(res2.status).toBe(200);
    expect(res2.body.task.coordinatorId).toBeNull();
    expect(res2.body.task.coordinatorName).toBeNull();
  });

  it('core member cannot change the coordinator (403)', async () => {
    const res0 = await lead.post('/api/tasks').send({
      title: 'Coord off-limits',
      departmentId: techDeptId,
      assigneeIds: [member1Id, member2Id],
    });
    const id = res0.body.task.id;
    const res = await member1.put(`/api/tasks/${id}/coordinator`).send({ coordinatorId: member2Id });
    expect(res.status).toBe(403);
    const res2 = await member1.put(`/api/tasks/${id}/coordinator`).send({ coordinatorId: null });
    expect(res2.status).toBe(403);
    expect((await lead.get(`/api/tasks/${id}`)).body.task.coordinatorId).toBeNull();
  });

  it('lead dashboard: department stats while supervising every club project', async () => {
    const res = await lead.get('/api/dashboard');
    expect(res.status).toBe(200);
    expect(res.body.kind).toBe('department');
    expect(res.body.scope.department.slug).toBe('technical');
    expect(res.body.stats.total).toBeGreaterThanOrEqual(6);
    expect(res.body.departmentProgress).toHaveLength(2); // technical + design
    const bySlug: Record<string, any> = {};
    for (const d of res.body.departmentProgress) bySlug[d.department.slug] = d;
    expect(bySlug.technical.total).toBeGreaterThanOrEqual(6);
    expect(bySlug.design.total).toBeGreaterThanOrEqual(1);
    const res2 = await designLead.get('/api/dashboard');
    expect(res2.status).toBe(200);
    expect(res2.body.kind).toBe('department');
    expect(res2.body.scope.department.slug).toBe('design');
    expect(res2.body.stats.total).toBeLessThan(res.body.stats.total); // design only
    expect(res2.body.departmentProgress).toHaveLength(2); // still supervises all club projects
  });

  it('projects: leadership creates in own dept; members cannot; milestones scoped', async () => {
    let res = await lead.post('/api/projects').send({
      name: 'Website revamp',
      departmentId: techDeptId,
      description: 'The big refresh',
      deadline: new Date(Date.now() + 30 * 86400000).toISOString(),
    });
    expect(res.status).toBe(200);
    expect(res.body.project.department.id).toBe(techDeptId);
    const projectId = res.body.project.id;

    res = await member1.post('/api/projects').send({ name: 'Nope', departmentId: techDeptId });
    expect(res.status).toBe(403);

    res = await lead.post('/api/projects').send({ name: 'Wrong dept', departmentId: designDeptId });
    expect(res.status).toBe(403);

    res = await lead.get('/api/projects');
    expect(res.status).toBe(200);
    const found = res.body.projects.find((p: { id: string }) => p.id === projectId);
    expect(found).toBeDefined();
    expect(found.taskCount).toBe(0);
    expect(found.creatorName).toBe('Lata Lead');
    expect(found.milestones).toEqual([]);
    expect(found.deadline).not.toBeNull();

    res = await lead.post(`/api/projects/${projectId}/milestones`).send({
      title: 'Kickoff',
      dueDate: new Date(Date.now() + 86400000).toISOString(),
    });
    expect(res.status).toBe(200);
    expect(res.body.milestone.title).toBe('Kickoff');

    res = await lead.get('/api/projects');
    const withMilestone = res.body.projects.find((p: { id: string }) => p.id === projectId);
    expect(withMilestone.milestones).toHaveLength(1);

    // another department's lead cannot add milestones here
    res = await designLead.post(`/api/projects/${projectId}/milestones`).send({ title: 'Nope' });
    expect(res.status).toBe(403);
  });

  it('co-lead has the same department authority as the lead', async () => {
    const res = await colead.post('/api/tasks').send({
      title: 'Co-lead task',
      departmentId: techDeptId,
      assigneeIds: [member1Id],
    });
    expect(res.status).toBe(200);
    const res2 = await colead.post('/api/tasks').send({
      title: 'Nope',
      departmentId: designDeptId,
      assigneeIds: [designMemberId],
    });
    expect(res2.status).toBe(403);
  });
});
