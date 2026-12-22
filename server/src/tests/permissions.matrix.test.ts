// Permission-matrix regression tests — rows NOT already covered by permissions.test.ts
// (which already pins: member/cross-dept creation blocks, lead<->co-lead deletion both
// ways, member deletion block, coordinator swap rules, creator-only approve/edit).
// This file adds: explicit creation authority state, cross-dept PATCH, assignee
// management authority, cross-dept subtask management, unauthenticated mutations,
// and the per-request session role refresh (promote/demote take effect immediately).
import { describe, it, expect, beforeAll } from 'vitest';
import { prisma } from '../db';
import { resetDb, seedTestUsers, loginAgent, request, app } from './helpers';
import { setEmailMock } from '../services/email.service';

type Agent = Awaited<ReturnType<typeof loginAgent>>;

describe('task permission matrix (regression)', () => {
  let lead: Agent;
  let colead: Agent;
  let member1: Agent;
  let designLead: Agent;
  let techDeptId = '';
  let leadId = '';
  let coleadId = '';
  let member1Id = '';
  let member2Id = '';
  let designMemberId = '';

  const newTask = (departmentId: string, assigneeIds: string[]) => ({
    title: 'Matrix task',
    departmentId,
    assigneeIds,
  });

  beforeAll(async () => {
    await resetDb();
    setEmailMock();
    const ids = await seedTestUsers();
    leadId = ids['lead@test.dev'];
    coleadId = ids['colead@test.dev'];
    member1Id = ids['member1@test.dev'];
    member2Id = ids['member2@test.dev'];
    designMemberId = ids['designmember@test.dev'];
    lead = await loginAgent('lead@test.dev');
    colead = await loginAgent('colead@test.dev');
    member1 = await loginAgent('member1@test.dev');
    designLead = await loginAgent('designlead@test.dev');
    const departments = await prisma.department.findMany();
    techDeptId = departments.find((d: { slug: string }) => d.slug === 'technical')!.id;
  });

  it('LEAD creates a task in their own department (full created state)', async () => {
    const res = await lead.post('/api/tasks').send(newTask(techDeptId, [member1Id]));
    expect(res.status).toBe(200);
    expect(res.body.task.department.id).toBe(techDeptId);
    expect(res.body.task.createdById).toBe(leadId);
    expect(res.body.task.status).toBe('ASSIGNED');
    expect(res.body.task.isCreator).toBe(true);
    const assignment = res.body.task.assignments[0];
    expect(assignment.user.id).toBe(member1Id);
    expect(assignment.status).toBe('ACTIVE');
  });

  it('CO_LEAD creates a task in their own department (full created state)', async () => {
    const res = await colead.post('/api/tasks').send(newTask(techDeptId, [member2Id]));
    expect(res.status).toBe(200);
    expect(res.body.task.department.id).toBe(techDeptId);
    expect(res.body.task.createdById).toBe(coleadId);
    expect(res.body.task.status).toBe('ASSIGNED');
    expect(res.body.task.assignments).toHaveLength(1);
  });

  it('cross-department lead cannot edit (PATCH) a foreign task — read-only', async () => {
    const res0 = await lead.post('/api/tasks').send(newTask(techDeptId, [member1Id]));
    const id = res0.body.task.id;
    const res = await designLead.patch(`/api/tasks/${id}`).send({ title: 'Hijack' });
    expect(res.status).toBe(403);
    expect(await prisma.task.count({ where: { id } })).toBe(1);
  });

  it('assignee management is creator-only: co-lead and members rejected, creator succeeds', async () => {
    const res0 = await lead.post('/api/tasks').send(newTask(techDeptId, [member1Id]));
    const id = res0.body.task.id;

    // same-department co-lead who is NOT the creator cannot add assignees
    let res = await colead.post(`/api/tasks/${id}/assignees`).send({ userIds: [member2Id] });
    expect(res.status).toBe(403);
    // plain members cannot add assignees
    res = await member1.post(`/api/tasks/${id}/assignees`).send({ userIds: [member2Id] });
    expect(res.status).toBe(403);
    // the creator adds a same-department member
    res = await lead.post(`/api/tasks/${id}/assignees`).send({ userIds: [member2Id] });
    expect(res.status).toBe(200);
    expect(res.body.task.assignments).toHaveLength(2);
    // the creator removes that assignee again
    res = await lead.delete(`/api/tasks/${id}/assignees/${member2Id}`);
    expect(res.status).toBe(200);
    expect(res.body.task.assignments).toHaveLength(1);
    // a non-creator co-lead cannot remove assignees either
    res = await colead.delete(`/api/tasks/${id}/assignees/${member1Id}`);
    expect(res.status).toBe(403);
    expect(await prisma.taskAssignment.count({ where: { taskId: id } })).toBe(1);
  });

  it('cross-department lead cannot manage subtasks of a foreign task', async () => {
    const res0 = await lead.post('/api/tasks').send(newTask(techDeptId, [member1Id]));
    const id = res0.body.task.id;
    const res = await designLead.post(`/api/tasks/${id}/subtasks`).send({ title: 'Intruder subtask' });
    expect(res.status).toBe(403);
    expect(await prisma.subtask.count({ where: { taskId: id } })).toBe(0);
  });

  it('cross-department assignees are rejected when adding (403)', async () => {
    const res0 = await lead.post('/api/tasks').send(newTask(techDeptId, [member1Id]));
    const id = res0.body.task.id;
    const res = await lead.post(`/api/tasks/${id}/assignees`).send({ userIds: [designMemberId] });
    expect(res.status).toBe(403);
    expect((await lead.get(`/api/tasks/${id}`)).body.task.assignments).toHaveLength(1);
  });

  it('unauthenticated mutation attempts are 401', async () => {
    const list = await lead.get('/api/tasks');
    const someTask = list.body.tasks[0] as { id: string };
    const post = await request(app).post('/api/tasks').send(newTask(techDeptId, [member1Id]));
    expect(post.status).toBe(401);
    const del = await request(app).delete(`/api/tasks/${someTask.id}`);
    expect(del.status).toBe(401);
    const patch = await request(app).patch(`/api/tasks/${someTask.id}`).send({ title: 'anon' });
    expect(patch.status).toBe(401);
    const approve = await request(app).post(`/api/tasks/${someTask.id}/approve`);
    expect(approve.status).toBe(401);
  });

  it('session authority tracks live DB roles: promotion to CO_LEAD grants creation mid-session', async () => {
    // member starts with no authority…
    let res = await member1.post('/api/tasks').send(newTask(techDeptId, [member2Id]));
    expect(res.status).toBe(403);
    // …is promoted in the DB (no re-login)…
    await prisma.user.update({ where: { id: member1Id }, data: { role: 'CO_LEAD' } });
    // …and the very next request on the SAME session reflects the new authority.
    res = await member1.post('/api/tasks').send(newTask(techDeptId, [member2Id]));
    expect(res.status).toBe(200);
    expect(res.body.task.createdById).toBe(member1Id);
    // …and loses it again after demotion (no stale-session privilege retention).
    await prisma.user.update({ where: { id: member1Id }, data: { role: 'CORE_MEMBER' } });
    res = await member1.post('/api/tasks').send(newTask(techDeptId, [member2Id]));
    expect(res.status).toBe(403);
  });

  it('session authority tracks live DB roles: demotion to CORE_MEMBER revokes deletion mid-session', async () => {
    const res0 = await lead.post('/api/tasks').send(newTask(techDeptId, [member1Id]));
    const id = res0.body.task.id;
    // co-lead (non-creator, same dept) can delete…
    let res = await colead.delete(`/api/tasks/${id}`);
    expect(res.status).toBe(204);
    // rebuild a victim and demote the co-lead
    const res1 = await lead.post('/api/tasks').send(newTask(techDeptId, [member2Id]));
    const victim = res1.body.task.id;
    await prisma.user.update({ where: { id: coleadId }, data: { role: 'CORE_MEMBER' } });
    res = await colead.delete(`/api/tasks/${victim}`);
    expect(res.status).toBe(403);
    expect(await prisma.task.count({ where: { id: victim } })).toBe(1);
    await prisma.user.update({ where: { id: coleadId }, data: { role: 'CO_LEAD' } });
  });
});
