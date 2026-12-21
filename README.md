# SDC Workspace

Internal task-management and collaboration platform for the **Software Development Club (SDC)** — V1.

Every member sees what is happening across the club. Department leads assign and review work in their
department, management has club-wide authority, members own their assignments and subtasks, and all
communication stays contextual: task discussions and announcements, never a general chat.

![Stack](https://img.shields.io/badge/React_18-Vite_5_TS-blue) ![API](https://img.shields.io/badge/Express-TypeScript-green) ![DB](https://img.shields.io/badge/Prisma-PostgreSQL-informational) ![RT](https://img.shields.io/badge/Socket.IO-realtime-purple)

---

## 1. What is implemented

| Area | Details |
|---|---|
| Auth | Email + password (bcrypt), signed cookie sessions, protected routes, backend authorization on every mutation |
| Roles | MANAGEMENT, DEPT_LEAD, DEPT_CO_LEAD, MEMBER — all enforced server-side (see permission matrix below) |
| Departments | Fixed single-department membership; every user belongs to exactly one department |
| Tasks | Create/assign (individual or group), optional coordinator, optional inline responsibilities, tags, optional deadline, optional project |
| Lifecycle | ASSIGNED → IN_PROGRESS → UNDER_REVIEW → COMPLETED / CHANGES_REQUESTED, with final approval **only** by the original assigner |
| Subtasks | Coordinator (or creator) delegates, reassigns, accepts or requests changes; unassigned subtasks block review submission |
| Rejection | Member rejects own assignment with mandatory reason; others continue; rejecter's subtasks become unassigned |
| Discussions | Per-task text chat with replies, live Socket.IO delivery, participant-only access (backend-enforced), unread counts, @Full Name mentions |
| Announcements | Club-wide (management) and per-department (leads/co-leads), pinned items, audience notifications |
| Notifications | In-app for all relevant events; **email sent only when a task is assigned** |
| Dashboard | Role-adaptive: management (club-wide stats), dept leads (scoped), members (assigned / in hand / completed / deadlines) |
| Projects | Lightweight grouping with milestones and per-task deadlines |
| Tests | 60 backend tests covering auth, permissions, full task lifecycle, subtask review loop, rejection, discussions, deadline scan |

## 2. Project structure

```
SDC_comms/
├── docs/
│   ├── CONTRACT.md          # engineering contract: API, DTOs, permission matrix, state machines
│   ├── DECISIONS.md         # documented assumptions (read this for V1 edge-case behaviour)
│   └── AGENT_CONTEXT.md     # working conventions for contributors
├── server/                  # Express + TypeScript API
│   ├── prisma/schema.prisma # PostgreSQL product schema
│   ├── prisma/seed.ts       # demo data (14 users, 4 departments, tasks, projects, announcements)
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
│       └── tests/                    # vitest suites (60 tests)
└── client/                  # React 18 + Vite SPA
    └── src/
        ├── auth.tsx, api.ts, socket.ts, hooks.ts, types.ts
        ├── components/     # design-system components (Button, Modal, TagPicker, UserPicker…)
        ├── pages/          # Login, Dashboard, Tasks, TaskCreate, TaskDetail, Departments,
        │                   #  DepartmentDetail, Announcements, Notifications, Projects
        └── styles/         # design tokens + component styles (hand-written CSS)
```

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
- **Announcement** (authorId, departmentId null=club-wide, pinned)
- **Notification** (userId, type, taskId?/announcementId?, read)
- **Project** + **Milestone** (light grouping)

Status values are validated application-side (zod) instead of DB enums so the identical schema can run
on the SQLite test variant — see `DECISIONS.md #14`.

## 4. API overview

All endpoints under `/api`, cookie session auth, JSON bodies, errors as `{ "error": "…" }`.

- `POST /auth/login` · `POST /auth/logout` · `GET /auth/me`
- `GET /departments` · `GET /users?departmentId=` · `GET /tags` · `POST /tags` (leadership)
- `GET /tasks` (filters: departmentId, status, tagId, q, assigneeId, mine, projectId)
- `POST /tasks` (leadership; leads only in their own department; emails + notifies each assignee)
- `GET/PATCH/DELETE /tasks/:id` (PATCH/DELETE: creator only)
- `POST /tasks/:id/assignees` · `DELETE /tasks/:id/assignees/:userId` · `PUT /tasks/:id/coordinator` (creator)
- `POST /tasks/:id/submit-assignment` (member's "mark my work complete" on subtask-less tasks)
- `POST /tasks/:id/submit` (coordinator — requires all subtasks ACCEPTED)
- `POST /tasks/:id/approve` / `POST /tasks/:id/request-changes` (creator only)
- `POST /tasks/:id/reject` (own assignment, mandatory reason)
- `GET /tasks/:id/activity` · `POST /tasks/:id/read`
- `POST /tasks/:id/subtasks` · `PATCH/DELETE /subtasks/:id` · `POST /subtasks/:id/submit|accept|request-changes`
- `GET/POST /tasks/:id/messages` · `GET /tasks/:id/unread` (participants only)
- `GET/POST /announcements` · `GET /notifications` + read endpoints · `GET/POST /projects` (+ milestones)
- `GET /dashboard` (role-adaptive payload)

Socket.IO: `task:join`/`task:leave` (participant-checked) → rooms `task:{id}`;
server pushes `notification:new` (room `user:{id}`), `task:message:new`, `task:update`.

Full request/response shapes: **docs/CONTRACT.md**.

## 5. Authentication & permission model

- Signed stateless cookie session (`cookie-session`), bcrypt password hashing, no public
  registration (accounts are seeded/provisioned — the V1 brief defers the account-creation policy).
- Backend enforcement on every route: management operates club-wide; DEPT_LEAD/DEPT_CO_LEAD are
  restricted to their own department for create/assign/announcement; members can only act on their
  own assignments/subtasks; only the original assigner can edit/delete/approve/request-changes the
  parent; coordinators manage subtasks but can never approve the parent; discussions are visible to
  participants only; cross-department tasks are read-only for outsiders.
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
| management@sdc.dev | Management (club-wide) |
| tech.lead@sdc.dev | Technical dept lead |
| tech.colead@sdc.dev | Technical dept co-lead |
| design.lead@sdc.dev / events.lead@sdc.dev / content.lead@sdc.dev | Department leads |
| arjun@sdc.dev / priya@sdc.dev / dev@sdc.dev | Technical members (Arjun is a task coordinator in the seed) |
| neha@sdc.dev / rohan@sdc.dev | Design members |
| ananya@sdc.dev / aditya@sdc.dev / meera@sdc.dev | Events / Content members |

Departments: Technical, Design, Events & Operations, Content & Media. The login screen offers
one-click demo logins for convenience in development.

## 10. Tests

```bash
cd server && npm test
```

60 vitest tests run against the derived SQLite schema (no Postgres needed):

- `tasks.workflow.test.ts` — full group-task lifecycle (create → coordinate → subtasks → accept →
  submit → approve → COMPLETED) and the auto-review path for subtask-less tasks
- `permissions.test.ts` — role boundaries (member can't create, lead can't cross departments,
  only creator approves, coordinator can't approve/edit parent, email-only-on-assignment, …)
- `subtasks.review.test.ts` — subtask delegation/validation/accept/request-changes/resubmit loops
- `discussions.test.ts` — participant-only access, replies, mentions, unread counts
- `platform.test.ts` — roster/departments/tags/announcements visibility + notifications
- `deadline.test.ts` — 48h deadline scan with dedupe

Realtime was additionally verified live (participant room join, outsider rejection, live message
delivery) and the whole flow was exercised end-to-end in a browser walkthrough.

## 11. Build results

- `server`: `npm run build` → clean `tsc` output + generated client into `dist/`
- `client`: `npm run build` → Vite production bundle (~297 kB JS / 34 kB CSS)
- `npx tsc --noEmit` clean on both packages; test suite 60/60 green

## 12. Known limitations / open decisions (product-owner input wanted)

- **Account provisioning** is deliberately absent (V1 brief defers it): users are seeded or created
  directly in the DB; roles/department changes need a script or SQL today.
- Projects are informational grouping (no per-milestone task roll-up); discussion is text-only
  (no attachments); no dark mode; no i18n; English UI only.
- Deadline reminders fire hourly for ≤48h deadlines and are deduped per user+task; there is no
  digest/aggregate email (by design — email is assignment-only).
- Coordinator cannot reject their own assignment (documented in `DECISIONS.md #6`).
- Session is a signed cookie (stateless): revoking a user requires deleting their cookie secret or
  rotating `SESSION_SECRET`; long-lived DB sessions are a V2 candidate.
- See `docs/DECISIONS.md` for every V1 assumption in detail.
