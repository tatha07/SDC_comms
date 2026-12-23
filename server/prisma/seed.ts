/* SDC Workspace demo seed. Run: npm --prefix server run db:seed (PostgreSQL) or
 * npm --prefix server run demo:seed (SQLite demo). WARNING: wipes existing data.
 * Creates departments, users, tags, tasks (with subtasks, assignments, discussions,
 * activity), projects, announcements, notifications.
 * Demo password for every account: password123
 */
// Pick the Prisma client the same way src/db.ts does, so the seed works for both the
// PostgreSQL product database and the SQLite demo/test database. The `as unknown as`
// cast bridges the two generated TS declarations, whose types are nominally
// incompatible (provider-specific $transaction isolation levels) even though the
// runtime API is identical.
import { existsSync } from 'node:fs';
import path from 'node:path';
import { hashPassword } from '../src/lib/password';

// Both generated clients are gitignored (server/src/generated/) and must exist before
// the seed can run. A static `import` of either would be hoisted above this guard by
// the TypeScript→CommonJS transform and crash with a raw MODULE_NOT_FOUND stack; the
// lazy require() below keeps the friendly message first.
const serverRoot = path.join(__dirname, '..');
function assertGeneratedClient(dirName: 'client' | 'client-test'): void {
  const dir = path.join(serverRoot, 'src', 'generated', dirName);
  if (!existsSync(dir)) {
    console.error(
      `\n✖ Generated Prisma client not found: ${path.relative(serverRoot, dir)}\n` +
        `  The Prisma clients are gitignored and must be generated before seeding.\n` +
        `  Fix:  npm --prefix server run generate:all\n`
    );
    process.exit(1);
  }
}
assertGeneratedClient('client');
assertGeneratedClient('client-test');

// Type-only import: erased at runtime (cannot load the client before the guard above),
// but keeps `PrismaClient` usable as the TYPE annotation below, as the previous static
// value import did.
import type { PrismaClient } from '../src/generated/client';

// eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy load: has to run after assertGeneratedClient above
const { PrismaClient: PgPrismaClient } = require('../src/generated/client') as typeof import('../src/generated/client');
// eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy load: has to run after assertGeneratedClient above
const { PrismaClient: SqlitePrismaClient } = require('../src/generated/client-test') as typeof import(
  '../src/generated/client-test'
);

const prisma: PrismaClient =
  process.env.SDC_USE_SQLITE === '1'
    ? (new SqlitePrismaClient() as unknown as PrismaClient)
    : new PgPrismaClient();

const DEMO_PASSWORD = 'password123';

async function main(): Promise<void> {
  console.log('Seeding SDC Workspace demo data...');

  // wipe (dependency-safe order)
  await prisma.notification.deleteMany();
  await prisma.message.deleteMany();
  await prisma.taskActivity.deleteMany();
  await prisma.taskReadState.deleteMany();
  await prisma.subtaskTag.deleteMany();
  await prisma.subtask.deleteMany();
  await prisma.taskTag.deleteMany();
  await prisma.taskAssignment.deleteMany();
  await prisma.task.deleteMany();
  await prisma.milestone.deleteMany();
  await prisma.project.deleteMany();
  await prisma.announcement.deleteMany();
  await prisma.tag.deleteMany();
  await prisma.user.deleteMany();
  await prisma.department.deleteMany();

  // ---------- departments ----------
  const [tech, design, events, content] = await Promise.all([
    prisma.department.create({ data: { name: 'Technical', slug: 'technical', description: 'Builds the club software stack, tooling and club project codebases.' } }),
    prisma.department.create({ data: { name: 'Design', slug: 'design', description: 'UI/UX, branding and creative assets for club initiatives.' } }),
    prisma.department.create({ data: { name: 'Events & Operations', slug: 'events', description: 'Runs hackathons, workshops and day-to-day club operations.' } }),
    prisma.department.create({ data: { name: 'Content & Media', slug: 'content', description: 'Writes club content, social media and documentation.' } }),
  ]);

  const hash = await hashPassword(DEMO_PASSWORD);

  // ---------- users ----------
  interface USeed { name: string; email: string; role: string; dept: string; }
  const usersSeed: USeed[] = [
    { name: 'Riya Sharma', email: 'tech.lead@sdc.dev', role: 'LEAD', dept: tech.id },
    { name: 'Vikram Singh', email: 'tech.colead@sdc.dev', role: 'CO_LEAD', dept: tech.id },
    { name: 'Arjun Nair', email: 'arjun@sdc.dev', role: 'CORE_MEMBER', dept: tech.id },
    { name: 'Priya Verma', email: 'priya@sdc.dev', role: 'CORE_MEMBER', dept: tech.id },
    { name: 'Dev Malhotra', email: 'dev@sdc.dev', role: 'CORE_MEMBER', dept: tech.id },
    { name: 'Ishita Rao', email: 'design.lead@sdc.dev', role: 'LEAD', dept: design.id },
    { name: 'Tara Sen', email: 'design.colead@sdc.dev', role: 'CO_LEAD', dept: design.id },
    { name: 'Neha Kulkarni', email: 'neha@sdc.dev', role: 'CORE_MEMBER', dept: design.id },
    { name: 'Rohan Gupta', email: 'rohan@sdc.dev', role: 'CORE_MEMBER', dept: design.id },
    { name: 'Karan Patel', email: 'events.lead@sdc.dev', role: 'LEAD', dept: events.id },
    { name: 'Ravi Kumar', email: 'events.colead@sdc.dev', role: 'CO_LEAD', dept: events.id },
    { name: 'Ananya Iyer', email: 'ananya@sdc.dev', role: 'CORE_MEMBER', dept: events.id },
    { name: 'Sneha Iyer', email: 'content.lead@sdc.dev', role: 'LEAD', dept: content.id },
    { name: 'Diya Menon', email: 'content.colead@sdc.dev', role: 'CO_LEAD', dept: content.id },
    { name: 'Aditya Rao', email: 'aditya@sdc.dev', role: 'CORE_MEMBER', dept: content.id },
    { name: 'Meera Joshi', email: 'meera@sdc.dev', role: 'CORE_MEMBER', dept: content.id },
  ];
  const users: Record<string, string> = {};
  for (const u of usersSeed) {
    const created = await prisma.user.create({
      data: { name: u.name, email: u.email, role: u.role, departmentId: u.dept, passwordHash: hash },
    });
    users[u.name] = created.id;
  }

  // ---------- tags ----------
  const tagSpecs = [
    ['Frontend', '#4f46e5'], ['Backend', '#0e7490'], ['Database', '#7c3aed'], ['Design', '#db2777'],
    ['Documentation', '#b45309'], ['Research', '#0d9488'], ['Testing', '#dc2626'], ['Event', '#c2410c'], ['Outreach', '#65a30d'],
  ];
  const tags: Record<string, string> = {};
  for (const [name, color] of tagSpecs) {
    const t = await prisma.tag.create({ data: { name, color, createdBy: users['Riya Sharma'] } });
    tags[name] = t.id;
  }

  const log = (taskId: string, type: string, actorId: string | null, detail: string) =>
    prisma.taskActivity.create({ data: { taskId, type, actorId, detail } });

  // ---------- project + milestones ----------
  const hackathon = await prisma.project.create({
    data: {
      name: 'HackSync 2026',
      description: 'The club flagship 36-hour hackathon: planning, platform, branding and outreach tracks.',
      departmentId: events.id,
      createdById: users['Karan Patel'],
      deadline: new Date('2026-03-15T09:00:00Z'),
    },
  });
  await prisma.milestone.createMany({
    data: [
      { projectId: hackathon.id, title: 'Sponsorship closed', dueDate: new Date('2026-01-20T23:59:00Z') },
      { projectId: hackathon.id, title: 'Registration opens', dueDate: new Date('2026-02-01T23:59:00Z') },
      { projectId: hackathon.id, title: 'Event weekend', dueDate: new Date('2026-03-14T08:00:00Z') },
    ],
  });

  const now = Date.now();
  const days = (n: number) => new Date(now + n * 24 * 3600 * 1000);

  // ---------- Task 1: group task WITH coordinator + subtasks in mixed states ----------
  const t1 = await prisma.task.create({
    data: {
      title: 'Club website — refresh landing page',
      description: 'Rebuild the landing page: new hero, updated sections for all four departments, mobile responsiveness.',
      departmentId: tech.id,
      createdById: users['Riya Sharma'],
      coordinatorId: users['Arjun Nair'],
      status: 'IN_PROGRESS',
      deadline: days(6),
      projectId: null,
    },
  });
  await prisma.taskAssignment.createMany({
    data: [
      { taskId: t1.id, userId: users['Arjun Nair'], status: 'ACTIVE' },
      { taskId: t1.id, userId: users['Priya Verma'], status: 'ACTIVE' },
      { taskId: t1.id, userId: users['Dev Malhotra'], status: 'ACTIVE' },
    ],
  });
  await prisma.taskTag.createMany({
    data: [
      { taskId: t1.id, tagId: tags['Frontend'] },
      { taskId: t1.id, tagId: tags['Design'] },
    ],
  });
  const sub1 = await prisma.subtask.create({
    data: { taskId: t1.id, title: 'Hero section + nav bar markup', description: 'Responsive hero with club tagline.', assigneeId: users['Priya Verma'], createdById: users['Arjun Nair'], status: 'ACCEPTED' },
  });
  await prisma.subtask.create({
    data: { taskId: t1.id, title: 'Department sections content grid', description: 'Four cards linking to department pages.', assigneeId: users['Dev Malhotra'], createdById: users['Arjun Nair'], status: 'SUBMITTED' },
  });
  await prisma.subtask.create({
    data: { taskId: t1.id, title: 'Footer + responsive QA pass', description: 'Footer with socials, then a full responsive QA.', assigneeId: users['Arjun Nair'], createdById: users['Arjun Nair'], status: 'ASSIGNED' },
  });
  await prisma.subtaskTag.create({ data: { subtaskId: sub1.id, tagId: tags['Frontend'] } });
  await log(t1.id, 'CREATED', users['Riya Sharma'], 'Task created and assigned to Arjun Nair, Priya Verma, Dev Malhotra');
  await log(t1.id, 'SUBTASK_ACCEPTED', users['Arjun Nair'], 'Hero section + nav bar markup accepted');
  await prisma.message.createMany({
    data: [
      { taskId: t1.id, authorId: users['Riya Sharma'], body: 'Team, deadline is end of next week — flag blockers early here.' },
      { taskId: t1.id, authorId: users['Arjun Nair'], body: 'Got it. Hero markup is accepted, content grid is submitted for review.' },
    ],
  });

  // ---------- Task 2: individual task under review ----------
  const t2 = await prisma.task.create({
    data: {
      title: 'Design new SDC logo variants',
      description: 'Three logo directions with light/dark variants, delivered as SVG.',
      departmentId: design.id,
      createdById: users['Ishita Rao'],
      status: 'UNDER_REVIEW',
      deadline: days(2),
    },
  });
  await prisma.taskAssignment.create({ data: { taskId: t2.id, userId: users['Neha Kulkarni'], status: 'SUBMITTED' } });
  await prisma.taskTag.createMany({
    data: [{ taskId: t2.id, tagId: tags['Design'] }],
  });
  await log(t2.id, 'SUBMITTED_FOR_REVIEW', users['Neha Kulkarni'], 'Neha Kulkarni submitted the task for final review');

  // ---------- Task 3: completed ----------
  const t3 = await prisma.task.create({
    data: {
      title: 'Write club onboarding handbook',
      description: 'Onboarding guide for new members: club structure, code of conduct, first-week checklist.',
      departmentId: content.id,
      createdById: users['Sneha Iyer'],
      status: 'COMPLETED',
      deadline: days(-3),
    },
  });
  await prisma.taskAssignment.create({ data: { taskId: t3.id, userId: users['Aditya Rao'], status: 'SUBMITTED' } });
  await prisma.taskTag.create({ data: { taskId: t3.id, tagId: tags['Documentation'] } });
  await log(t3.id, 'APPROVED', users['Sneha Iyer'], 'Task approved and completed');

  // ---------- Task 4: overdue, with a REJECTION ----------
  const t4 = await prisma.task.create({
    data: {
      title: 'Hackathon sponsorship outreach — tier 1 companies',
      description: 'Reach out to the tier-1 sponsor list with the new sponsorship deck.',
      departmentId: events.id,
      createdById: users['Karan Patel'],
      status: 'ASSIGNED',
      deadline: days(-1),
      projectId: hackathon.id,
    },
  });
  await prisma.taskAssignment.createMany({
    data: [
      { taskId: t4.id, userId: users['Ananya Iyer'], status: 'ACTIVE' },
      { taskId: t4.id, userId: users['Meera Joshi'], status: 'REJECTED', rejectionReason: 'I am travelling that week for my semester exams — cannot take this up.', rejectedAt: new Date() },
    ],
  });
  await prisma.taskTag.createMany({ data: [{ taskId: t4.id, tagId: tags['Outreach'] }, { taskId: t4.id, tagId: tags['Event'] }] });
  await log(t4.id, 'REJECTED', users['Meera Joshi'], 'Meera Joshi rejected the assignment: I am travelling that week for my semester exams — cannot take this up.');

  // ---------- Task 5: changes requested with subtasks ----------
  const t5 = await prisma.task.create({
    data: {
      title: 'Member database migration plan',
      description: 'Plan the migration of member records to the new schema with zero downtime.',
      departmentId: tech.id,
      createdById: users['Vikram Singh'],
      status: 'CHANGES_REQUESTED',
      deadline: days(9),
    },
  });
  await prisma.taskAssignment.createMany({
    data: [
      { taskId: t5.id, userId: users['Dev Malhotra'], status: 'ACTIVE' },
      { taskId: t5.id, userId: users['Arjun Nair'], status: 'ACTIVE' },
    ],
  });
  await prisma.taskTag.createMany({ data: [{ taskId: t5.id, tagId: tags['Database'] }, { taskId: t5.id, tagId: tags['Backend'] }] });
  await prisma.subtask.createMany({
    data: [
      { taskId: t5.id, title: 'Draft target schema', assigneeId: users['Dev Malhotra'], createdById: users['Vikram Singh'], status: 'CHANGES_REQUESTED', description: 'Include audit columns.' },
      { taskId: t5.id, title: 'Rollback plan', assigneeId: users['Arjun Nair'], createdById: users['Vikram Singh'], status: 'SUBMITTED' },
    ],
  });
  await log(t5.id, 'CHANGES_REQUESTED', users['Vikram Singh'], 'Rollback plan is thin — needs concrete timing per step.');

  // ---------- Task 6: content-department task assigned by the content lead ----------
  const t6 = await prisma.task.create({
    data: {
      title: 'Quarterly club report Q1',
      description: 'Compile each department contribution into the quarterly report for the faculty advisor.',
      departmentId: content.id,
      createdById: users['Sneha Iyer'],
      status: 'ASSIGNED',
      deadline: days(12),
    },
  });
  await prisma.taskAssignment.createMany({
    data: [
      { taskId: t6.id, userId: users['Sneha Iyer'], status: 'ACTIVE' },
      { taskId: t6.id, userId: users['Meera Joshi'], status: 'ACTIVE' },
    ],
  });
  await prisma.taskTag.createMany({ data: [{ taskId: t6.id, tagId: tags['Documentation'] }] });
  await log(t6.id, 'CREATED', users['Sneha Iyer'], 'Task created and assigned to Sneha Iyer, Meera Joshi');

  // ---------- announcements ----------
  await prisma.announcement.createMany({
    data: [
      {
        // Legacy seed item: club-wide on purpose. New club-wide posts can no longer be
        // created via the API — publishing is department-scoped for leads/co-leads now.
        title: 'Welcome to SDC Workspace V1',
        body: 'The club now runs tasks, reviews and announcements in one place. Explore your dashboard, check your assigned tasks and set a habit of closing the loop with your department lead.',
        authorId: users['Riya Sharma'],
        pinned: true,
      },
      {
        title: 'HackSync 2026 — kickoff this Saturday',
        body: 'Kickoff call at 5pm in the club room. All departments bring one slide on their track status. Sponsorship deck is final — pick it up from the events drive.',
        authorId: users['Karan Patel'],
        departmentId: events.id,
      },
      {
        title: 'Tech dept code review day',
        body: 'Every Friday, 4–6pm, the technical department runs open code review. Bring your branches — first-years welcome.',
        authorId: users['Riya Sharma'],
        departmentId: tech.id,
      },
    ],
  });

  // ---------- a couple of notifications ----------
  await prisma.notification.createMany({
    data: [
      { userId: users['Neha Kulkarni'], type: 'TASK_ASSIGNED', title: 'New task assigned: Design new SDC logo variants', body: 'Ishita Rao assigned you a task in Design', taskId: t2.id },
      { userId: users['Riya Sharma'], type: 'TASK_SUBMITTED_FOR_REVIEW', title: 'Task submitted for review: Design new SDC logo variants', body: 'Neha Kulkarni submitted the task for final review', taskId: t2.id },
      { userId: users['Ananya Iyer'], type: 'TASK_ASSIGNED', title: 'New task assigned: Hackathon sponsorship outreach', body: 'Karan Patel assigned you a task in Events & Operations', taskId: t4.id },
    ],
  });

  console.log('Seed complete.');
  console.log(`Demo login: tech.lead@sdc.dev / ${DEMO_PASSWORD} (see README for all accounts)`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
