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
    expect(users).toHaveLength(3); // lead + co-lead + core member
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
    expect(bySlug.technical._count).toMatchObject({ tasks: 0, users: 5 });
    expect(bySlug.design._count).toMatchObject({ tasks: 0, users: 3 });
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

    const colead = await loginAgent('colead@test.dev');
    const second = await colead.post('/api/tags').send({ name: 'backend' });
    expect(second.status).toBe(200);
    const list = await colead.get('/api/tags');
    expect(list.body.tags.map((t: any) => t.name)).toEqual(['backend', 'urgent']);
  });

  it('rejects non-hex tag colors (the stored value renders into every viewer inline style)', async () => {
    const lead = await loginAgent('lead@test.dev');
    // A CSS-looking string is not a color — must never reach the stored/rendered value.
    const cssPayload = await lead.post('/api/tags').send({ name: 'css-try', color: 'red;} body{display:none' });
    expect(cssPayload.status).toBe(400);
    expect(cssPayload.body.error).toContain('hex');
    expect(await prisma.tag.findFirst({ where: { name: 'css-try' } })).toBeNull();

    const named = await lead.post('/api/tags').send({ name: 'named-color', color: 'red' });
    expect(named.status).toBe(400);

    const hex = await lead.post('/api/tags').send({ name: 'hexed', color: '#7c5cff' });
    expect(hex.status).toBe(200);
    expect(hex.body.tag).toMatchObject({ name: 'hexed', color: '#7c5cff' });
  });

  it('caps tag name length (60 chars) — oversized names get 400', async () => {
    const lead = await loginAgent('lead@test.dev');
    const res = await lead.post('/api/tags').send({ name: 'x'.repeat(61) });
    expect(res.status).toBe(400);
    expect(res.body.error).toContain('60 characters max');
  });

  it('caps task input sizes: oversized titles are rejected before any DB work', async () => {
    const lead = await loginAgent('lead@test.dev');
    const res = await lead.post('/api/tasks').send({
      title: 'x'.repeat(201),
      description: '',
      departmentId: technicalId,
      assigneeIds: [ids['member1@test.dev']],
    });
    expect(res.status).toBe(400);
    expect(res.body.error).toContain('200 characters max');
    const res2 = await lead.post('/api/tasks').send({
      title: 'ok title',
      description: '',
      departmentId: technicalId,
      assigneeIds: new Array(101).fill(ids['member1@test.dev']),
    });
    expect(res2.status).toBe(400);
    expect(res2.body.error).toContain('100 max');
  });

  it('forbids core members from publishing announcements', async () => {
    const member = await loginAgent('member1@test.dev');
    const res = await member.post('/api/announcements').send({ title: 'Nope', body: 'Nope', departmentId: null });
    expect(res.status).toBe(403);
    expect(res.body.error).toContain('Core members cannot publish announcements');
    expect(await prisma.announcement.count()).toBe(0);
  });

  it('restricts leads to their own department: club-wide and other departments are rejected', async () => {
    const lead = await loginAgent('lead@test.dev');
    const clubWide = await lead.post('/api/announcements').send({ title: 'X', body: 'Y', departmentId: null });
    expect(clubWide.status).toBe(403);
    expect(clubWide.body.error).toBe('Club-wide publishing is not available — choose your department');
    const other = await lead.post('/api/announcements').send({ title: 'X', body: 'Y', departmentId: designId });
    expect(other.status).toBe(403);
    expect(other.body.error).toBe('You can only publish announcements for your own department');
    // '' is not a department id: it previously slipped past the == null gate and 403'd
    // with the MISLEADING "own department" message — now a validation-level 400
    const empty = await lead.post('/api/announcements').send({ title: 'X', body: 'Y', departmentId: '' });
    expect(empty.status).toBe(400);
    expect(empty.body.error).toContain('Invalid department id');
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
    const announcement = post.body.announcement;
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

  it('publishes department announcements from the co-lead, notifying only that department', async () => {
    const designCoLead = await loginAgent('designcolead@test.dev');
    const post = await designCoLead.post('/api/announcements').send({
      title: 'Design crit Friday',
      body: 'Bring your latest screens for review.',
      departmentId: designId,
      pinned: true,
    });
    expect(post.status).toBe(200);
    expect(post.body.announcement.department).toMatchObject({ id: designId, slug: 'design' });
    expect(post.body.announcement.pinned).toBe(true);

    // a newer, non-pinned post must NOT overtake the pinned one
    const second = await designCoLead.post('/api/announcements').send({ title: 'Studio time', body: 'Rooms reassigned.', departmentId: designId });
    expect(second.status).toBe(200);

    const designMember = await loginAgent('designmember@test.dev');
    const designList = await designMember.get('/api/announcements');
    expect(designList.body.announcements.map((a: any) => a.title)).toEqual(['Design crit Friday', 'Studio time']);

    const notifs = await designMember.get('/api/notifications');
    expect(notifs.status).toBe(200);
    const critNotif = (notifs.body.notifications as any[]).find(
      (n) => n.type === 'ANNOUNCEMENT_PUBLISHED' && n.announcementId === post.body.announcement.id
    );
    expect(critNotif).toBeTruthy();
    expect(critNotif.title).toBe('Announcement: Design crit Friday');
    expect(critNotif.body).toBe('Bring your latest screens for review.');
    expect(critNotif.read).toBe(false);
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
    expect(items.map((n) => n.title)).toEqual(['Announcement: Studio time', 'Announcement: Design crit Friday']);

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
