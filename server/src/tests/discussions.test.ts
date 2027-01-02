import { describe, it, expect, beforeAll } from 'vitest';
import { app, request, resetDb, seedTestUsers, loginAgent } from './helpers';
import { prisma } from '../db';

const TASK_TITLE = 'Build the members API';

describe('task discussions', () => {
  let ids: Record<string, string>;
  let technicalId: string;
  let taskId: string;
  let unreadTaskId: string;

  const id = (email: string): string => ids[email];

  async function createTask(title: string, assigneeIds: string[]): Promise<string> {
    const task = await prisma.task.create({
      data: { title, description: '', departmentId: technicalId, createdById: id('lead@test.dev') },
    });
    for (const userId of assigneeIds) {
      await prisma.taskAssignment.create({ data: { taskId: task.id, userId } });
    }
    return task.id;
  }

  function countNotifs(userId: string, type: string, forTaskId?: string): Promise<number> {
    return prisma.notification.count({
      where: { userId, type, ...(forTaskId ? { taskId: forTaskId } : {}) },
    });
  }

  beforeAll(async () => {
    await resetDb();
    ids = await seedTestUsers();
    const technical = await prisma.department.findUniqueOrThrow({ where: { slug: 'technical' } });
    technicalId = technical.id;

    taskId = await createTask(TASK_TITLE, [id('member1@test.dev'), id('member2@test.dev')]);
    unreadTaskId = await createTask('Draft the handbook', [id('member1@test.dev'), id('member2@test.dev')]);

    // deterministic ordering fixtures (createdAt pinned in the past)
    await prisma.message.create({
      data: { taskId, authorId: id('lead@test.dev'), body: 'earliest', createdAt: new Date('2024-01-01T10:00:00Z') },
    });
    await prisma.message.create({
      data: { taskId, authorId: id('lead@test.dev'), body: 'middle', createdAt: new Date('2024-01-02T10:00:00Z') },
    });
  });

  it('requires authentication', async () => {
    const res = await request(app).get(`/api/tasks/${taskId}/messages`);
    expect(res.status).toBe(401);
    const unread = await request(app).get(`/api/tasks/${taskId}/unread`);
    expect(unread.status).toBe(401);
  });

  it('lets an assignee read and post messages', async () => {
    const member1 = await loginAgent('member1@test.dev');
    const read = await member1.get(`/api/tasks/${taskId}/messages`);
    expect(read.status).toBe(200);
    expect((read.body.messages as Array<{ body: string }>).map((m) => m.body)).toEqual(['earliest', 'middle']);

    const post = await member1.post(`/api/tasks/${taskId}/messages`).send({ body: 'on it' });
    expect(post.status).toBe(200);
    const message = post.body.message;
    expect(message).toMatchObject({ taskId, body: 'on it', parentId: null });
    expect(message.author).toMatchObject({ id: id('member1@test.dev'), name: 'Meera Member' });
    expect(typeof message.createdAt).toBe('string');
  });

  it('blocks unrelated members from reading, posting, or counting unread', async () => {
    const designMember = await loginAgent('designmember@test.dev');
    const read = await designMember.get(`/api/tasks/${taskId}/messages`);
    expect(read.status).toBe(403);
    const post = await designMember.post(`/api/tasks/${taskId}/messages`).send({ body: 'hello?' });
    expect(post.status).toBe(403);
    const unread = await designMember.get(`/api/tasks/${taskId}/unread`);
    expect(unread.status).toBe(403);
    expect(await prisma.message.count({ where: { taskId } })).toBe(3);
  });

  it('lets the co-lead of the task department read and post; a lead from ANOTHER department cannot', async () => {
    const colead = await loginAgent('colead@test.dev');
    const read = await colead.get(`/api/tasks/${taskId}/messages`);
    expect(read.status).toBe(200);
    expect(read.body.messages).toHaveLength(3);
    const post = await colead.post(`/api/tasks/${taskId}/messages`).send({ body: 'looks good' });
    expect(post.status).toBe(200);
    expect(post.body.message.body).toBe('looks good');

    // a LEAD from a different department is NOT a participant
    const designLead = await loginAgent('designlead@test.dev');
    const foreignRead = await designLead.get(`/api/tasks/${taskId}/messages`);
    expect(foreignRead.status).toBe(403);
    const foreignPost = await designLead.post(`/api/tasks/${taskId}/messages`).send({ body: 'intruding?' });
    expect(foreignPost.status).toBe(403);
  });

  it('lists all messages oldest-first with authors', async () => {
    const member1 = await loginAgent('member1@test.dev');
    const res = await member1.get(`/api/tasks/${taskId}/messages`);
    const messages = res.body.messages as any[];
    expect(messages.map((m) => m.body)).toEqual(['earliest', 'middle', 'on it', 'looks good']);
    for (const m of messages) {
      expect(m.author).toMatchObject({ id: expect.any(String), name: expect.any(String) });
      expect(m.taskId).toBe(taskId);
    }
  });

  it('validates message bodies and parent references', async () => {
    const member1 = await loginAgent('member1@test.dev');
    const empty = await member1.post(`/api/tasks/${taskId}/messages`).send({ body: '' });
    expect(empty.status).toBe(400);
    const tooLong = await member1.post(`/api/tasks/${taskId}/messages`).send({ body: 'x'.repeat(2001) });
    expect(tooLong.status).toBe(400);

    const foreignTask = await prisma.task.create({
      data: { title: 'Foreign task', description: '', departmentId: technicalId, createdById: id('lead@test.dev') },
    });
    const foreignMessage = await prisma.message.create({
      data: { taskId: foreignTask.id, authorId: id('lead@test.dev'), body: 'elsewhere' },
    });
    const badParent = await member1
      .post(`/api/tasks/${taskId}/messages`)
      .send({ body: 'reply', parentId: foreignMessage.id });
    expect(badParent.status).toBe(400);

    // '' is not a message id: rejected at the validation boundary. It previously 400'd
    // too, but only via the same-task parent lookup below — the schema-level 400 is the
    // consistent contract for malformed ids; the lookup stays for real foreign ids.
    const emptyParent = await member1.post(`/api/tasks/${taskId}/messages`).send({ body: 'reply', parentId: '' });
    expect(emptyParent.status).toBe(400);
    expect(emptyParent.body.error).toContain('Invalid parent message id');
    expect(await prisma.message.count({ where: { taskId } })).toBe(4); // nothing was added
  });

  it('supports threaded replies via parentId', async () => {
    const member1 = await loginAgent('member1@test.dev');
    const root = await prisma.message.create({
      data: { taskId, authorId: id('lead@test.dev'), body: 'root', createdAt: new Date('2024-01-03T10:00:00Z') },
    });
    const reply = await member1.post(`/api/tasks/${taskId}/messages`).send({ body: 'a reply', parentId: root.id });
    expect(reply.status).toBe(200);
    expect(reply.body.message.parentId).toBe(root.id);

    const list = await member1.get(`/api/tasks/${taskId}/messages`);
    const replyRow = (list.body.messages as Array<{ body: string; parentId: string | null }>).find((m) => m.body === 'a reply');
    expect(replyRow?.parentId).toBe(root.id);
  });

  it('notifies only the mentioned participant when a message contains @FullName', async () => {
    const lead = await loginAgent('lead@test.dev');
    // every participant of this technical-department task
    const watchers = [
      id('lead@test.dev'), id('member1@test.dev'), id('member2@test.dev'), id('colead@test.dev'),
    ];
    const discussionBefore: Record<string, number> = {};
    for (const w of watchers) discussionBefore[w] = await countNotifs(w, 'DISCUSSION_MESSAGE');

    const post = await lead.post(`/api/tasks/${taskId}/messages`).send({ body: 'ping @Meera Member' });
    expect(post.status).toBe(200);

    const meeraMention = await prisma.notification.findFirst({
      where: { userId: id('member1@test.dev'), type: 'MENTION', taskId },
    });
    expect(meeraMention).toBeTruthy();
    expect((meeraMention as any).title).toBe(`Lata Lead mentioned you in: ${TASK_TITLE}`);

    // mention overrides fan-out: nobody received a discussion notification
    for (const w of watchers) {
      expect(await countNotifs(w, 'DISCUSSION_MESSAGE')).toBe(discussionBefore[w]);
    }
    expect(await countNotifs(id('member1@test.dev'), 'MENTION')).toBe(1);
    expect(await countNotifs(id('member2@test.dev'), 'MENTION')).toBe(0);
  });

  it('fans non-mention messages out to the other participants', async () => {
    const member2 = await loginAgent('member2@test.dev');
    const meeraBefore = await countNotifs(id('member1@test.dev'), 'DISCUSSION_MESSAGE');
    const leadBefore = await countNotifs(id('lead@test.dev'), 'DISCUSSION_MESSAGE');
    const manojBefore = await countNotifs(id('member2@test.dev'), 'DISCUSSION_MESSAGE');

    const post = await member2.post(`/api/tasks/${taskId}/messages`).send({ body: 'status update: nearly done' });
    expect(post.status).toBe(200);

    expect(await countNotifs(id('member1@test.dev'), 'DISCUSSION_MESSAGE')).toBe(meeraBefore + 1);
    expect(await countNotifs(id('lead@test.dev'), 'DISCUSSION_MESSAGE')).toBe(leadBefore + 1);
    expect(await countNotifs(id('member2@test.dev'), 'DISCUSSION_MESSAGE')).toBe(manojBefore); // author excluded
    expect(await countNotifs(id('member1@test.dev'), 'MENTION')).toBe(1);

    const n = await prisma.notification.findFirst({
      where: { userId: id('member1@test.dev'), type: 'DISCUSSION_MESSAGE', taskId },
    });
    expect((n as any).title).toBe(`New message in: ${TASK_TITLE}`);
    expect((n as any).taskId).toBe(taskId);
  });

  it('counts unread messages for participants and clears them via TaskReadState', async () => {
    const member1 = await loginAgent('member1@test.dev');
    const member2 = await loginAgent('member2@test.dev');

    // fresh task: nothing unread yet
    const empty = await member1.get(`/api/tasks/${unreadTaskId}/unread`);
    expect(empty.status).toBe(200);
    expect(empty.body.unread).toBe(0);

    await member2.post(`/api/tasks/${unreadTaskId}/messages`).send({ body: 'please review' });

    const unreadRes = await member1.get(`/api/tasks/${unreadTaskId}/unread`);
    expect(unreadRes.status).toBe(200);
    expect(unreadRes.body.unread).toBe(1);

    // POST /tasks/:id/read belongs to the tasks module — simulate it directly
    await prisma.taskReadState.upsert({
      where: { taskId_userId: { taskId: unreadTaskId, userId: id('member1@test.dev') } },
      update: { lastReadAt: new Date() },
      create: { taskId: unreadTaskId, userId: id('member1@test.dev'), lastReadAt: new Date() },
    });
    expect((await member1.get(`/api/tasks/${unreadTaskId}/unread`)).body.unread).toBe(0);

    // own messages never count as unread
    await member1.post(`/api/tasks/${unreadTaskId}/messages`).send({ body: 'done reviewing' });
    expect((await member1.get(`/api/tasks/${unreadTaskId}/unread`)).body.unread).toBe(0);
  });
});
