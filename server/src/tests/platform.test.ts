import { describe, it, expect, beforeAll } from 'vitest';
import { app, request, resetDb, seedTestUsers, loginAgent } from './helpers';
import { prisma } from '../db';

describe('platform — auth, roster, tags, announcements, notifications', () => {
  let ids: Record<string, string>;
  let technicalId: string;
  let designId: string;

  beforeAll(async () => {
    await resetDb();
    ids = await seedTestUsers();
    const technical = await prisma.department.findUniqueOrThrow({ where: { slug: 'technical' } });
    const design = await prisma.department.findUniqueOrThrow({ where: { slug: 'design' } });
    technicalId = technical.id;
    designId = design.id;
  });

  it('rejects unauthenticated access to platform endpoints', async () => {
    for (const path of ['/api/users', '/api/departments', '/api/tags', '/api/announcements', '/api/notifications']) {
      const res = await request(app).get(path);
      expect(res.status).toBe(401);
    }
    const res = await request(app).post('/api/tags').send({ name: 'sneaky' });
    expect(res.status).toBe(401);
  });

  it('lists the club roster without password hashes, sorted by name', async () => {
    const member = await loginAgent('member1@test.dev');
    const res = await member.get('/api/users');
    expect(res.status).toBe(200);
    const users = res.body.users as any[];
    expect(users).toHaveLength(8);
    const names = users.map((u) => u.name);
    expect([...names].sort()).toEqual(names);
    for (const u of users) {
      expect(u).not.toHaveProperty('passwordHash');
      expect(u.department).toMatchObject({ id: expect.any(String), name: expect.any(String), slug: expect.any(String) });
    }
  });

  it('filters the roster by departmentId', async () => {
    const member = await loginAgent('member1@test.dev');
    const res = await member.get('/api/users').query({ departmentId: designId });
    expect(res.status).toBe(200);
    const users = res.body.users as any[];
    expect(users).toHaveLength(2);
    expect(users.every((u) => u.department.slug === 'design')).toBe(true);
  });

  it('lists departments with task and user counts', async () => {
    const designMember = await loginAgent('designmember@test.dev');
    const res = await designMember.get('/api/departments');
    expect(res.status).toBe(200);
    const departments = res.body.departments as any[];
    expect(departments).toHaveLength(2);
    const bySlug: Record<string, any> = {};
    for (const d of departments) bySlug[d.slug] = d;
    expect(bySlug.technical._count).toMatchObject({ tasks: 0, users: 6 });
    expect(bySlug.design._count).toMatchObject({ tasks: 0, users: 2 });
    const names = departments.map((d) => d.name);
    expect([...names].sort()).toEqual(names);
  });

  it('forbids members from creating tags', async () => {
    const member = await loginAgent('member3@test.dev');
    const res = await member.post('/api/tags').send({ name: 'nope' });
    expect(res.status).toBe(403);
    expect(await prisma.tag.count()).toBe(0);
  });

  it('creates tags as leadership and treats duplicates case-insensitively', async () => {
    const lead = await loginAgent('lead@test.dev');
    const created = await lead.post('/api/tags').send({ name: 'urgent', color: '#ff0000' });
    expect(created.status).toBe(200);
    expect(created.body.tag).toMatchObject({ name: 'urgent', color: '#ff0000' });
    expect(created.body.tag.id).toBeTruthy();

    const again = await lead.post('/api/tags').send({ name: 'URGENT' });
    expect(again.status).toBe(200);
    expect(again.body.tag.id).toBe(created.body.tag.id);
    expect(again.body.tag.name).toBe('urgent');
    expect(await prisma.tag.count()).toBe(1);

    const mgmt = await loginAgent('mgmt@test.dev');
    const second = await mgmt.post('/api/tags').send({ name: 'backend' });
    expect(second.status).toBe(200);
    const list = await mgmt.get('/api/tags');
    expect(list.body.tags.map((t: any) => t.name)).toEqual(['backend', 'urgent']);
  });

  it('forbids members from publishing announcements', async () => {
    const member = await loginAgent('member1@test.dev');
    const res = await member.post('/api/announcements').send({ title: 'Nope', body: 'Nope', departmentId: null });
    expect(res.status).toBe(403);
    expect(await prisma.announcement.count()).toBe(0);
  });

  it('restricts department leads to their own department', async () => {
    const lead = await loginAgent('lead@test.dev');
    const other = await lead.post('/api/announcements').send({ title: 'X', body: 'Y', departmentId: designId });
    expect(other.status).toBe(403);
    const clubWide = await lead.post('/api/announcements').send({ title: 'X', body: 'Y', departmentId: null });
    expect(clubWide.status).toBe(403);
    expect(await prisma.announcement.count()).toBe(0);
  });

  it('publishes a department announcement visible only to that department', async () => {
    const lead = await loginAgent('lead@test.dev');
    const post = await lead.post('/api/announcements').send({
      title: 'Tech sprint kickoff',
      body: 'Standup every Monday morning.',
      departmentId: technicalId,
    });
    expect(post.status).toBe(200);
    const announcement = post.body.announcement as any;
    expect(announcement).toMatchObject({ title: 'Tech sprint kickoff', pinned: false, body: 'Standup every Monday morning.' });
    expect(announcement.author).toMatchObject({ id: ids['lead@test.dev'], name: 'Lata Lead' });
    expect(announcement.department).toMatchObject({ id: technicalId, slug: 'technical' });
    expect(typeof announcement.createdAt).toBe('string');

    const techMember = await loginAgent('member1@test.dev');
    const techList = await techMember.get('/api/announcements');
    expect(techList.body.announcements.map((a: any) => a.title)).toContain('Tech sprint kickoff');

    const designMember = await loginAgent('designmember@test.dev');
    const designList = await designMember.get('/api/announcements');
    expect(designList.body.announcements as any[]).toHaveLength(0);
  });

  it('publishes club-wide announcements from management, notifying the whole club', async () => {
    const mgmt = await loginAgent('mgmt@test.dev');
    const post = await mgmt.post('/api/announcements').send({
      title: 'Club fair',
      body: 'See you at the fair on Friday.',
      departmentId: null,
      pinned: true,
    });
    expect(post.status).toBe(200);
    expect((post.body.announcement as any).department).toBeNull();
    expect((post.body.announcement as any).pinned).toBe(true);

    // a newer, non-pinned club-wide post must NOT overtake the pinned one
    const second = await mgmt.post('/api/announcements').send({ title: 'Second notice', body: 'Rooms reassigned.', departmentId: null });
    expect(second.status).toBe(200);

    const techMember = await loginAgent('member2@test.dev');
    const techList = await techMember.get('/api/announcements');
    expect((techList.body.announcements as any[]).map((a) => a.title)).toEqual(['Club fair', 'Second notice', 'Tech sprint kickoff']);

    const designMember = await loginAgent('designmember@test.dev');
    const designList = await designMember.get('/api/announcements');
    expect(designList.body.announcements.map((a: any) => a.title)).toEqual(['Club fair', 'Second notice']);

    const notifs = await designMember.get('/api/notifications');
    expect(notifs.status).toBe(200);
    const clubNotif = (notifs.body.notifications as any[]).find(
      (n) => n.type === 'ANNOUNCEMENT_PUBLISHED' && n.announcementId === post.body.announcement.id
    );
    expect(clubNotif).toBeTruthy();
    expect(clubNotif.title).toBe('Announcement: Club fair');
    expect(clubNotif.body).toBe('See you at the fair on Friday.');
    expect(clubNotif.read).toBe(false);
    // the technical department post never notified the design audience
    expect((notifs.body.notifications as any[]).some((n) => n.title === 'Announcement: Tech sprint kickoff')).toBe(false);
  });

  it('marks notifications read, individually and in bulk', async () => {
    const designMember = await loginAgent('designmember@test.dev');
    const before = await designMember.get('/api/notifications');
    const items = before.body.notifications as any[];
    expect(items).toHaveLength(2);
    expect(items.every((n) => n.read === false)).toBe(true);
    // newest first
    expect(items.map((n) => n.title)).toEqual(['Announcement: Second notice', 'Announcement: Club fair']);

    const readOne = await designMember.post(`/api/notifications/${items[1].id}/read`);
    expect(readOne.status).toBe(200);
    expect(readOne.body.notification).toMatchObject({ id: items[1].id, read: true });

    // other users' notifications are invisible (404, not 403)
    const techMember = await loginAgent('member2@test.dev');
    const foreign = await techMember.post(`/api/notifications/${items[1].id}/read`);
    expect(foreign.status).toBe(404);

    const readAll = await designMember.post('/api/notifications/read-all');
    expect(readAll.status).toBe(204);
    const after = await designMember.get('/api/notifications');
    expect((after.body.notifications as any[]).every((n) => n.read === true)).toBe(true);
  });
});
