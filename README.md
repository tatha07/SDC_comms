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
| Announcements | Per-department only (leads/co-leads, own department), pinned items, audience notifications; club-wide creation removed — the seeded legacy club-wide item is display-only |
| Notifications | In-app for all relevant events; **email sent only when a task is assigned** |
| Dashboard | Role-adaptive: leads/co-leads (own-department stats + per-department progress across ALL departments for supervision), core members (assigned / in hand / completed / deadlines) |
| Projects | Lightweight grouping with milestones and per-task deadlines |
| Theme | Dark/light mode toggle persisted per user (default follows system); solid purple-tinted palette, no gradients |
| Boot screen | Pixel dot-matrix decoder loading animation ported from the club's Loading-animation-for-sdc repo; ~3.5s, shown once per full page load, click/Esc to skip |
| Tests | 73 backend tests + 25 client component tests (Vitest + React Testing Library) covering auth, the permission matrix incl. lead/co-lead parity, full task lifecycle, subtask review loop, rejection, discussions, deadline scan, and role-dependent UI (New Task / Delete visibility) |

## 2. Project structure

```
SDC_comms/
├── docs/
│   ├── CONTRACT.md          # engineering contract: API, DTOs, permission matrix, state machines
│   ├── DECISIONS.md         # documented assumptions (read this for V1 edge-case behaviour)
│   └── AGENT_CONTEXT.md     # working conventions for contributors
├── server/                  # Express + TypeScript API
│   ├── prisma/schema.prisma # PostgreSQL product schema
│   ├── prisma/seed.ts       # demo data (16 users, 4 departments, tasks, projects, announcements)
│   ├── scripts/make-sqlite-schema.mjs  # derives the SQLite test/demo schema
│   └── src/
│       ├── app.ts / index.ts          # express assembly + http + socket.io bootstrap
│       ├── db.ts                      # prisma client (postgres product / sqlite variant)
│       ├── routes/                    # auth, users, departments, tags, tasks, subtasks,
│       │                             #  projects, announcements, messages, notifications, dashboard
│       ├── services/                 # tasks workflow rules, notifications, email, realtime,
│       │                             #  deadline scanner
│       ├── lib/                      # auth middleware, participants, serializers, constants
│       ├── sockets/                  # socket.io handlers (rooms + participant checks)
│       └── tests/                    # vitest suites (73 tests)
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
| `SESSION_SECRET` | Cookie signing secret — **change in production** | dev fallback |
| `APP_URL` | Public URL used in notification links + assignment emails | `http://localhost:3000` |
| `PORT` | HTTP port | `3000` |
| `SMTP_HOST/PORT/USER/PASS/FROM` | Optional SMTP for **assignment emails only** — when `SMTP_HOST` is empty, emails are logged and skipped | empty |

## 7. Database setup

The product runs on PostgreSQL:

```bash
# 1. Create a database (any name, e.g. sdc_workspace) in your Postgres instance.
# 2. Point server/.env DATABASE_URL at it, then:
cd server
npm run db:push        # or: npx prisma migrate dev --name init for migrations
npm run db:seed        # demo data (WARNING: wipes existing data)
```

For **local demo/tests without a Postgres server** the repo derives a SQLite variant of the identical
schema automatically (`SDC_USE_SQLITE=1` + `DATABASE_URL=file:...`):

```bash
cd server
npm run demo:generate  # generate the SQLite client variant
npm run demo:push      # reset demo.db
npm run demo:seed      # seed demo data
```

## 8. Run locally

```bash
# install everything (root scripts orchestrate server/ + client/)
npm run install-all

# --- Option A: production-style (one origin) ---
npm --prefix client run build       # build the SPA
cd server && npm run build         # build the API (dist/)
node dist/index.js                 # serves API + SPA + Socket.IO on :3000

# --- Option B: development with hot reload ---
npm run dev:server                 # API on :3000
npm run dev:client                 # Vite dev server on :5173 (proxies /api + /socket.io)

# --- SQLite demo mode (no Postgres needed) ---
cd server && npm run demo:generate && npm run demo:push && npm run demo:seed
SDC_USE_SQLITE=1 DATABASE_URL=file:./demo.db npm run dev
```

## 9. Demo accounts (seeded)

Password for every account: **`password123`**

| Email | Role |
|---|---|
| tech.lead@sdc.dev / tech.colead@sdc.dev | Technical lead + co-lead (Riya Sharma / Vikram Singh) |
| design.lead@sdc.dev / design.colead@sdc.dev | Design lead + co-lead (Ishita Rao / Tara Sen) |
| events.lead@sdc.dev / events.colead@sdc.dev | Events & Operations lead + co-lead (Karan Patel / Ravi Kumar) |
| content.lead@sdc.dev / content.colead@sdc.dev | Content & Media lead + co-lead (Sneha Iyer / Diya Menon) |
| arjun@sdc.dev / priya@sdc.dev / dev@sdc.dev | Technical core members (Arjun is a task coordinator in the seed) |
| neha@sdc.dev / rohan@sdc.dev | Design core members |
| ananya@sdc.dev / aditya@sdc.dev / meera@sdc.dev | Events / Content core members |

Departments: Technical, Design, Events & Operations, Content & Media. The login screen offers
one-click demo logins for convenience in development.

## 10. Tests

```bash
cd server && npm test          # 73 API/workflow tests (self-contained SQLite)
cd client && npm test          # 25 component tests (Vitest + React Testing Library)
```

The full local gate (lint + typecheck + both test suites + build across both packages) is `npm run verify` — run it
before pushing; the same checks gate every PR in CI, alongside security checks (`npm run audit` locally; CodeQL,
dependency review and history-wide secret scanning in CI — see `docs/ci.md` and `CONTRIBUTING.md`).

Server suites (vitest, against the derived SQLite schema — no Postgres needed):

- `tasks.workflow.test.ts` — full group-task lifecycle (create → coordinate → subtasks → accept →
  submit → approve → COMPLETED) and the auto-review path for subtask-less tasks
- `permissions.test.ts` — role boundaries (core member can't create, lead can't cross departments,
  lead/co-lead can delete tasks and change coordinators in their own department, only creator
  approves, coordinator can't approve/edit parent, email-only-on-assignment, …)
- `permissions.matrix.test.ts` — permission-matrix regressions: full created-state assertions for
  lead/co-lead creation, cross-department PATCH/subtask/assignee blocks, unauthenticated mutations,
  and live session role tracking (promotion/demotion takes effect without re-login)
- `subtasks.review.test.ts` — subtask delegation/validation/accept/request-changes/resubmit loops
- `discussions.test.ts` — participant-only access, replies, mentions, unread counts
- `platform.test.ts` — roster/departments/tags/announcements visibility + notifications
- `deadline.test.ts` — 48h deadline scan with dedupe

Client suites pin the role-dependent UI: New Task visibility for LEAD/CO_LEAD (absent for CORE_MEMBER
and while authentication resolves), department defaulting + locking on the create form, department-page
New Task authority, and the contextual Delete action (own-department tasks only, confirmation, single
request, success/failure toasts, list refresh).

Realtime was additionally verified live (participant room join, outsider rejection, live message
delivery) and the whole flow was exercised end-to-end in a browser walkthrough.

## 11. Build results

- `server`: `npm run build` → clean `tsc` output + generated client into `dist/`
- `client`: `npm run build` → Vite production bundle (~433 kB JS / 43 kB CSS; the boot screen adds the `motion` animation library)
- `npx tsc --noEmit` clean on both packages; both test suites green (73 server + 25 client tests)

## 12. Known limitations / open decisions (product-owner input wanted)

- **Account provisioning** is deliberately absent (V1 brief defers it): users are seeded or created
  directly in the DB; roles/department changes need a script or SQL today.
- Club-wide announcement creation is removed (403): leads/co-leads publish only for their own
  department; the seeded legacy club-wide welcome item is display-only.
- Projects are informational grouping (no per-milestone task roll-up); discussion is text-only
  (no attachments); no i18n; English UI only.
- Deadline reminders fire hourly for ≤48h deadlines and are deduped per user+task; there is no
  digest/aggregate email (by design — email is assignment-only).
- Coordinator cannot reject their own assignment (documented in `DECISIONS.md #6`).
- Session is a signed cookie (stateless): revoking a user requires deleting their cookie secret or
  rotating `SESSION_SECRET`; long-lived DB sessions are a V2 candidate.
- See `docs/DECISIONS.md` for every V1 assumption in detail.
