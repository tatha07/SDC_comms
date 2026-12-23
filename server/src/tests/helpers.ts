// Shared test harness: boots the express app against the configured test database.
// Provider-agnostic by design (src/db.ts picks the client from SDC_USE_SQLITE):
//   - default SQLite run: vitest.config.ts falls back to SDC_USE_SQLITE=1 +
//     DATABASE_URL=file:./test.db, and `npm test` regenerates + force-pushes that
//     schema first (test:prepare);
//   - PostgreSQL run (CI postgres-integration job): `npm run test:pg` sets
//     SDC_USE_SQLITE=0 and the workflow provides DATABASE_URL after `prisma db push`.
// Everything below (resetDb ordering, seeding, login helper) goes through the Prisma
// Client API only — no raw SQL, no provider-specific types — so both providers run the
// exact same suite. resetDb deletes children before parents; with the batch
// $transaction both SQLite and PostgreSQL enforce the same FK set.
import { createApp } from '../app';
import { prisma } from '../db';

export const app = createApp();

export async function resetDb(): Promise<void> {
  const tables = [
    'TaskCreationKey', 'Notification', 'Message', 'TaskReadState', 'TaskActivity', 'SubtaskTag',
    'Subtask', 'TaskTag', 'TaskAssignment', 'Task', 'Milestone', 'Project',
    'Announcement', 'Tag', 'User', 'Department',
  ] as const;
  await prisma.$transaction([
    ...tables.map((t) => (prisma as any)[t].deleteMany()),
  ]);
}

interface TestUserSeed {
  email: string;
  name: string;
  role: string;
  departmentSlug: string;
}

export const SEED_USERS: TestUserSeed[] = [
  { email: 'lead@test.dev', name: 'Lata Lead', role: 'LEAD', departmentSlug: 'technical' },
  { email: 'colead@test.dev', name: 'Cyrus Colead', role: 'CO_LEAD', departmentSlug: 'technical' },
  { email: 'member1@test.dev', name: 'Meera Member', role: 'CORE_MEMBER', departmentSlug: 'technical' },
  { email: 'member2@test.dev', name: 'Manoj Member', role: 'CORE_MEMBER', departmentSlug: 'technical' },
  { email: 'member3@test.dev', name: 'Mita Member', role: 'CORE_MEMBER', departmentSlug: 'technical' },
  { email: 'designlead@test.dev', name: 'Dhara Lead', role: 'LEAD', departmentSlug: 'design' },
  { email: 'designcolead@test.dev', name: 'Dilip Colead', role: 'CO_LEAD', departmentSlug: 'design' },
  { email: 'designmember@test.dev', name: 'Deepa Member', role: 'CORE_MEMBER', departmentSlug: 'design' },
];

/** Minimal demo dataset used by workflow tests. */
export async function seedTestUsers(): Promise<Record<string, string>> {
  const departments = {
    technical: await prisma.department.create({ data: { name: 'Technical', slug: 'technical' } }),
    design: await prisma.department.create({ data: { name: 'Design', slug: 'design' } }),
  };
  const bcrypt = (await import('bcryptjs')).default ?? (await import('bcryptjs'));
  const passwordHash = await bcrypt.hash('password123', 4);
  const ids: Record<string, string> = {};
  for (const u of SEED_USERS) {
    const created = await prisma.user.create({
      data: { email: u.email, name: u.name, role: u.role, departmentId: departments[u.departmentSlug as 'technical' | 'design'].id, passwordHash },
    });
    ids[u.email] = created.id;
  }
  return ids;
}

import request from 'supertest';

/** Logs in via the API and returns a supertest agent holding the session cookie. */
export async function loginAgent(email: string): Promise<ReturnType<typeof request.agent>> {
  const agent = request.agent(app);
  const res = await agent.post('/api/auth/login').send({ email, password: 'password123' });
  if (res.status !== 200) throw new Error(`login failed for ${email}: ${res.status} ${JSON.stringify(res.body)}`);
  return agent;
}

export { request };
