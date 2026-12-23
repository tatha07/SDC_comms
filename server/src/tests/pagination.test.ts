// Optional pagination (limit/offset) on GET /api/tasks, GET /api/tasks/:id/activity and
// GET /api/tasks/:id/messages: respected when present, byte-identical when absent,
// 400 on invalid values. Frontend compatibility is pinned by the absent-params cases.
import { describe, it, expect, beforeAll } from 'vitest';
import { prisma } from '../db';
import { resetDb, seedTestUsers, loginAgent } from './helpers';
import { setEmailMock } from '../services/email.service';

type Agent = Awaited<ReturnType<typeof loginAgent>>;

describe('optional pagination (limit/offset)', () => {
  let lead: Agent;
  let member1: Agent;
  let techDeptId = '';
  let member1Id = '';
  const taskIds: string[] = [];

  beforeAll(async () => {
    await resetDb();
    setEmailMock();
    const ids = await seedTestUsers();
    member1Id = ids['member1@test.dev'];
    lead = await loginAgent('lead@test.dev');
    member1 = await loginAgent('member1@test.dev');
    const tech = await prisma.department.findUniqueOrThrow({ where: { slug: 'technical' } });
    techDeptId = tech.id;

    // three tasks, createdAt/updatedAt pinned ascending so ordering is deterministic
    for (let i = 0; i < 3; i += 1) {
      const res = await lead.post('/api/tasks').send({
        title: `Page task ${i}`,
        departmentId: techDeptId,
        assigneeIds: [member1Id],
      });
      expect(res.status).toBe(200);
      taskIds.push(res.body.task.id as string);
    }
    // updatedAt desc => newest first => [Page task 2, Page task 1, Page task 0]
  });

  it('GET /api/tasks without params still returns everything (frontend untouched)', async () => {
    const res = await lead.get('/api/tasks');
    expect(res.status).toBe(200);
    expect(res.body.tasks).toHaveLength(3);
    expect(res.body.tasks.map((t: { title: string }) => t.title)).toEqual([
      'Page task 2', 'Page task 1', 'Page task 0',
    ]);
  });

  it('GET /api/tasks honors limit and offset (updatedAt desc order)', async () => {
    const limited = await lead.get('/api/tasks?limit=2');
    expect(limited.status).toBe(200);
    expect(limited.body.tasks.map((t: { title: string }) => t.title)).toEqual(['Page task 2', 'Page task 1']);

    const paged = await lead.get('/api/tasks?limit=1&offset=1');
    expect(paged.status).toBe(200);
    expect(paged.body.tasks.map((t: { title: string }) => t.title)).toEqual(['Page task 1']);

    const tail = await lead.get('/api/tasks?limit=5&offset=2');
    expect(tail.status).toBe(200);
    expect(tail.body.tasks.map((t: { title: string }) => t.title)).toEqual(['Page task 0']);

    // offset alone still applies (limit absent → to the end)
    const offsetOnly = await lead.get('/api/tasks?offset=2');
    expect(offsetOnly.body.tasks.map((t: { title: string }) => t.title)).toEqual(['Page task 0']);
  });

  it('GET /api/tasks rejects invalid pagination with 400', async () => {
    for (const bad of ['?limit=abc', '?limit=0', '?limit=201', '?limit=-1', '?limit=2.5', '?offset=xyz', '?offset=-3']) {
      const res = await lead.get(`/api/tasks${bad}`);
      expect(res.status, bad).toBe(400);
    }
  });

  it('GET /api/tasks/:id/activity honors limit/offset (newest first) and 400s on garbage', async () => {
    const id = taskIds[0];
    // CREATED (from create) + UPDATED (from patches)
    await lead.patch(`/api/tasks/${id}`).send({ title: 'Page task 0 v2' });
    await lead.patch(`/api/tasks/${id}`).send({ description: 'updated again' });

    const all = await lead.get(`/api/tasks/${id}/activity`);
    expect(all.status).toBe(200);
    expect(all.body.activity.length).toBe(3); // UPDATED, UPDATED, CREATED (newest first)

    const limited = await lead.get(`/api/tasks/${id}/activity?limit=1`);
    expect(limited.body.activity).toHaveLength(1);
    expect(limited.body.activity[0].type).toBe('UPDATED');

    const second = await lead.get(`/api/tasks/${id}/activity?limit=1&offset=1`);
    expect(second.body.activity[0].type).toBe('UPDATED');

    const oldest = await lead.get(`/api/tasks/${id}/activity?limit=1&offset=2`);
    expect(oldest.body.activity[0].type).toBe('CREATED');

    const bad = await lead.get(`/api/tasks/${id}/activity?limit=nope`);
    expect(bad.status).toBe(400);
  });

  it('GET /api/tasks/:id/messages honors limit/offset (oldest first) and 400s on garbage', async () => {
    const id = taskIds[1];
    for (let i = 0; i < 5; i += 1) {
      const res = await member1.post(`/api/tasks/${id}/messages`).send({ body: `msg ${i}` });
      expect(res.status).toBe(200);
    }

    const all = await member1.get(`/api/tasks/${id}/messages`);
    expect(all.status).toBe(200);
    expect(all.body.messages.map((m: { body: string }) => m.body)).toEqual([
      'msg 0', 'msg 1', 'msg 2', 'msg 3', 'msg 4',
    ]);

    const head = await member1.get(`/api/tasks/${id}/messages?limit=2`);
    expect(head.body.messages.map((m: { body: string }) => m.body)).toEqual(['msg 0', 'msg 1']);

    const tail = await member1.get(`/api/tasks/${id}/messages?limit=2&offset=3`);
    expect(tail.body.messages.map((m: { body: string }) => m.body)).toEqual(['msg 3', 'msg 4']);

    const bad = await member1.get(`/api/tasks/${id}/messages?offset=-1`);
    expect(bad.status).toBe(400);
  });
});
