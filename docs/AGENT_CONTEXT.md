# Agent Working Context — SDC Workspace

Working notes for humans and AI agents contributing to **SDC Workspace** — the task-management,
announcements and realtime-discussion platform for a software development club. Everything below
is verified against this repository; start with `SKILL.md` at the repo root for the practical
how-to, and treat `docs/CONTRACT.md` as the single source of truth for the API, DTOs, permission
matrix, status machines and socket events.

## What this is

- **server/** — Node.js + Express + TypeScript (CommonJS), Prisma ORM, Socket.IO, cookie-session
  auth (bcryptjs), zod validation. Product database: PostgreSQL. An auto-derived SQLite variant
  (`server/scripts/make-sqlite-schema.mjs` → gitignored `server/prisma/schema.sqlite.prisma`) is
  used only for the demo database and the test suite.
- **client/** — React 18 + TypeScript + Vite (ESM), react-router-dom, socket.io-client,
  hand-written CSS design system (no UI framework). Component tests use Vitest + React Testing
  Library (jsdom).
- **Roles** (server/src/lib/constants.ts): `LEAD`, `CO_LEAD`, `CORE_MEMBER`. Legacy DB aliases
  (`DEPT_LEAD`, `DEPT_CO_LEAD`, `MEMBER`) are normalized by `normalizeRole()` at the session
  boundary, but raw Prisma queries must include them (`LEAD_TEAM_ROLE_VALUES`). Every user belongs
  to exactly one department; leads/co-leads are department-scoped, with identical powers.

## Repo layout

```
SDC_comms/
├── SKILL.md               # practical "how to work here" (commands, gates, conventions)
├── package.json           # root orchestrator: install-all, setup(:demo), dev(:demo), test, verify, …
├── scripts/               # CD support: validate-artifacts.mjs (checksums + metadata), health-check.mjs
├── docs/                  # CONTRACT.md, DECISIONS.md, ci.md (this file lives here too)
├── server/                # Express API: src/routes, src/services, src/lib, src/sockets, src/tests
│   ├── prisma/schema.prisma   # PostgreSQL product schema
│   └── src/generated/         # BOTH Prisma clients — GITIGNORED, must be generated (see below)
└── client/                # React SPA: src/pages, src/components, src/hooks.ts, src/api.ts, src/types.ts
```

## The one gotcha: generated Prisma clients

`server/src/generated/` (`client` = PostgreSQL, `client-test` = SQLite variant) is gitignored — a
fresh clone has neither, and `server/src/db.ts` imports both. Nothing works until they exist:

```bash
npm run setup:demo        # one command: install-all → generate BOTH clients → push + seed SQLite demo.db
```

`npm --prefix server test` also self-prepares (`test:prepare` regenerates both clients and
force-resets a throwaway `server/prisma/test.db`). Any fresh clone must run `generate:all`
(or a script that runs it) before lint, typecheck, test or build.

## Everyday commands (root package.json)

| Command | What it does |
|---|---|
| `npm run setup:demo` | Install everything, generate both clients, push + seed `server/prisma/demo.db` (SQLite) |
| `npm run setup` | Same but against the PostgreSQL `DATABASE_URL` (`db:push` + `db:seed`) |
| `npm run dev` / `npm run dev:demo` | API on :3000 + Vite on :5173 (proxies `/api` + `/socket.io`); demo variant runs the API on SQLite |
| `npm test` | Server suite (SQLite) then client component suite |
| `npm run lint` / `npm run typecheck` | ESLint / `tsc --noEmit` for both packages |
| `npm run verify` | lint + typecheck + both test suites + build — run before pushing |
| `npm run build` / `npm run audit` | client build then server build / runtime `npm audit` for both packages |

Per-package equivalents: `npm --prefix server run …` — `server/package.json` also defines
`generate:all`, `test`, `test:pg`, `test:prepare`, `demo:push`, `demo:seed`, `db:push`,
`db:seed`, `db:migrate`, `db:studio`, `dev`, `dev:demo` (plus `lint`, `typecheck`, `build`,
`audit`); `npm --prefix client run …` — `dev`, `build`, `preview`, `test`, `lint`, `typecheck`.

## Test story

- **Server (default, SQLite):** `npm --prefix server test` — `test:prepare` regenerates both
  clients and force-resets `file:./test.db`; `server/vitest.config.ts` pins `SDC_USE_SQLITE=1` +
  `DATABASE_URL=file:./test.db` so an ambient `DATABASE_URL` can never hijack the run. Test files
  run one at a time (`fileParallelism: false` — they share one database).
- **Server (real PostgreSQL):** `npm --prefix server run test:pg` = `cross-env SDC_USE_SQLITE=0
  vitest run` — needs a reachable PostgreSQL: set `DATABASE_URL` yourself and push the product
  schema first (`npx prisma db push --schema prisma/schema.prisma`). This is what CI's
  PostgreSQL Integration Tests job runs.
- **Client:** `npm --prefix client test` — Vitest + React Testing Library component tests in
  `client/src/pages/__tests__/` and `client/src/components/__tests__/` (jsdom, fetch stub).

## CI/CD gates

CI (`.github/workflows/ci.yml`) runs on every PR and push to `main` with eight jobs —
`Server Quality Gate`, `Client Quality Gate`, `PostgreSQL Integration Tests`,
`Clean-Install Setup Verification`, `Security Audit`, `CodeQL Security Analysis`,
`Dependency Review` (PRs only), `Secret Scanning`. Branch protection currently requires five of
them (`Server Quality Gate`, `Client Quality Gate`, `Security Audit`, `CodeQL Security Analysis`,
`Secret Scanning`); the other three run on every PR but are not yet required.

CD (`.github/workflows/cd.yml`) runs on pushes to `main`: verify → package (artifact
`sdc-workspace-dist` with `deploy/metadata.json` checksums) → deployment-readiness. Deployment
itself is a manual handoff; afterwards dispatch the workflow with a `base_url` to run the
post-deployment health check. Details, failure triage and the exact required-check commands:
`docs/ci.md`.

## Where to read more

- `SKILL.md` (repo root) — setup, commands, conventions that actually exist in this codebase.
- `docs/CONTRACT.md` — API, DTOs, permission matrix, status machines, socket events.
- `docs/DECISIONS.md` — documented V1 product assumptions.
- `docs/ci.md` — CI/CD jobs, branch protection, reading a failure.
- `CONTRIBUTING.md` / `README.md` — contribution workflow, feature and security overview.
