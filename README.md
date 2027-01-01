# SDC Workspace

[![CI](https://github.com/tatha07/SDC_comms/actions/workflows/ci.yml/badge.svg)](https://github.com/tatha07/SDC_comms/actions/workflows/ci.yml)

Internal task-management and collaboration platform for the **Software Development Club (SDC)** — V1.

Every member sees what is happening across the club. Department leads and co-leads run their own
department — they create and assign tasks, publish announcements and review work — while supervising
all club projects; core members own their assignments and subtasks; and all communication stays
contextual: task discussions and announcements, never a general chat.

![Stack](https://img.shields.io/badge/React_18-Vite_5_TS-blue) ![API](https://img.shields.io/badge/Express-TypeScript-green) ![DB](https://img.shields.io/badge/Prisma-PostgreSQL-informational) ![RT](https://img.shields.io/badge/Socket.IO-realtime-purple)

---

## 1. What is implemented

| Area | Details |
|---|---|
| Auth | Email + password (bcrypt), signed cookie sessions, protected routes, backend authorization on every mutation |
| Roles | LEAD, CO_LEAD, CORE_MEMBER — leads/co-leads are the department authority (identical powers, own department only; no club-wide management role); all enforced server-side (see permission matrix below) |
| Departments | Fixed single-department membership; every user belongs to exactly one department |
| Tasks | Create/assign (individual or group), optional coordinator, optional inline responsibilities, tags, optional deadline, optional project; lead/co-lead delete from the listings and department page as well as the detail page (own department only) |
| Leadership UX | New Task action on the tasks page, sidebar and own-department page for leads AND co-leads; delete controls only where the server would accept them |
| Lifecycle | ASSIGNED → IN_PROGRESS → UNDER_REVIEW → COMPLETED / CHANGES_REQUESTED, with final approval **only** by the original assigner |
| Subtasks | Coordinator (or creator) delegates, reassigns, accepts or requests changes; unassigned subtasks block review submission |
| Rejection | Member rejects own assignment with mandatory reason; others continue; rejecter's subtasks become unassigned |
| Discussions | Per-task text chat with replies, live Socket.IO delivery, participant-only access (backend-enforced), unread counts, @Full Name mentions |
| Announcements | Per-department (leads/co-leads, own department; the dev account may publish for any department), pinned items, audience notifications; club-wide creation removed |
| Notifications | In-app for all relevant events; **email sent only when a task is assigned** |
| Dashboard | Role-adaptive: leads/co-leads (own-department stats + per-department progress across ALL departments for supervision), core members (assigned / in hand / completed / deadlines) |
| Projects | Lightweight grouping with milestones and per-task deadlines |
| Theme | Dark/light mode toggle persisted per user (default follows system); solid purple-tinted palette, no gradients |
| Boot screen | Pixel dot-matrix decoder loading animation ported from the club's Loading-animation-for-sdc repo; ~3.5s, shown once per full page load, click/Esc to skip |
| Tests | 177 backend tests + 52 client tests (Vitest + React Testing Library) covering auth, sessions, login rate limiting, the permission matrix incl. lead/co-lead parity and legacy role normalization, the dev-account scope, full task lifecycle, transactional/concurrent task creation (idempotency keys, rollback), subtask review loop, rejection, discussions, deadline scan with dedupe, pagination, data integrity, socket auth/rooms, the setup contract, and role-dependent UI (New Task / Delete visibility, realtime, retry states). The same server suite runs against SQLite locally AND against a real PostgreSQL 16 service container in CI |

## 2. Project structure

```
SDC_comms/
├── docs/
│   ├── CONTRACT.md          # engineering contract: API, DTOs, permission matrix, state machines
│   ├── DECISIONS.md         # documented assumptions (read this for V1 edge-case behaviour)
│   └── AGENT_CONTEXT.md     # working conventions for contributors
├── server/                  # Express + TypeScript API
│   ├── prisma/schema.prisma # PostgreSQL product schema
│   ├── prisma/seed.ts       # provisions the 4 real departments + ONE dev account (no mock data)
│   ├── scripts/make-sqlite-schema.mjs  # derives the SQLite test/demo schema
│   ├── scripts/copy-generated.mjs      # copies generated clients into dist/ on build (cross-platform)
│   └── src/
│       ├── app.ts / index.ts          # express assembly + http + socket.io bootstrap
│       ├── db.ts                      # prisma client (postgres product / sqlite variant)
│       ├── routes/                    # auth, users, departments, tags, tasks, subtasks,
│       │                             #  projects, announcements, messages, notifications, dashboard
│       ├── services/                 # tasks workflow rules, notifications, email, realtime,
│       │                             #  deadline scanner
│       ├── lib/                      # auth middleware, participants, serializers, constants
│       ├── sockets/                  # socket.io handlers (rooms + participant checks)
│       └── tests/                    # vitest suites (177 tests, SQLite + PostgreSQL)
└── client/                  # React 18 + Vite SPA
    └── src/
        ├── auth.tsx, api.ts, socket.ts, hooks.ts, types.ts
        ├── components/     # design-system components (Button, Modal, ConfirmModal, TagPicker, UserPicker…)
        ├── pages/          # Login, Dashboard, Tasks, TaskCreate, TaskDetail, Departments,
        │                   #  DepartmentDetail, Announcements, Notifications, Projects
        ├── test/           # component-test harness (fetch stub + fixtures)
        └── styles/         # design tokens + component styles (hand-written CSS)
```

Repo-level `scripts/` hold the CD support tooling: `validate-artifacts.mjs` (artifact structure + sha256 checksums + build metadata) and `health-check.mjs` (post-deployment `/api/health` polling) — see `docs/ci.md`.

## 3. Database schema overview

`server/prisma/schema.prisma` (PostgreSQL):

- **Department** (id, name, slug) — membership anchor
- **User** (email unique, passwordHash, role, departmentId — required, exactly one)
- **Tag** (name unique, color) + **TaskTag** / **SubtaskTag** joins (free-form tags)
- **Task** — title, description, departmentId, createdById (original assigner), coordinatorId?,
  status (`ASSIGNED|IN_PROGRESS|UNDER_REVIEW|CHANGES_REQUESTED|COMPLETED`), deadline?, projectId?
- **TaskAssignment** — unique(taskId, userId), status `ACTIVE|SUBMITTED|REJECTED`, rejectionReason?
- **Subtask** — taskId, title, assigneeId? (nullable = unassigned), status
  (`ASSIGNED|IN_PROGRESS|SUBMITTED|ACCEPTED|CHANGES_REQUESTED`), deadline?, createdById
- **Message** (taskId, authorId, body, parentId? — replies), **TaskReadState** (unread tracking)
- **TaskActivity** — immutable history of every meaningful transition
- **Announcement** (authorId, departmentId null=legacy club-wide, pinned) — creation is own-department only
- **Notification** (userId, type, taskId?/announcementId?, read)
- **Project** + **Milestone** (light grouping)

Status values are validated application-side (zod) instead of DB enums so the identical schema can run
on the SQLite test variant — see `DECISIONS.md #14`.

## 4. API overview

All endpoints under `/api`, cookie session auth, JSON bodies, errors as `{ "error": "…" }`.

- `POST /auth/login` · `POST /auth/logout` · `GET /auth/me`
- `GET /departments` · `GET /users?departmentId=` · `GET /tags` · `POST /tags` (leads/co-leads)
- `GET /tasks` (filters: departmentId, status, tagId, q, assigneeId, mine, projectId)
- `POST /tasks` (leads/co-leads, own department only; emails + notifies each assignee)
- `GET/PATCH/DELETE /tasks/:id` (PATCH: creator only; DELETE: creator or lead/co-lead of the task's department — linked notifications purged, no deletion notification)
- `POST /tasks/:id/assignees` · `DELETE /tasks/:id/assignees/:userId` (creator) · `PUT /tasks/:id/coordinator` (creator or lead/co-lead of the task's department — change or abolish the coordinator)
- `POST /tasks/:id/submit-assignment` (member's "mark my work complete" on subtask-less tasks)
- `POST /tasks/:id/submit` (coordinator — requires all subtasks ACCEPTED)
- `POST /tasks/:id/approve` / `POST /tasks/:id/request-changes` (creator only)
- `POST /tasks/:id/reject` (own assignment, mandatory reason)
- `GET /tasks/:id/activity` · `POST /tasks/:id/read`
- `POST /tasks/:id/subtasks` · `PATCH/DELETE /subtasks/:id` · `POST /subtasks/:id/submit|accept|request-changes`
- `GET/POST /tasks/:id/messages` · `GET /tasks/:id/unread` (participants only)
- `GET/POST /announcements` (POST: leads/co-leads, own department only — club-wide creation removed, 403) · `GET /notifications` + read endpoints · `GET/POST /projects` (+ milestones)
- `GET /dashboard` (role-adaptive: leads/co-leads get own-department stats + all-department progress)

Socket.IO: `task:join`/`task:leave` (participant-checked) → rooms `task:{id}`;
server pushes `notification:new` (room `user:{id}`), `task:message:new`, `task:update`.

Full request/response shapes: **docs/CONTRACT.md**.

## 5. Authentication & permission model

- Signed stateless cookie session (`cookie-session`), bcrypt password hashing, no public
  registration (accounts are seeded/provisioned — the V1 brief defers the account-creation policy).
- Backend enforcement on every route: LEAD/CO_LEAD operate only in their own department
  (create/assign, announcements, review) and can additionally delete any task in their department and
  change or abolish (clear) any task's coordinator — even tasks created by someone else; they also
  supervise all club projects (read everything; dashboard shows own-department stats plus
  per-department progress for ALL departments). CORE_MEMBERs can only act on their own
  assignments/subtasks; the original assigner edits/approves/request-changes the parent (deletion and
  coordinator changes: creator OR lead/co-lead of the task's department); coordinators manage
  subtasks but can never approve the parent; discussions are visible to participants only;
  cross-department tasks are read-only for outsiders.
- The full matrix is in `docs/CONTRACT.md → Permission matrix`; invariants are test-covered
  (`server/src/tests/permissions.test.ts`).

## 6. Environment variables

`server/.env` (see `server/.env.example`):

| Variable | Purpose | Default |
|---|---|---|
| `DATABASE_URL` | PostgreSQL connection (product). `file:./demo.db` for the SQLite demo/test variant | — |
| `SDC_USE_SQLITE` | Set to `1` to run the SQLite-generated client instead of PostgreSQL — done automatically by the demo/test scripts (`demo:push`, `demo:seed`, `dev:demo`, `test:prepare`) | unset |
| `SESSION_SECRET` | Cookie signing secret — **required in production** (≥ 32 random chars; the server refuses to boot in production with the dev default or a short value) | dev fallback |
| `CORS_ORIGINS` | **Required in production** — comma-separated browser origins allowed to open Socket.IO handshakes, e.g. `https://workspace.example.com` (dev also allows `localhost:3000/5173/4173` + `127.0.0.1` variants) | empty |
| `TRUST_PROXY` | Set to `1` when running behind exactly one reverse-proxy hop (see the production notes below) | `0` |
| `LOGIN_RATE_LIMIT_MAX` | Failed-login attempts per window before `429` (per source IP **and** per email, whichever trips first) | `10` |
| `LOGIN_RATE_LIMIT_WINDOW_MS` | Rate-limit window length in milliseconds | `900000` (15 min) |
| `APP_URL` | Public URL used in notification links + assignment emails; always allowlisted for sockets | `http://localhost:3000` |
| `PORT` | HTTP port | `3000` |
| `SMTP_HOST/PORT/USER/PASS/FROM` | Optional SMTP for **assignment emails only** — when `SMTP_HOST` is empty, emails are logged and skipped | empty |

### Production & security hardening

With `NODE_ENV=production` the server **fails fast at boot** (exit 1, one actionable error
listing every violation) unless all of these hold — misconfigurations can never silently
degrade security:

- `SESSION_SECRET` is set, is **not** the built-in dev default, and is **≥ 32 characters**
  (forgeable session cookies are a total auth bypass: `openssl rand -base64 48`).
- `DATABASE_URL` is set and starts with `postgres://` / `postgresql://` — `file:` SQLite
  URLs are demo/test only and are rejected.
- `CORS_ORIGINS` is set. The Socket.IO handshake accepts only those origins (plus
  `APP_URL`), rejects every other `Origin` header with a failed handshake, and reflects the
  exact origin with credentials. Same-origin requests without an `Origin` header are
  accepted. In production the dev localhost origins are **not** allowlisted.

Runtime hardening applied in every environment (see `server/src/tests/security.test.ts`,
`rate-limit.test.ts`, `socket.test.ts`):

- Session cookies (`sdc_session`) are `HttpOnly` + `SameSite=Lax`, `Secure` in production,
  one shared config (`lib/session.ts`) for HTTP and Socket.IO handshakes.
- `POST /api/auth/login` is rate-limited (fixed window, in-memory): **failed** logins are
  counted per source IP *and* per normalized email; the next attempt after the threshold
  gets `429` + `Retry-After` and a generic message. A successful login resets that email's
  counter (a human who mistyped recovers) but never the IP counter (a holder of one valid
  password cannot spray other accounts). Threshold crossings and blocked attempts are
  logged as `[security]` lines with email + IP + counts — never passwords.
- Security headers on every response: `X-Content-Type-Options: nosniff`,
  `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`; plus
  `Strict-Transport-Security: max-age=31536000; includeSubDomains` **only** in production
  (dev/demo run on plain HTTP). `x-powered-by` stays disabled. No CSP yet — it needs a full
  audit of the SPA bundle first (see limitations).
- Unmatched `/api/*` (and stray methods) return a JSON `404 {"error":"Not found"}` instead
  of Express's default HTML page.
- Socket handshakes must carry a valid signed session cookie whose user still exists;
  every failure path answers `Unauthorized` immediately (no hanging handshakes), and
  rejected handshakes are logged with a reason code.
- Login responses are **timing-equalized**: unknown emails burn the same bcrypt cost as
  wrong passwords, so response latency cannot reveal which emails have accounts.
- Losing task participation (assignment rejected/removed, coordinator cleared) revokes
  **live** Socket.IO room membership after the commit — a revoked member stops receiving
  discussion events on already-open sockets, not just on the next HTTP request.
- Placeholder-shaped `SESSION_SECRET`s (`change-me-…`, `example…`, anything containing
  "password") are rejected at production boot even when long enough — the example env
  file's old placeholder passed every check and was public in this repository.
- User-input length caps everywhere (titles 200, descriptions/notes ≤10000, message
  bodies 2000, id lists ≤100, tag names 60, tag colors must be 6-digit hex) — authenticated
  users cannot bloat club-wide lists, activity feeds, or notification bodies.
- `POST /api/auth/change-password` (current password required, same rate limiter as
  login) lets provisioned users replace a seeded password — until now a deployed
  account was stuck with a publicly known credential forever.

**Behind a reverse proxy (nginx & co.):** set `TRUST_PROXY=1` and forward
`X-Forwarded-For` + `X-Forwarded-Proto`. Without it, `req.ip` is the proxy address — every
user would share one rate-limit bucket — and because TLS terminates at the proxy while the
app speaks plain HTTP, the production `Secure` session cookie requires
`X-Forwarded-Proto: https` to be written at all. One hop is trusted; spoofed
`X-Forwarded-*` from clients is ignored when `TRUST_PROXY` is unset (the default).

## 7. Database setup

The generated Prisma clients — `server/src/generated/client` (PostgreSQL) and
`server/src/generated/client-test` (SQLite variant) — are **gitignored**; a fresh clone has
to generate them before anything can run. Both are created by one command:

```bash
cd server && npm run generate:all   # generates BOTH prisma clients
```

The one-command setup paths from the repository root (they install everything first):

```bash
npm run setup        # install-all → generate BOTH clients → db:push → db:seed (PostgreSQL)
npm run setup:demo   # install-all → generate BOTH clients → demo:push → demo:seed (SQLite demo.db)
```

> **Never run `db:seed` against a production database.** The seed wipes all data and
> provisions the four departments plus the single dev account (`dev@sdc.dev` /
> `password123`), which carries lead-team powers in **every** department (§9). Production
> accounts must be provisioned directly in the database with strong, unique passwords —
> members can then change their own via `POST /api/auth/change-password`. Production also
> requires `NODE_ENV=production` (see the environment checklist in §8) so the fail-fast
> configuration gate runs at boot.

The product runs on PostgreSQL — create a database (any name, e.g. `sdc_workspace`) in your
Postgres instance, point `server/.env` `DATABASE_URL` at it, then run `npm run setup` from the
root (or step by step inside `server/`):

```bash
npm run generate:all  # generate BOTH prisma clients (postgresql + sqlite variant)
npm run db:push       # or: npx prisma migrate dev --name init for migrations
npm run db:seed       # provisions departments + the dev account (WARNING: wipes existing data)
```

For **local demo/tests without a Postgres server** the repo derives a SQLite variant of the identical
schema automatically (the scripts set `SDC_USE_SQLITE=1` + `DATABASE_URL=file:./demo.db` for you —
all scripts are cross-platform, no shell env prefixes needed):

```bash
cd server
npm run demo:push     # reset prisma/demo.db (SQLite variant schema)
npm run demo:seed     # provision departments + dev account into SQLite
```

## 8. Run locally

```bash
# install everything (root scripts orchestrate server/ + client/)
npm run install-all

# --- Option A: production-style (one origin) ---
npm --prefix client run build       # build the SPA
cd server && npm run build         # build the API (dist/)
node dist/index.js                 # serves API + SPA + Socket.IO on :3000

# --- Option B: development with hot reload (one terminal, labeled output) ---
npm run dev                 # [api] Express on :3000 + [web] Vite on :5173 (proxies /api + /socket.io)
                            # both stop together (-k): one crash or Ctrl+C ends api and web

# --- SQLite demo mode (no Postgres needed) ---
npm run setup:demo          # seeds server/prisma/demo.db
npm run dev:demo            # [api] dev server on SQLite demo.db + [web] Vite
# server-only equivalent: npm --prefix server run dev:demo
```

## 9. Dev account (seeded)

The seed creates **exactly one account** — no mock users, tasks or projects. Everything
else in the app is real data: tasks, projects, announcements, discussions and
notifications all come from actual usage.

| Email | Role | Department |
|---|---|---|
| dev@sdc.dev (password: `password123`) | LEAD | Technical (acts in **all** departments) |

The dev account is the bootstrap login for development and demos: it holds lead-team
powers in **every** department — create tasks and projects in any department, publish
announcements for any department, participate in every task discussion, and a club-wide
leadership dashboard — so one quick login covers all four domains (Technical, Design,
Events & Operations, Content & Media). Regular LEAD/CO_LEAD users remain strictly
department-scoped (see docs/CONTRACT.md).

The login page's one-click quick-login button for this account appears in dev builds only
and is compiled out of production bundles, and the club-wide powers themselves are inert
whenever `NODE_ENV=production` — even a mistakenly seeded production database leaves the
account as a plain department lead. Any real deployment must not keep seeded credentials:
provision accounts with unique passwords, or have each user change theirs via
`POST /api/auth/change-password` immediately after first login. Real members are
provisioned through the seed script or directly in the database (there is no public
registration in V1).

## 10. Tests

```bash
cd server && npm test          # 177 API/workflow tests (self-contained SQLite, auto-prepared)
cd client && npm test          # 52 component/hook tests (Vitest + React Testing Library)
```

The full local gate (lint + typecheck + both test suites + build across both packages) is `npm run verify` — run it
before pushing; the same checks gate every PR in CI, alongside security checks (`npm run audit` locally; CodeQL,
dependency review and history-wide secret scanning in CI — see `docs/ci.md` and `CONTRIBUTING.md`).

CI additionally runs two end-to-end verification jobs: **PostgreSQL Integration Tests** (the same 177-test server
suite against a real `postgres:16` service container — the product provider — via `npm run test:pg`) and
**Clean-Install Setup Verification** (`npm run setup:demo` from a bare checkout, then `test:prepare` alone must
regenerate both gitignored Prisma clients).

Server suites (vitest; provider-agnostic — SQLite by default, PostgreSQL in the CI integration job):

- `tasks.workflow.test.ts` — full group-task lifecycle (create → coordinate → subtasks → accept →
  submit → approve → COMPLETED) and the auto-review path for subtask-less tasks
- `permissions.test.ts` — role boundaries (core member can't create, lead can't cross departments,
  lead/co-lead can delete tasks and change coordinators in their own department, only creator
  approves, coordinator can't approve/edit parent, email-only-on-assignment, …)
- `permissions.matrix.test.ts` — permission-matrix regressions: full created-state assertions for
  lead/co-lead creation, cross-department PATCH/subtask/assignee blocks, unauthenticated mutations,
  and live session role tracking (promotion/demotion takes effect without re-login)
- `integrity.test.ts` — transactional task creation with rollback, Idempotency-Key replay + concurrent
  duplicate submissions, duplicate approve requests, exactly-once concurrent transitions, task:deleted
- `subtasks.review.test.ts` — subtask delegation/validation/accept/request-changes/resubmit loops
- `discussions.test.ts` — participant-only access, replies, mentions, unread counts
- `platform.test.ts` — roster/departments/tags/announcements visibility + notifications
- `deadline.test.ts` — 48h deadline scan with dedupeKey dedupe (incl. overlapping scans)
- `roles.test.ts` — legacy role normalization + lead/co-lead permission parity
- `security.test.ts` — production env validation (incl. placeholder-secret rejection), session hardening, security headers, change-password lifecycle
- `rate-limit.test.ts` — login brute-force protection (per-IP and per-email buckets)
- `socket.test.ts` — socket authentication + task-room authorization + LIVE room revocation on losing participant status
- `pagination.test.ts` — list pagination/offset contract
- `sanity.test.ts` / `setup.test.ts` — health contract + setup contract (both generated clients)

Client suites pin the role-dependent UI: New Task visibility for LEAD/CO_LEAD (absent for CORE_MEMBER
and while authentication resolves), department defaulting + locking on the create form, department-page
New Task authority, and the contextual Delete action (own-department tasks only, confirmation, single
request, success/failure toasts, list refresh) — plus realtime socket handling, notification bell/dropdown,
auth-expiry handling, and API-failure/retry states.

Realtime was additionally verified live (participant room join, outsider rejection, live message
delivery) and the whole flow was exercised end-to-end in a browser walkthrough.

## 11. Build results

- `server`: `npm run build` → clean `tsc` output + generated client into `dist/`
- `client`: `npm run build` → Vite production bundle (~433 kB JS / 43 kB CSS; the boot screen adds the `motion` animation library)
- `npx tsc --noEmit` clean on both packages; both test suites green (177 server + 52 client tests)

## 12. Known limitations / open decisions (product-owner input wanted)

- **Account provisioning** is deliberately absent (V1 brief defers it): users are seeded or created
  directly in the DB; roles/department changes need a script or SQL today.
- Club-wide announcement creation is removed (403): leads/co-leads publish only for their own
  department (the seeded dev account may publish for any department); club-wide items that
  already exist in a database are display-only — the seed creates none.
- Projects are informational grouping (no per-milestone task roll-up); discussion is text-only
  (no attachments); no i18n; English UI only.
- Deadline reminders fire hourly for ≤48h deadlines and are deduped per user+task; there is no
  digest/aggregate email (by design — email is assignment-only).
- Coordinator cannot reject their own assignment (documented in `DECISIONS.md #6`).
- Session is a signed cookie (stateless): revoking a user requires deleting their cookie secret or
  rotating `SESSION_SECRET`; long-lived DB sessions are a V2 candidate.
- See `docs/DECISIONS.md` for every V1 assumption in detail.
