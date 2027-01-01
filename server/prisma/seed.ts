/* SDC Workspace seed. Run: npm --prefix server run db:seed (PostgreSQL) or
 * npm --prefix server run demo:seed (SQLite demo). WARNING: wipes existing data.
 * Provisions the club's real structure (the 4 departments) and EXACTLY ONE dev
 * account (dev@sdc.dev, LEAD of Technical) whose email marker grants club-wide
 * powers across every department — see src/lib/dev-account.ts. No mock data:
 * real users, tasks and projects are created through the app, or provisioned by
 * editing this seed before running it for a real deployment.
 * Dev password: password123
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
  console.log('Seeding SDC Workspace: departments + the single dev account...');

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

  // ---------- departments (the club's real structure) ----------
  // Only the Technical department's id is referenced below (the dev account's home),
  // but all four are seeded so the app runs on the real domain layout from day one.
  const [tech] = await Promise.all([
    prisma.department.create({ data: { name: 'Technical', slug: 'technical', description: 'Builds the club software stack, tooling and club project codebases.' } }),
    prisma.department.create({ data: { name: 'Design', slug: 'design', description: 'UI/UX, branding and creative assets for club initiatives.' } }),
    prisma.department.create({ data: { name: 'Events & Operations', slug: 'events', description: 'Runs hackathons, workshops and day-to-day club operations.' } }),
    prisma.department.create({ data: { name: 'Content & Media', slug: 'content', description: 'Writes club content, social media and documentation.' } }),
  ]);

  // ---------- the single dev account ----------
  // The ONLY account this seed provisions: the club-wide bootstrap login (see
  // src/lib/dev-account.ts). Its email marker carries lead-team powers across ALL
  // departments, so one login covers every domain. Real users/tasks/projects are
  // created through the app, or provisioned by editing this seed before running it.
  const hash = await hashPassword(DEMO_PASSWORD);
  await prisma.user.create({
    data: { name: 'SDC Dev', email: 'dev@sdc.dev', role: 'LEAD', departmentId: tech.id, passwordHash: hash },
  });

  console.log('Seed complete.');
  console.log(`Dev login: dev@sdc.dev / ${DEMO_PASSWORD} (dev/demo only — never seed a production DB)`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
