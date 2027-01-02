---
name: sdc-comms
description: How to work in the SDC Workspace repo — SDC_comms: setup, everyday commands, the test matrix, CI/CD gates, and the code conventions this codebase actually follows.
---

# SDC Workspace (SDC_comms) — working guide

Task/collaboration platform for a software development club: department-scoped task
management with subtasks and a review lifecycle, per-department announcements, and
participant-only realtime task discussions (Socket.IO). Roles (see
`server/src/lib/constants.ts`): `LEAD`, `CO_LEAD` (identical powers, own department
only) and `CORE_MEMBER`; legacy DB aliases `DEPT_LEAD`/`DEPT_CO_LEAD`/`MEMBER` are
normalized at the session boundary — raw Prisma queries must use
`LEAD_TEAM_ROLE_VALUES` to include them.

## Stack & layout

- `server/` — Express + TypeScript (CommonJS), Prisma, Socket.IO, cookie-session auth
  (bcryptjs), zod. Product DB: PostgreSQL; a derived SQLite schema
  (`server/scripts/make-sqlite-schema.mjs`) powers the demo DB and tests only.
- `client/` — React 18 + Vite + TypeScript (ESM), react-router-dom, hand-written CSS.
- `docs/` — `CONTRACT.md` (API/DTOs/permission matrix), `DECISIONS.md` (V1 assumptions),
  `ci.md`, `AGENT_CONTEXT.md`.
- `scripts/` (root) — `validate-artifacts.mjs` (CD artifact checksums + metadata),
  `health-check.mjs` (post-deploy `/api/health` polling).
- Root `package.json` orchestrates everything; `server/src/generated/` (BOTH Prisma
  clients) and `server/prisma/*.db` are gitignored.

## First-time setup

```bash
npm run setup:demo
```

End-to-end: `install-all` (npm install in root + `server/` + `client/`) →
`server` `generate:all` (derives `prisma/schema.sqlite.prisma`, generates BOTH clients
into gitignored `server/src/generated/`: `client` = PostgreSQL, `client-test` = SQLite)
→ `demo:push` (force-reset `server/prisma/demo.db`) → `demo:seed` (demo data, password
`password123`). For a real PostgreSQL instead: `npm run setup` (`db:push` + `db:seed`
against `server/.env` `DATABASE_URL`).

**Why generation must come first:** `server/src/db.ts` imports both generated clients
and exits with an actionable message if either is missing — on a fresh clone, lint,
typecheck, test and build all fail with "cannot find module" until `generate:all` (or
`test:prepare`, which runs it) has run. Never commit anything into
`server/src/generated/`.

## Everyday commands

Run at the repo root (each delegates to `npm --prefix server/client`):

| Command | Effect |
|---|---|
| `npm run dev` | API on :3000 + Vite dev server on :5173 (proxies `/api` + `/socket.io`) |
| `npm run dev:demo` | Same, API on the SQLite demo DB |
| `npm test` | Server suite (SQLite) + client component suite |
| `npm run lint` / `npm run typecheck` | ESLint / `tsc --noEmit`, both packages |
| `npm run verify` | lint + typecheck + both test suites + build — run before every push |
| `npm run build` / `npm run audit` | client build + server build / runtime `npm audit` (fails on high/critical) |

Per-package: `npm --prefix server run <script>` (`generate:all`, `test`, `test:pg`,
`test:prepare`, `demo:push`, `demo:seed`, `db:push`, `db:seed`, `db:migrate`, `db:studio`,
`dev`, `dev:demo`, `lint`, `typecheck`, `build`, `audit`); `npm --prefix client run
<script>` (`dev`, `build`, `preview`, `test`, `lint`, `typecheck`, `audit`).

## Test matrix

- **Server, SQLite (default):** `npm --prefix server test`. `test:prepare` regenerates
  both clients and force-resets a throwaway `server/prisma/test.db`;
  `server/vitest.config.ts` pins `SDC_USE_SQLITE=1` + `DATABASE_URL=file:./test.db` so
  an ambient `DATABASE_URL` cannot hijack the run. Files run sequentially (shared DB).
- **Server, PostgreSQL:** `npm --prefix server run test:pg` (`cross-env
  SDC_USE_SQLITE=0 vitest run`). Needs a reachable PostgreSQL: export `DATABASE_URL`
  (honored only in this mode) and push the product schema first
  (`npx prisma db push --schema prisma/schema.prisma`). Same suite as SQLite — this is
  what CI runs against a `postgres:16` service container.
- **Client:** `npm --prefix client test` — Vitest + React Testing Library (jsdom).

## CI/CD (`.github/workflows/`)

CI runs on every PR and push to `main` — eight jobs:

1. **Server Quality Gate** — server `npm ci`, prisma validate, `generate:all` +
   generation check, lint, typecheck, test (SQLite), build.
2. **Client Quality Gate** — client `npm ci`, lint, typecheck, component tests, build.
3. **PostgreSQL Integration Tests** — same server suite against a real `postgres:16`
   service container via `test:pg`.
4. **Clean-Install Setup Verification** — `npm run setup:demo` from a bare checkout,
   then `test:prepare` alone must regenerate both clients.
5. **Security Audit** — `npm audit --omit=dev --audit-level=high` on both packages
   (runtime tree only; full-tree report is informational).
6. **CodeQL Security Analysis** — static analysis (`javascript-typescript`), SARIF upload.
7. **Dependency Review** — PRs only; fails on high/critical vulnerabilities newly
   introduced by the PR's dependency diff.
8. **Secret Scanning** — gitleaks over the FULL git history (`fetch-depth: 0`).

Branch protection currently requires five: **Server Quality Gate, Client Quality Gate,
Security Audit, CodeQL Security Analysis, Secret Scanning** (enforce-admins on, no
force pushes/deletions). The other three run on every PR but are not yet required.

CD runs on pushes to `main`: **verify** (both quality gates) → **package** (production
builds; uploads artifact `sdc-workspace-dist` with `deploy/metadata.json` sha256
checksums) → **deployment-readiness** (re-validates the artifact byte-for-byte).
Deployment is a MANUAL handoff (no hosting target/credentials in this repo); after
deploying, dispatch the CD workflow with `base_url` to run the post-deployment
`/api/health` check.

## Conventions this codebase actually follows (cite-checked examples)

- **zod validation on every route, with max-length caps** — e.g. `createTaskSchema`
  (`server/src/routes/tasks.ts`): titles ≤200, descriptions ≤10 000, id lists ≤100;
  message bodies ≤2000 (`messages.ts`); tag names ≤60 + 6-digit-hex colors (`tags.ts`).
- **Exactly-once state transitions via conditional same-value UPDATEs** —
  `updateMany({ where: { id, status: <expected> }, data: { status: <next> } })` then
  `count === 0` → 409; never read-then-write. See task approve/submit/reject/
  submit-assignment, the coordinator `PUT` (ACTIVE-assignment gate), and every subtask
  transition (`subtasks.ts`); also the ACTIVE-assignee gate inside subtask creation.
- **Generation guards on async fetches** — `useData` in `client/src/hooks.ts` bumps a
  generation ref on every effect run; only the current generation may commit state, so
  a slow response for a superseded query can never clobber newer data.
- **Best-effort post-commit side effects** — socket emits (`pushToTask`, `emitTaskUpdate`,
  `emitNotificationRows`) and assignment emails run strictly AFTER the transaction and
  are `.catch()`-logged; they can never fail a committed mutation (see the ends of the
  task/subtask/message routes).
- **In-transaction re-verification of cross-row invariants** — tag existence re-checked
  inside the create/patch transaction (a tag deleted mid-flight rolls the whole write
  back), project-must-match-department checks, assignee/subtask-assignee ACTIVE checks.
- **Dual-provider gotchas** — SQLite `LIKE` is ASCII-case-insensitive, PostgreSQL's
  is case-sensitive, so plain `contains` behaves differently per provider. The task
  search filter (`tasks.ts` `GET /`) branches on `env.useSqlite`: plain `contains`
  on SQLite, `mode: 'insensitive'` (ILIKE) on PostgreSQL — `mode` is
  PostgreSQL-only and would be rejected by the SQLite client, so never send it
  unconditionally. Status values are plain strings validated by zod (no Prisma
  enums), keeping both schemas identical.

## Security posture

- **Never commit secrets** — gitleaks scans the full git history in CI; a leaked token
  in an old commit fails the build even after you "remove" it. If secret scanning goes
  red: rotate the credential first, then clean up (history on `main` cannot be
  rewritten).
- The CI Security Audit gates the **runtime** dependency tree (`--omit=dev`,
  `--audit-level=high`) of both packages; dev-tooling advisories are informational.
- All GitHub Actions are pinned to commit SHAs (tags noted in comments).
- Production boot is fail-fast (`server/src/env.ts`): `NODE_ENV=production` requires a
  `postgres://` `DATABASE_URL`, a non-placeholder `SESSION_SECRET` (≥32 chars) and `CORS_ORIGINS`.

## Where to read more

`docs/ci.md` (CI/CD details, branch protection, failure triage) · `docs/CONTRACT.md`
(API, DTOs, permission matrix, socket events) · `docs/DECISIONS.md` (V1 assumptions) ·
`CONTRIBUTING.md` (PR workflow) · `README.md` (features, env vars, demo accounts).
