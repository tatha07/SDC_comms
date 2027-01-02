// Full task lifecycle + auto-review rules (docs/CONTRACT.md state machine).
import { describe, it, expect, beforeAll } from 'vitest';
import { prisma } from '../db';
import { resetDb, seedTestUsers, loginAgent, request, app } from './helpers';
import { setEmailMock, emailLog } from '../services/email.service';

type Agent = Awaited<ReturnType<typeof loginAgent>>;

describe('task workflow (end-to-end)', () => {
  let lead: Agent;
  let member1: Agent;
  let member2: Agent;
  let member3: Agent;
  let techDeptId = '';
  let leadId = '';
  let member1Id = '';
  let member2Id = '';
  let member3Id = '';
  let websiteTaskId = '';
  let soloTaskId = '';
  let emailBaseline = 0;

  beforeAll(async () => {
    await resetDb();
    setEmailMock();
    emailBaseline = emailLog().length;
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

  it('creates a group task with assignees, coordinator and inline subtasks', async () => {
    const res = await lead.post('/api/tasks').send({
      title: 'Build club website',
      description: 'Ship the new marketing site',
      departmentId: techDeptId,
      deadline: new Date(Date.now() + 7 * 86400000).toISOString(),
      assigneeIds: [member1Id, member2Id],
      coordinatorId: member1Id,
      subtasks: [
        { title: 'Hero section', assigneeId: member1Id },
        { title: 'Pricing copy', assigneeId: member2Id },
      ],
    });
    expect(res.status).toBe(200);
    websiteTaskId = res.body.task.id;
    const task = res.body.task;
    expect(task.status).toBe('ASSIGNED');
    expect(task.department.id).toBe(techDeptId);
    expect(task.creatorName).toBe('Lata Lead');
    expect(task.coordinatorName).toBe('Meera Member');
    expect(task.assignees.map((a: { name: string }) => a.name).sort()).toEqual(['Manoj Member', 'Meera Member']);
    expect(task.subtasks).toHaveLength(2);
    expect(task.subtasks.every((s: { status: string }) => s.status === 'ASSIGNED')).toBe(true);
    expect(task.isCreator).toBe(true);
    expect(task.isCoordinator).toBe(false);
    expect(task.myAssignment).toBeNull();

    // both assignees got an in-app notification and exactly one email each
    const assigned = await prisma.notification.findMany({ where: { taskId: websiteTaskId, type: 'TASK_ASSIGNED' } });
    expect(assigned).toHaveLength(2);
    expect(assigned.every((n: { title: string }) => n.title === 'New task assigned: Build club website')).toBe(true);
    expect(emailLog().length).toBe(emailBaseline + 2);
    expect(emailLog().slice(emailBaseline).map((e) => e.to).sort()).toEqual(['member1@test.dev', 'member2@test.dev']);
  });

  it('walks the full review lifecycle: subtasks → accept → review → approve', async () => {
    let res = await lead.get(`/api/tasks/${websiteTaskId}`);
    expect(res.status).toBe(200);
    const detail = res.body.task;
    const hero = detail.subtasks.find((s: { title: string }) => s.title === 'Hero section');
    const copy = detail.subtasks.find((s: { title: string }) => s.title === 'Pricing copy');
    expect(hero).toBeDefined();
    expect(copy).toBeDefined();
    const heroId = hero.id as string;
    const copyId = copy.id as string;

    // a non-assignee cannot submit someone else's subtask
    res = await member2.post(`/api/subtasks/${heroId}/submit`);
    expect(res.status).toBe(403);

    // member1 submits their subtask → the parent auto-moves to IN_PROGRESS
    res = await member1.post(`/api/subtasks/${heroId}/submit`);
    expect(res.status).toBe(200);
    expect(res.body.subtask.status).toBe('SUBMITTED');
    res = await lead.get(`/api/tasks/${websiteTaskId}`);
    expect(res.body.task.status).toBe('IN_PROGRESS');

    res = await member2.post(`/api/subtasks/${copyId}/submit`);
    expect(res.status).toBe(200);
    expect(res.body.subtask.status).toBe('SUBMITTED');

    // a random member cannot accept
    res = await member3.post(`/api/subtasks/${heroId}/accept`);
    expect(res.status).toBe(403);

    // the coordinator accepts both
    res = await member1.post(`/api/subtasks/${heroId}/accept`);
    expect(res.status).toBe(200);
    expect(res.body.subtask.status).toBe('ACCEPTED');
    res = await member1.post(`/api/subtasks/${copyId}/accept`);
    expect(res.status).toBe(200);

    // only the coordinator can submit the parent for review
    res = await member2.post(`/api/tasks/${websiteTaskId}/submit`);
    expect(res.status).toBe(403);
    res = await member1.post(`/api/tasks/${websiteTaskId}/submit`);
    expect(res.status).toBe(200);
    expect(res.body.task.status).toBe('UNDER_REVIEW');

    const reviewNotifs = await prisma.notification.findMany({
      where: { taskId: websiteTaskId, type: 'TASK_SUBMITTED_FOR_REVIEW', userId: leadId },
    });
    expect(reviewNotifs.length).toBeGreaterThanOrEqual(1);

    const emailsBefore = emailLog().length;
    res = await lead.post(`/api/tasks/${websiteTaskId}/approve`);
    expect(res.status).toBe(200);
    expect(res.body.task.status).toBe('COMPLETED');

    const approved = await prisma.notification.findMany({ where: { taskId: websiteTaskId, type: 'TASK_APPROVED' } });
    expect(approved.map((n: { userId: string }) => n.userId).sort()).toEqual([member1Id, member2Id].sort());

    // submit/approve never email
    expect(emailLog().length).toBe(emailsBefore);

    res = await lead.get(`/api/tasks/${websiteTaskId}/activity`);
    expect(res.status).toBe(200);
    expect(res.body.activity.length).toBeGreaterThanOrEqual(8);
    const types: string[] = res.body.activity.map((a: { type: string }) => a.type);
    for (const t of ['CREATED', 'SUBTASK_SUBMITTED', 'SUBTASK_ACCEPTED', 'STARTED', 'SUBMITTED_FOR_REVIEW', 'APPROVED']) {
      expect(types).toContain(t);
    }
    expect(types.filter((t) => t === 'SUBTASK_SUBMITTED')).toHaveLength(2);
    const approvedRow = res.body.activity.find((a: { type: string }) => a.type === 'APPROVED');
    expect(approvedRow.actorName).toBe('Lata Lead');
  });

  it('auto-review: a single-member task without subtasks goes UNDER_REVIEW on submit', async () => {
    const emailsBeforeCreate = emailLog().length;
    let res = await lead.post('/api/tasks').send({
      title: 'One-person deed',
      departmentId: techDeptId,
      assigneeIds: [member3Id],
    });
    expect(res.status).toBe(200);
    soloTaskId = res.body.task.id;
    expect(emailLog().length).toBe(emailsBeforeCreate + 1); // one assignment email

    res = await member3.post(`/api/tasks/${soloTaskId}/submit-assignment`);
    expect(res.status).toBe(200);
    expect(res.body.task.status).toBe('UNDER_REVIEW'); // auto-review fired
    expect(res.body.task.myAssignment.status).toBe('SUBMITTED');

    // no email for the submission itself
    expect(emailLog().length).toBe(emailsBeforeCreate + 1);

    const notifs = await prisma.notification.findMany({
      where: { taskId: soloTaskId, type: 'TASK_SUBMITTED_FOR_REVIEW', userId: leadId },
    });
    expect(notifs.length).toBeGreaterThanOrEqual(1);

    res = await lead.post(`/api/tasks/${soloTaskId}/approve`);
    expect(res.status).toBe(200);
    expect(res.body.task.status).toBe('COMPLETED');
    expect(emailLog().length).toBe(emailsBeforeCreate + 1); // still only the assignment email
  });

  it('creator requests changes; the member reworks and resubmits; then approval', async () => {
    let res = await lead.post('/api/tasks').send({
      title: 'Rework cycle',
      departmentId: techDeptId,
      assigneeIds: [member2Id],
    });
    expect(res.status).toBe(200);
    const reworkId = res.body.task.id;

    res = await member2.post(`/api/tasks/${reworkId}/submit-assignment`);
    expect(res.status).toBe(200);
    expect(res.body.task.status).toBe('UNDER_REVIEW');

    // not the creator → 403
    res = await member2.post(`/api/tasks/${reworkId}/request-changes`).send({ note: 'Please fix the header' });
    expect(res.status).toBe(403);

    res = await lead.post(`/api/tasks/${reworkId}/request-changes`).send({ note: 'Please fix the header' });
    expect(res.status).toBe(200);
    expect(res.body.task.status).toBe('CHANGES_REQUESTED');

    const changesNotifs = await prisma.notification.findMany({
      where: { taskId: reworkId, type: 'TASK_CHANGES_REQUESTED', userId: member2Id },
    });
    expect(changesNotifs).toHaveLength(1);
    expect(changesNotifs[0].body).toContain('Please fix the header');

    // the member's assignment is ACTIVE again → rework + resubmit re-enters review
    res = await member2.post(`/api/tasks/${reworkId}/submit-assignment`);
    expect(res.status).toBe(200);
    expect(res.body.task.status).toBe('UNDER_REVIEW');

    res = await lead.post(`/api/tasks/${reworkId}/approve`);
    expect(res.status).toBe(200);
    expect(res.body.task.status).toBe('COMPLETED');
  });

  it('one member rejects; the other assignment continues; auto-review on the remainder', async () => {
    let res = await lead.post('/api/tasks').send({
      title: 'Handoff',
      departmentId: techDeptId,
      assigneeIds: [member1Id, member2Id],
    });
    expect(res.status).toBe(200);
    const handoffId = res.body.task.id;

    // not assigned → 403
    res = await member3.post(`/api/tasks/${handoffId}/reject`).send({ reason: 'not mine at all' });
    expect(res.status).toBe(403);

    res = await member1.post(`/api/tasks/${handoffId}/submit-assignment`);
    expect(res.status).toBe(200);
    res = await lead.get(`/api/tasks/${handoffId}`);
    expect(res.body.task.status).toBe('IN_PROGRESS'); // member2 is still ACTIVE

    res = await member2.post(`/api/tasks/${handoffId}/reject`).send({ reason: 'Too much on my plate' });
    expect(res.status).toBe(200);
    // the remaining (submitted) assignment triggers auto-review
    expect(res.body.task.status).toBe('UNDER_REVIEW');

    const assignments = res.body.task.assignments;
    const m1a = assignments.find((a: { user: { id: string } }) => a.user.id === member1Id);
    const m2a = assignments.find((a: { user: { id: string } }) => a.user.id === member2Id);
    expect(m1a.status).toBe('SUBMITTED');
    expect(m2a.status).toBe('REJECTED');
    expect(m2a.rejectionReason).toBe('Too much on my plate');
    expect(m2a.rejectedAt).not.toBeNull();

    const rejectedNotifs = await prisma.notification.findMany({
      where: { taskId: handoffId, type: 'ASSIGNMENT_REJECTED', userId: leadId },
    });
    expect(rejectedNotifs).toHaveLength(1);

    res = await lead.get(`/api/tasks/${handoffId}/activity`);
    const rejectedRow = res.body.activity.find((a: { type: string }) => a.type === 'REJECTED');
    expect(rejectedRow).toBeDefined();
    expect(rejectedRow.actorName).toBe('Manoj Member');
    expect(rejectedRow.detail).toContain('Too much on my plate');
  });

  it('creator edits the task; activity is logged; read state upserts', async () => {
    let res = await lead.post('/api/tasks').send({
      title: 'Editable',
      departmentId: techDeptId,
      assigneeIds: [member1Id],
      deadline: new Date(Date.now() + 5 * 86400000).toISOString(),
    });
    expect(res.status).toBe(200);
    const editableId = res.body.task.id;

    res = await lead.patch(`/api/tasks/${editableId}`).send({ title: 'Editable v2', deadline: null });
    expect(res.status).toBe(200);
    expect(res.body.task.title).toBe('Editable v2');
    expect(res.body.task.deadline).toBeNull();

    res = await lead.get(`/api/tasks/${editableId}/activity`);
    const updatedRow = res.body.activity.find((a: { type: string }) => a.type === 'UPDATED');
    expect(updatedRow).toBeDefined();

    res = await member1.post(`/api/tasks/${editableId}/read`);
    expect(res.status).toBe(204);
    const readState = await prisma.taskReadState.findUnique({
      where: { taskId_userId: { taskId: editableId, userId: member1Id } },
    });
    expect(readState).not.toBeNull();
  });

  it('creator adds/removes assignees and manages the coordinator', async () => {
    let res = await lead.post('/api/tasks').send({
      title: 'Roster',
      departmentId: techDeptId,
      deadline: new Date(Date.now() + 3 * 86400000).toISOString(),
      assigneeIds: [member1Id],
    });
    expect(res.status).toBe(200);
    const rosterId = res.body.task.id;

    const emailsBefore = emailLog().length;
    res = await lead.post(`/api/tasks/${rosterId}/assignees`).send({ userIds: [member2Id] });
    expect(res.status).toBe(200);
    expect(res.body.task.assignees).toHaveLength(2);
    expect(emailLog().length).toBe(emailsBefore + 1); // email only for the NEW assignee
    const assignedNotifs = await prisma.notification.findMany({
      where: { taskId: rosterId, type: 'TASK_ASSIGNED', userId: member2Id },
    });
    expect(assignedNotifs).toHaveLength(1);

    // duplicate add → 409
    res = await lead.post(`/api/tasks/${rosterId}/assignees`).send({ userIds: [member2Id] });
    expect(res.status).toBe(409);

    res = await lead.put(`/api/tasks/${rosterId}/coordinator`).send({ coordinatorId: member2Id });
    expect(res.status).toBe(200);
    expect(res.body.task.coordinatorName).toBe('Manoj Member');

    // empty string is NOT a user id: 400 at the validation boundary — and it must NOT
    // silently abolish the coordinator (before the min(1) guard, '' was falsy, hit the
    // `if (input.coordinatorId)` else-branch and CLEARED it; only explicit null may)
    res = await lead.put(`/api/tasks/${rosterId}/coordinator`).send({ coordinatorId: '' });
    expect(res.status).toBe(400);
    expect(res.body.error).toContain('Invalid user id');
    const kept = await prisma.task.findUniqueOrThrow({ where: { id: rosterId }, select: { coordinatorId: true } });
    expect(kept.coordinatorId).toBe(member2Id);

    // cannot remove the coordinator before clearing it
    res = await lead.delete(`/api/tasks/${rosterId}/assignees/${member2Id}`);
    expect(res.status).toBe(409);

    res = await lead.put(`/api/tasks/${rosterId}/coordinator`).send({ coordinatorId: null });
    expect(res.status).toBe(200);
    expect(res.body.task.coordinatorName).toBeNull();

    res = await lead.delete(`/api/tasks/${rosterId}/assignees/${member2Id}`);
    expect(res.status).toBe(200);
    expect(res.body.task.assignees.map((a: { id: string }) => a.id)).toEqual([member1Id]);

    res = await lead.get(`/api/tasks/${rosterId}/activity`);
    const types: string[] = res.body.activity.map((a: { type: string }) => a.type);
    for (const t of ['ASSIGNED', 'COORDINATOR_SET', 'COORDINATOR_REVOKED', 'ASSIGNMENT_REMOVED']) {
      expect(types).toContain(t);
    }
  });

  it('rejects empty-string ids in task bodies at the validation boundary', async () => {
    // '' is falsy in JS: before the min(1) guards these either silently mis-executed
    // (coordinatorId '' was treated as "no coordinator"), degraded to a misleading
    // downstream 400/404, or reached the DB as an FK violation (500). All must now
    // fail validation with a 400 — before any write.
    const base = { title: 'Empty id probe', departmentId: techDeptId, assigneeIds: [member1Id] };
    let res = await lead.post('/api/tasks').send({ ...base, coordinatorId: '' });
    expect(res.status).toBe(400);
    expect(res.body.error).toContain('Invalid user id');
    res = await lead.post('/api/tasks').send({ ...base, projectId: '' });
    expect(res.status).toBe(400);
    expect(res.body.error).toContain('Invalid project id');
    res = await lead.post('/api/tasks').send({ ...base, subtasks: [{ title: 'S', assigneeId: '' }] });
    expect(res.status).toBe(400);
    res = await lead.post('/api/tasks').send({ ...base, assigneeIds: [''] });
    expect(res.status).toBe(400);
    res = await lead.post('/api/tasks').send({ ...base, tagIds: [''] });
    expect(res.status).toBe(400);
    // nothing was created — validation runs before any write
    expect(await prisma.task.count({ where: { title: 'Empty id probe' } })).toBe(0);

    // PATCH variants: '' departmentId previously fell into the immutability guard's
    // MISLEADING "cannot be changed" 400; '' projectId 404'd on a nonexistent lookup
    const editable = await lead
      .post('/api/tasks')
      .send({ title: 'Patch id probe', departmentId: techDeptId, assigneeIds: [member1Id] });
    expect(editable.status).toBe(200);
    const probeId = editable.body.task.id;
    res = await lead.patch(`/api/tasks/${probeId}`).send({ departmentId: '' });
    expect(res.status).toBe(400);
    expect(res.body.error).toContain('Invalid department id');
    res = await lead.patch(`/api/tasks/${probeId}`).send({ projectId: '' });
    expect(res.status).toBe(400);
    expect(res.body.error).toContain('Invalid project id');
    res = await lead.patch(`/api/tasks/${probeId}`).send({ tagIds: [''] });
    expect(res.status).toBe(400);
    expect(res.body.error).toContain('Invalid tag id');

    // POST /:id/assignees with an empty-string user id
    res = await lead.post(`/api/tasks/${probeId}/assignees`).send({ userIds: [''] });
    expect(res.status).toBe(400);
    expect(res.body.error).toContain('Invalid user id');
  });

  it('lists and filters tasks', async () => {
    let res = await member1.get('/api/tasks');
    expect(res.status).toBe(200);
    expect(res.body.tasks.length).toBeGreaterThanOrEqual(5);

    res = await member1.get('/api/tasks?mine=1');
    expect(res.body.tasks.length).toBeGreaterThanOrEqual(2);
    for (const t of res.body.tasks) {
      expect(t.assignees.some((a: { id: string }) => a.id === member1Id)).toBe(true);
    }

    res = await lead.get(`/api/tasks?departmentId=${techDeptId}&status=COMPLETED`);
    expect(res.body.tasks.length).toBeGreaterThanOrEqual(3);
    for (const t of res.body.tasks) {
      expect(t.department.id).toBe(techDeptId);
      expect(t.status).toBe('COMPLETED');
    }

    res = await lead.get('/api/tasks?q=website');
    expect(res.body.tasks).toHaveLength(1);
    expect(res.body.tasks[0].id).toBe(websiteTaskId);

    res = await lead.get(`/api/tasks?assigneeId=${member3Id}`);
    expect(res.body.tasks).toHaveLength(1);
    expect(res.body.tasks[0].id).toBe(soloTaskId);

    // default ordering is updatedAt desc
    res = await lead.get('/api/tasks');
    const updatedAts: string[] = res.body.tasks.map((t: { updatedAt: string }) => t.updatedAt);
    expect([...updatedAts].sort().reverse()).toEqual(updatedAts);
  });

  it('title search is case-insensitive on both providers', async () => {
    // Regression guard for the SQLite/PostgreSQL divergence: SQLite LIKE is already
    // ASCII-case-insensitive, but PostgreSQL LIKE (what Prisma generates for a plain
    // `contains`) is case-SENSITIVE — these queries pass on the local SQLite suite and
    // would silently find nothing in the PostgreSQL CI job without the
    // `mode: 'insensitive'` (ILIKE) branch in GET /api/tasks.
    const res0 = await lead.post('/api/tasks').send({
      title: 'Q1 Website Redesign',
      departmentId: techDeptId,
      assigneeIds: [member1Id],
    });
    expect(res0.status).toBe(200);
    const mixedId = res0.body.task.id;

    let res = await lead.get('/api/tasks?q=website redesign');
    expect(res.status).toBe(200);
    expect(res.body.tasks.map((t: { id: string }) => t.id)).toContain(mixedId);

    res = await lead.get('/api/tasks?q=WEBSITE');
    expect(res.status).toBe(200);
    expect(res.body.tasks.map((t: { id: string }) => t.id)).toContain(mixedId);
  });

  it('serves role-adaptive dashboards', async () => {
    let res = await lead.get('/api/dashboard');
    expect(res.status).toBe(200);
    expect(res.body.kind).toBe('department');
    expect(res.body.scope.department.id).toBe(techDeptId);
    expect(res.body.stats.total).toBeGreaterThanOrEqual(6);
    expect(res.body.stats.completed).toBeGreaterThanOrEqual(3);
    expect(res.body.stats.underReview).toBeGreaterThanOrEqual(1);
    expect(res.body.stats.rejectedAssignments).toBeGreaterThanOrEqual(1);
    // departmentProgress spans ALL departments — leads supervise every club project
    expect(res.body.departmentProgress).toHaveLength(2);
    const techProgress = res.body.departmentProgress.find(
      (d: { department: { id: string }; total: number }) => d.department.id === techDeptId,
    );
    expect(techProgress).toBeDefined();
    expect(techProgress.total).toBeGreaterThanOrEqual(6);
    expect(res.body.recentActivity.length).toBeGreaterThan(0);
    expect(res.body.recentActivity.length).toBeLessThanOrEqual(12);
    expect(res.body.upcomingDeadlines.length).toBeGreaterThanOrEqual(1);
    expect(res.body.pendingApprovals.length).toBeGreaterThanOrEqual(1);

    res = await member3.get('/api/dashboard');
    expect(res.status).toBe(200);
    expect(res.body.kind).toBe('member');
    expect(res.body.assignedTasks).toHaveLength(0);
    expect(res.body.completedTasks).toHaveLength(1);
    expect(res.body.completedTasks[0].id).toBe(soloTaskId);
    expect(Array.isArray(res.body.inHand)).toBe(true);

    res = await member1.get('/api/dashboard');
    expect(res.body.kind).toBe('member');
    expect(res.body.assignedTasks.length).toBeGreaterThanOrEqual(3);
    expect(res.body.completedTasks.length).toBeGreaterThanOrEqual(1);
    expect(Array.isArray(res.body.inHand)).toBe(true);
  });

  it('rejects unauthenticated access with 401', async () => {
    const res = await request(app).get('/api/tasks');
    expect(res.status).toBe(401);
  });
});
