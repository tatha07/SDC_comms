// Subtask creation validation + the subtask review loop.
import { describe, it, expect, beforeAll } from 'vitest';
import { prisma } from '../db';
import { resetDb, seedTestUsers, loginAgent } from './helpers';
import { setEmailMock, emailLog } from '../services/email.service';

type Agent = Awaited<ReturnType<typeof loginAgent>>;

describe('subtask creation + review rules', () => {
  let lead: Agent;
  let member1: Agent;
  let member2: Agent;
  let member3: Agent;
  let techDeptId = '';
  let leadId = '';
  let member1Id = '';
  let member2Id = '';
  let member3Id = '';
  let groupTaskId = '';
  let designSubtaskId = '';

  beforeAll(async () => {
    await resetDb();
    setEmailMock();
    const ids = await seedTestUsers();
    leadId = ids['lead@test.dev'];
    member1Id = ids['member1@test.dev'];
    member2Id = ids['member2@test.dev'];
    member3Id = ids['member3@test.dev'];
    lead = await loginAgent('lead@test.dev');
    member1 = await loginAgent('member1@test.dev');
    member2 = await loginAgent('member2@test.dev');
    member3 = await loginAgent('member3@test.dev');
    const tech = await prisma.department.findUnique({ where: { slug: 'technical' } });
    if (!tech) throw new Error('technical department missing');
    techDeptId = tech.id;
  });

  async function taskDetail(id: string): Promise<Record<string, any>> {
    const res = await lead.get(`/api/tasks/${id}`);
    expect(res.status).toBe(200);
    return res.body.task as Record<string, any>;
  }

  it('subtask assignee must be an active parent assignee', async () => {
    const res0 = await lead.post('/api/tasks').send({
      title: 'Subtask rules',
      departmentId: techDeptId,
      assigneeIds: [member1Id, member2Id],
      coordinatorId: member1Id,
    });
    expect(res0.status).toBe(200);
    groupTaskId = res0.body.task.id;

    // member3 is not an assignee of the parent task
    const res = await member1.post(`/api/tasks/${groupTaskId}/subtasks`).send({ title: 'Bad', assigneeId: member3Id });
    expect(res.status).toBe(403);
    // unknown user id
    const res2 = await lead.post(`/api/tasks/${groupTaskId}/subtasks`).send({ title: 'Bad', assigneeId: 'ghost' });
    expect(res2.status).toBe(403);
  });

  it('plain members cannot create subtasks; coordinator and creator can (in-app notify only)', async () => {
    let res = await member2.post(`/api/tasks/${groupTaskId}/subtasks`).send({ title: 'Nope' });
    expect(res.status).toBe(403);
    res = await member3.post(`/api/tasks/${groupTaskId}/subtasks`).send({ title: 'Nope' });
    expect(res.status).toBe(403);

    res = await member1.post(`/api/tasks/${groupTaskId}/subtasks`).send({
      title: 'Design brief',
      assigneeId: member1Id,
      deadline: new Date(Date.now() + 4 * 86400000).toISOString(),
    });
    expect(res.status).toBe(200);
    expect(res.body.subtask.status).toBe('ASSIGNED');
    expect(res.body.subtask.assignee.id).toBe(member1Id);
    designSubtaskId = res.body.subtask.id;

    res = await lead.post(`/api/tasks/${groupTaskId}/subtasks`).send({ title: 'Empty sub' });
    expect(res.status).toBe(200);
    expect(res.body.subtask.assignee).toBeNull();

    // assignee notified in-app (the task-level assignment notification also exists,
    // so we filter by the subtask notification's title); subtasks never send email
    const notifs = await prisma.notification.findMany({
      where: { taskId: groupTaskId, type: 'TASK_ASSIGNED', userId: member1Id, title: 'New subtask: Design brief' },
    });
    expect(notifs).toHaveLength(1);
    expect(emailLog().filter((e) => e.subject.startsWith('New subtask'))).toHaveLength(0);
  });

  it('only the subtask assignee can submit it', async () => {
    let res = await member2.post(`/api/subtasks/${designSubtaskId}/submit`);
    expect(res.status).toBe(403);
    res = await member3.post(`/api/subtasks/${designSubtaskId}/submit`);
    expect(res.status).toBe(403);
    res = await member1.post(`/api/subtasks/${designSubtaskId}/submit`);
    expect(res.status).toBe(200);
    expect(res.body.subtask.status).toBe('SUBMITTED');

    // creator + coordinator were notified (the coordinator is also the actor here)
    const notifs = await prisma.notification.findMany({
      where: { type: 'SUBTASK_SUBMITTED', taskId: groupTaskId, userId: leadId },
    });
    expect(notifs).toHaveLength(1);
    expect(notifs[0].title).toBe('Subtask completed: Design brief');
  });

  it('only coordinator or creator can accept; parent auto-moved to IN_PROGRESS', async () => {
    let res = await member2.post(`/api/subtasks/${designSubtaskId}/accept`);
    expect(res.status).toBe(403);
    res = await member3.post(`/api/subtasks/${designSubtaskId}/accept`);
    expect(res.status).toBe(403);

    res = await member1.post(`/api/subtasks/${designSubtaskId}/accept`);
    expect(res.status).toBe(200);
    expect(res.body.subtask.status).toBe('ACCEPTED');

    const detail = await taskDetail(groupTaskId);
    expect(detail.status).toBe('IN_PROGRESS');
  });

  it('changes requested → assignee reworks → resubmits → accepted (by the creator)', async () => {
    let res = await member1.post(`/api/tasks/${groupTaskId}/subtasks`).send({
      title: 'Copy pass',
      assigneeId: member2Id,
    });
    expect(res.status).toBe(200);
    const copySubtaskId = res.body.subtask.id;

    res = await member2.post(`/api/subtasks/${copySubtaskId}/submit`);
    expect(res.status).toBe(200);

    res = await member1.post(`/api/subtasks/${copySubtaskId}/request-changes`).send({ note: 'Tighten the intro' });
    expect(res.status).toBe(200);
    expect(res.body.subtask.status).toBe('CHANGES_REQUESTED');

    const notifs = await prisma.notification.findMany({
      where: { type: 'SUBTASK_CHANGES_REQUESTED', userId: member2Id, taskId: groupTaskId },
    });
    expect(notifs).toHaveLength(1);
    expect(notifs[0].body).toContain('Tighten the intro');

    // the assignee may resubmit from CHANGES_REQUESTED
    res = await member2.post(`/api/subtasks/${copySubtaskId}/submit`);
    expect(res.status).toBe(200);
    expect(res.body.subtask.status).toBe('SUBMITTED');

    // the task creator accepts
    res = await lead.post(`/api/subtasks/${copySubtaskId}/accept`);
    expect(res.status).toBe(200);
    expect(res.body.subtask.status).toBe('ACCEPTED');
  });

  it('an unassigned subtask blocks submit-for-review until reassigned', async () => {
    const res0 = await lead.post('/api/tasks').send({
      title: 'Blocked review',
      departmentId: techDeptId,
      assigneeIds: [member1Id, member2Id],
      coordinatorId: member2Id,
      subtasks: [
        { title: 'Part A', assigneeId: member1Id },
        { title: 'Part B', assigneeId: member2Id },
      ],
    });
    expect(res0.status).toBe(200);
    const id = res0.body.task.id;
    const detail0 = await taskDetail(id);
    const partA = detail0.subtasks.find((s: { title: string }) => s.title === 'Part A');
    const partB = detail0.subtasks.find((s: { title: string }) => s.title === 'Part B');
    expect(partA).toBeDefined();
    expect(partB).toBeDefined();

    // member1 rejects → their subtask becomes unassigned
    let res = await member1.post(`/api/tasks/${id}/reject`).send({ reason: 'Cannot continue' });
    expect(res.status).toBe(200);
    const detail1 = await taskDetail(id);
    const partARow = detail1.subtasks.find((s: { title: string }) => s.title === 'Part A');
    expect(partARow.assignee).toBeNull();

    // finish Part B: submit + accept by the coordinator
    res = await member2.post(`/api/subtasks/${partB.id}/submit`);
    expect(res.status).toBe(200);
    res = await member2.post(`/api/subtasks/${partB.id}/accept`);
    expect(res.status).toBe(200);

    // the unassigned subtask is not ACCEPTED → submitting for review fails
    res = await member2.post(`/api/tasks/${id}/submit`);
    expect(res.status).toBe(409);
    expect(res.body.error.toLowerCase()).toContain('reassign');

    // coordinator reassigns Part A to the remaining active assignee
    res = await member2.patch(`/api/subtasks/${partA.id}`).send({ assigneeId: member2Id });
    expect(res.status).toBe(200);
    expect(res.body.subtask.assignee.id).toBe(member2Id);

    // reassigning to a non-assignee is still forbidden
    res = await member2.patch(`/api/subtasks/${partA.id}`).send({ assigneeId: member3Id });
    expect(res.status).toBe(403);

    // finish Part A and submit for review
    res = await member2.post(`/api/subtasks/${partA.id}/submit`);
    expect(res.status).toBe(200);
    res = await member2.post(`/api/subtasks/${partA.id}/accept`);
    expect(res.status).toBe(200);
    res = await member2.post(`/api/tasks/${id}/submit`);
    expect(res.status).toBe(200);
    expect(res.body.task.status).toBe('UNDER_REVIEW');
  });

  it('coordinator and creator can delete subtasks; others cannot', async () => {
    const res0 = await lead.post('/api/tasks').send({
      title: 'Cleanup',
      departmentId: techDeptId,
      assigneeIds: [member1Id, member2Id],
      coordinatorId: member1Id,
    });
    const id = res0.body.task.id;
    const res1 = await member1.post(`/api/tasks/${id}/subtasks`).send({ title: 'Scratch' });
    expect(res1.status).toBe(200);
    const scratchId = res1.body.subtask.id;

    const res2 = await member2.delete(`/api/subtasks/${scratchId}`);
    expect(res2.status).toBe(403);
    const res3 = await member3.delete(`/api/subtasks/${scratchId}`);
    expect(res3.status).toBe(403);

    const res4 = await member1.delete(`/api/subtasks/${scratchId}`);
    expect(res4.status).toBe(204);
    const detail = await taskDetail(id);
    expect(detail.subtasks).toHaveLength(0);

    const res5 = await lead.get(`/api/tasks/${id}/activity`);
    expect(res5.body.activity.some((a: { type: string }) => a.type === 'SUBTASK_DELETED')).toBe(true);

    // the creator deletes too
    const res6 = await lead.post(`/api/tasks/${id}/subtasks`).send({ title: 'Scratch 2' });
    expect(res6.status).toBe(200);
    const res7 = await lead.delete(`/api/subtasks/${res6.body.subtask.id}`);
    expect(res7.status).toBe(204);
  });

  it('two CONCURRENT accepts: exactly one 2xx, one 409, one activity row (conditional update)', async () => {
    const res0 = await lead.post('/api/tasks').send({
      title: 'Race to accept',
      departmentId: techDeptId,
      assigneeIds: [member2Id],
      coordinatorId: member2Id,
    });
    const id = res0.body.task.id;
    const res1 = await member2.post(`/api/tasks/${id}/subtasks`).send({ title: 'Contested', assigneeId: member2Id });
    expect(res1.status).toBe(200);
    const subId = res1.body.subtask.id;
    const res2 = await member2.post(`/api/subtasks/${subId}/submit`);
    expect(res2.status).toBe(200);

    const [a, b] = await Promise.all([
      lead.post(`/api/subtasks/${subId}/accept`),
      member2.post(`/api/subtasks/${subId}/accept`),
    ]);
    const statuses = [a.status, b.status].sort();
    expect(statuses).toEqual([200, 409]);
    expect(await prisma.subtask.findUniqueOrThrow({ where: { id: subId } })).toMatchObject({ status: 'ACCEPTED' });
    expect(await prisma.taskActivity.count({ where: { taskId: id, type: 'SUBTASK_ACCEPTED' } })).toBe(1);
  });

  it('reassigning a subtask onto a REJECTED member fails 403 and leaves the assignee untouched', async () => {
    // Pins the ACTIVE-assignee gate of PATCH /api/subtasks/:id. The RACE that gate's
    // conditional same-value UPDATE closes — a rejection committing between a re-read
    // and the write under READ COMMITTED, stranding the subtask on a just-REJECTED
    // member — is not unit-testable; taking the assignment row lock is what closes it
    // (same rationale as POST /tasks/:id/subtasks in tasks.ts).
    const res0 = await lead.post('/api/tasks').send({
      title: 'Rejected reassignment',
      departmentId: techDeptId,
      assigneeIds: [member1Id, member2Id],
      coordinatorId: member2Id,
      subtasks: [{ title: 'Survivor', assigneeId: member2Id }],
    });
    expect(res0.status).toBe(200);
    const id = res0.body.task.id;
    const sub = (res0.body.task.subtasks as Array<{ id: string; title: string }>).find((s) => s.title === 'Survivor');
    expect(sub).toBeDefined();

    // member1 (plain assignee, not the coordinator) rejects their own assignment
    const rej = await member1.post(`/api/tasks/${id}/reject`).send({ reason: 'Cannot take this on' });
    expect(rej.status).toBe(200);

    // the coordinator reassigns the subtask onto the now-REJECTED member → 403…
    const res = await member2.patch(`/api/subtasks/${sub!.id}`).send({ assigneeId: member1Id });
    expect(res.status).toBe(403);
    expect(res.body.error).toBe('Subtask assignee must be an active assignee of the parent task');
    // …and the subtask keeps its assignee (the whole PATCH rolled back)
    const after = await prisma.subtask.findUniqueOrThrow({ where: { id: sub!.id } });
    expect(after.assigneeId).toBe(member2Id);
  });

  it('rejects empty-string ids at the validation boundary (assigneeId/tagIds "")', async () => {
    // '' is falsy in JS: before the min(1) guards it skipped the ACTIVE-assignee gate's
    // truthiness check and the write hit an FK violation (500). Now a validation-level
    // 400 — and the subtask keeps its assignee.
    const res0 = await lead.post('/api/tasks').send({
      title: 'Empty id guard',
      departmentId: techDeptId,
      assigneeIds: [member1Id, member2Id],
      coordinatorId: member1Id,
    });
    expect(res0.status).toBe(200);
    const id = res0.body.task.id;
    const created = await member1.post(`/api/tasks/${id}/subtasks`).send({ title: 'Kept', assigneeId: member2Id });
    expect(created.status).toBe(200);
    const subId = created.body.subtask.id;

    const patch = await member1.patch(`/api/subtasks/${subId}`).send({ assigneeId: '' });
    expect(patch.status).toBe(400);
    expect(patch.body.error).toContain('Invalid user id');
    const after = await prisma.subtask.findUniqueOrThrow({ where: { id: subId } });
    expect(after.assigneeId).toBe(member2Id);

    // POST /:id/subtasks with '' assigneeId → 400, nothing created
    const post = await member1.post(`/api/tasks/${id}/subtasks`).send({ title: 'Bad', assigneeId: '' });
    expect(post.status).toBe(400);
    expect(post.body.error).toContain('Invalid user id');
    expect(await prisma.subtask.count({ where: { taskId: id } })).toBe(1);

    // tagIds items are ids too: '' previously failed as a clean in-tx 400 ('One or more
    // tags do not exist') — now rejected at the same validation boundary for consistency
    const tagged = await member1.post(`/api/tasks/${id}/subtasks`).send({ title: 'Bad tags', tagIds: [''] });
    expect(tagged.status).toBe(400);
    expect(tagged.body.error).toContain('Invalid tag id');
  });
});
