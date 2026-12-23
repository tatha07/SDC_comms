// Data-integrity regression tests (Phase 2+5): department immutability, transactional
// task creation (rollback on mid-tx failure), concurrency-safe transitions (exactly-once
// semantics under duplicate/concurrent requests), Idempotency-Key replay, and the
// task:deleted realtime event.
import { describe, it, expect, beforeAll, vi } from 'vitest';
import { prisma } from '../db';
import { resetDb, seedTestUsers, loginAgent } from './helpers';
import { setEmailMock } from '../services/email.service';
import { setRealtimeEmitters, pushToTask } from '../services/realtime.service';
import { SOCKET_EVENTS } from '../lib/constants';

type Agent = Awaited<ReturnType<typeof loginAgent>>;

describe('task data integrity (transactions + concurrency)', () => {
  let lead: Agent;
  let member1: Agent;
  let member3: Agent;
  let techDeptId = '';
  let designDeptId = '';
  let leadId = '';
  let member1Id = '';
  let member2Id = '';
  let member3Id = '';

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
    member3 = await loginAgent('member3@test.dev');
    const tech = await prisma.department.findUniqueOrThrow({ where: { slug: 'technical' } });
    const design = await prisma.department.findUniqueOrThrow({ where: { slug: 'design' } });
    techDeptId = tech.id;
    designDeptId = design.id;
  });

  // ---------------------------------------------------------------- department immutability
  it('PATCH /tasks/:id rejects a department change with 400 (cross-department corruption guard)', async () => {
    const res0 = await lead.post('/api/tasks').send({
      title: 'Immovable',
      departmentId: techDeptId,
      assigneeIds: [member1Id],
    });
    expect(res0.status).toBe(200);
    const id = res0.body.task.id;

    const res = await lead.patch(`/api/tasks/${id}`).send({ departmentId: designDeptId });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('Task department cannot be changed after creation');

    // the task (and its assignment) never left the original department
    const task = await prisma.task.findUniqueOrThrow({ where: { id }, select: { departmentId: true } });
    expect(task.departmentId).toBe(techDeptId);
  });

  it('PATCH /tasks/:id with the SAME departmentId is a tolerated no-op (edit still works)', async () => {
    const res0 = await lead.post('/api/tasks').send({
      title: 'Same dept',
      departmentId: techDeptId,
      assigneeIds: [member1Id],
    });
    const id = res0.body.task.id;
    const res = await lead.patch(`/api/tasks/${id}`).send({ departmentId: techDeptId, title: 'Same dept v2' });
    expect(res.status).toBe(200);
    expect(res.body.task.title).toBe('Same dept v2');
    expect(res.body.task.department.id).toBe(techDeptId);
  });

  // ---------------------------------------------------------------- transactional creation
  it('POST /tasks rolls back the WHOLE creation when a step fails mid-transaction', async () => {
    const before = {
      tasks: await prisma.task.count(),
      assignments: await prisma.taskAssignment.count(),
      activity: await prisma.taskActivity.count(),
      notifications: await prisma.notification.count(),
    };

    // tagIds are re-verified INSIDE the transaction (after the task row is written) —
    // a nonexistent tag id forces a mid-tx failure that must roll everything back.
    const res = await lead.post('/api/tasks').send({
      title: 'Doomed creation',
      departmentId: techDeptId,
      assigneeIds: [member1Id, member2Id],
      subtasks: [{ title: 'Doomed sub', assigneeId: member1Id }],
      tagIds: ['tag-that-does-not-exist'],
    });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('One or more tags do not exist');

    expect(await prisma.task.count()).toBe(before.tasks);
    expect(await prisma.taskAssignment.count()).toBe(before.assignments);
    expect(await prisma.taskActivity.count()).toBe(before.activity);
    expect(await prisma.notification.count()).toBe(before.notifications);
    expect(await prisma.task.count({ where: { title: 'Doomed creation' } })).toBe(0);
  });

  // ---------------------------------------------------------------- subtask creation tag validation
  it('POST /tasks/:id/subtasks rejects a nonexistent tag with 400 and rolls the whole creation back', async () => {
    const res0 = await lead.post('/api/tasks').send({
      title: 'Subtask tag guard task',
      departmentId: techDeptId,
      assigneeIds: [member1Id],
    });
    expect(res0.status).toBe(200);
    const taskId = res0.body.task.id;
    const subtasksBefore = await prisma.subtask.count();
    const activityBefore = await prisma.taskActivity.count();

    // Regression (code review P2): the tag pre-check was dropped in the transaction
    // refactor and a nonexistent tag surfaced as a P2003 FK violation → 500.
    const res = await lead.post(`/api/tasks/${taskId}/subtasks`).send({
      title: 'Doomed subtask',
      assigneeId: member1Id,
      tagIds: ['tag-that-does-not-exist'],
    });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('One or more tags do not exist');
    expect(await prisma.subtask.count()).toBe(subtasksBefore);
    expect(await prisma.taskActivity.count()).toBe(activityBefore);
  });

  // ---------------------------------------------------------------- idempotent creation
  it('Idempotency-Key: the same key returns the ORIGINAL task and never duplicates', async () => {
    const body = {
      title: 'Idempotent task',
      departmentId: techDeptId,
      assigneeIds: [member1Id],
    };
    const first = await lead.post('/api/tasks').set('Idempotency-Key', 'key-abc-123').send(body);
    expect(first.status).toBe(200);
    const second = await lead.post('/api/tasks').set('Idempotency-Key', 'key-abc-123').send(body);
    expect(second.status).toBe(200);
    expect(second.body.task.id).toBe(first.body.task.id);
    expect(await prisma.task.count({ where: { title: 'Idempotent task' } })).toBe(1);

    // the replayed body has the same shape as a fresh create (full TaskDetailDTO)
    expect(second.body.task.status).toBe('ASSIGNED');
    expect(second.body.task.assignments).toHaveLength(1);
    expect(second.body.task.isCreator).toBe(true);

    // different user, same key → independent receipt (per (key, userId))
    const other = await member3.post('/api/tasks').set('Idempotency-Key', 'key-abc-123').send(body);
    expect(other.status).toBe(403); // member cannot create at all — key path does not bypass auth
  });

  it('Idempotency-Key: two CONCURRENT creates with the same key converge on one task', async () => {
    const body = {
      title: 'Concurrent idempotent',
      departmentId: techDeptId,
      assigneeIds: [member2Id],
    };
    const [a, b] = await Promise.all([
      lead.post('/api/tasks').set('Idempotency-Key', 'race-key-1').send(body),
      lead.post('/api/tasks').set('Idempotency-Key', 'race-key-1').send(body),
    ]);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(a.body.task.id).toBe(b.body.task.id);
    expect(await prisma.task.count({ where: { title: 'Concurrent idempotent' } })).toBe(1);
    expect(await prisma.taskCreationKey.count({ where: { key: 'race-key-1' } })).toBe(1);
  });

  it('Idempotency-Key: invalid keys are rejected with 400; no header → unchanged behavior', async () => {
    const empty = await lead.post('/api/tasks').set('Idempotency-Key', '').send({
      title: 'X', departmentId: techDeptId, assigneeIds: [member1Id],
    });
    expect(empty.status).toBe(400);
    const tooLong = await lead.post('/api/tasks').set('Idempotency-Key', 'k'.repeat(201)).send({
      title: 'X', departmentId: techDeptId, assigneeIds: [member1Id],
    });
    expect(tooLong.status).toBe(400);
    expect(await prisma.task.count({ where: { title: 'X' } })).toBe(0);
  });

  it('stale idempotency receipts (older than 24h) are lazily garbage-collected', async () => {
    const res = await lead.post('/api/tasks').set('Idempotency-Key', 'stale-key').send({
      title: 'Stale receipt task', departmentId: techDeptId, assigneeIds: [member1Id],
    });
    expect(res.status).toBe(200);
    // age the receipt past the TTL, then hit the idempotent path again — the GC sweep
    // removes the stale row BEFORE the replay lookup finds nothing.
    await prisma.taskCreationKey.update({
      where: { key_userId: { key: 'stale-key', userId: leadId } },
      data: { createdAt: new Date(Date.now() - 25 * 60 * 60 * 1000) },
    });
    const fresh = await lead.post('/api/tasks').set('Idempotency-Key', 'another-key').send({
      title: 'Triggers GC', departmentId: techDeptId, assigneeIds: [member1Id],
    });
    expect(fresh.status).toBe(200);
    expect(await prisma.taskCreationKey.count({ where: { key: 'stale-key' } })).toBe(0);
  });

  // ---------------------------------------------------------------- concurrency-safe transitions
  it('two CONCURRENT approves: exactly one 2xx, one 409, one APPROVED activity, one notification set', async () => {
    const res0 = await lead.post('/api/tasks').send({
      title: 'Race to approve',
      departmentId: techDeptId,
      assigneeIds: [member1Id],
    });
    const id = res0.body.task.id;
    const sub = await member1.post(`/api/tasks/${id}/submit-assignment`);
    expect(sub.status).toBe(200);
    expect(sub.body.task.status).toBe('UNDER_REVIEW');

    const [a, b] = await Promise.all([
      lead.post(`/api/tasks/${id}/approve`),
      lead.post(`/api/tasks/${id}/approve`),
    ]);
    const statuses = [a.status, b.status].sort();
    expect(statuses).toEqual([200, 409]);

    // exactly one transition's side effects survived
    expect(await prisma.taskActivity.count({ where: { taskId: id, type: 'APPROVED' } })).toBe(1);
    expect(await prisma.notification.count({ where: { taskId: id, type: 'TASK_APPROVED' } })).toBe(1);
    expect(await prisma.task.findUniqueOrThrow({ where: { id } })).toMatchObject({ status: 'COMPLETED' });
  });

  it('duplicate approve AFTER completion is an idempotent 409 with no double effects', async () => {
    const res0 = await lead.post('/api/tasks').send({
      title: 'Already approved',
      departmentId: techDeptId,
      assigneeIds: [member3Id],
    });
    const id = res0.body.task.id;
    await member3.post(`/api/tasks/${id}/submit-assignment`);
    const first = await lead.post(`/api/tasks/${id}/approve`);
    expect(first.status).toBe(200);

    const second = await lead.post(`/api/tasks/${id}/approve`);
    expect(second.status).toBe(409);
    expect(second.body.error).toBe('Only tasks under review can be approved');
    expect(await prisma.taskActivity.count({ where: { taskId: id, type: 'APPROVED' } })).toBe(1);
    expect(await prisma.notification.count({ where: { taskId: id, type: 'TASK_APPROVED' } })).toBe(1);
  });

  it('two CONCURRENT submit-assignment calls: exactly one 2xx, one 409, one activity row', async () => {
    const res0 = await lead.post('/api/tasks').send({
      title: 'Race to submit',
      departmentId: techDeptId,
      assigneeIds: [member1Id, member2Id], // member2 stays ACTIVE → no auto-review
    });
    const id = res0.body.task.id;

    const [a, b] = await Promise.all([
      member1.post(`/api/tasks/${id}/submit-assignment`),
      member1.post(`/api/tasks/${id}/submit-assignment`),
    ]);
    const statuses = [a.status, b.status].sort();
    expect(statuses).toEqual([200, 409]);

    expect(await prisma.taskActivity.count({ where: { taskId: id, type: 'SUBMITTED' } })).toBe(1);
    // the winner moved the task to IN_PROGRESS exactly once
    expect(await prisma.taskActivity.count({ where: { taskId: id, type: 'STARTED' } })).toBe(1);
    expect(await prisma.task.findUniqueOrThrow({ where: { id } })).toMatchObject({ status: 'IN_PROGRESS' });
    // no review notification — member2 has not submitted
    expect(await prisma.notification.count({ where: { taskId: id, type: 'TASK_SUBMITTED_FOR_REVIEW' } })).toBe(0);
  });

  it('two CONCURRENT assignee adds of the same user: one 200, one 409, exactly one row', async () => {
    const res0 = await lead.post('/api/tasks').send({
      title: 'Race to assign',
      departmentId: techDeptId,
      assigneeIds: [member1Id],
    });
    const id = res0.body.task.id;
    const [a, b] = await Promise.all([
      lead.post(`/api/tasks/${id}/assignees`).send({ userIds: [member2Id] }),
      lead.post(`/api/tasks/${id}/assignees`).send({ userIds: [member2Id] }),
    ]);
    const statuses = [a.status, b.status].sort();
    expect(statuses).toEqual([200, 409]);
    expect(await prisma.taskAssignment.count({ where: { taskId: id, userId: member2Id } })).toBe(1);
    expect(await prisma.taskActivity.count({ where: { taskId: id, type: 'ASSIGNED' } })).toBe(1);
  });

  // ---------------------------------------------------------------- realtime delete event
  it('DELETE /tasks/:id emits task:deleted to the task room after the purge commits', async () => {
    const toTask = vi.fn();
    setRealtimeEmitters(vi.fn(), toTask);
    try {
      const res0 = await lead.post('/api/tasks').send({
        title: 'Vanishing',
        departmentId: techDeptId,
        assigneeIds: [member1Id],
      });
      const id = res0.body.task.id;
      expect(await prisma.notification.count({ where: { taskId: id } })).toBeGreaterThanOrEqual(1);

      const res = await lead.delete(`/api/tasks/${id}`);
      expect(res.status).toBe(204);
      expect(await prisma.notification.count({ where: { taskId: id } })).toBe(0);

      expect(toTask).toHaveBeenCalledWith(id, SOCKET_EVENTS.TASK_DELETED, { taskId: id });
    } finally {
      // restore no-op emitters so later suites/files are unaffected
      setRealtimeEmitters(() => {}, () => {});
      void pushToTask; // keep the import meaningful for the finally-restore pattern
    }
  });
});
