# SDC Workspace — Engineering Contract (V1)

This document is the single source of truth shared by all modules. Read it fully before writing code.

## Stack

- **server/** — Node.js + Express + TypeScript (CommonJS), Prisma ORM, Socket.IO, nodemailer (configurable SMTP), cookie-session auth, bcryptjs hashing, zod validation.
- **client/** — React 18 + TypeScript + Vite, react-router-dom v6, socket.io-client. Hand-written CSS design system (no UI framework).
- **Database** — PostgreSQL (product). An auto-derived SQLite variant (`scripts/make-sqlite-schema.mjs`) is used ONLY for tests and the sandbox preview; the model definitions are identical (the schema deliberately uses plain `String` columns + app-level zod validation instead of Prisma enums so both providers work).
- No public registration. Accounts are provisioned by seed/admin scripts only.

## Roles

`LEAD | CO_LEAD | CORE_MEMBER` (string column `User.role`)

Every user belongs to **exactly one** department (`User.departmentId` is required). Membership is fixed in V1.

Leadership = LEAD, CO_LEAD. The co-lead has **identical powers** to the lead. There is no
club-wide management role anymore — everything is department-scoped: leads can post only in
their respective departments.

**Dev-account exception (dev/demo databases only):** the seed provisions exactly one
bootstrap account, `dev@sdc.dev` (see DECISIONS.md #28), that acts as lead-team in EVERY
department: cross-department task/project creation and management, announcements for any
department, participant of every task discussion, and a club-wide leadership dashboard.
This is an email-marker account (`server/src/lib/dev-account.ts`), not a role — regular
users' powers are unchanged, the account only exists in seeded dev/demo databases, and the
marker is structurally inert when `NODE_ENV=production` (a mistakenly seeded production
DB would leave it a plain department lead).

### Permission matrix (enforced on the backend, in services)

| Action | LEAD / CO_LEAD | CORE_MEMBER |
|---|---|---|
| View all tasks/departments | yes | yes |
| Create task in department X | **only own dept** | never |
| Assign task | own dept only | never |
| Edit parent task / deadline / assignees | creator only | never |
| Delete task | creator, or LEAD/CO_LEAD of the task's department | never |
| Change or abolish (clear) coordinator | creator, or LEAD/CO_LEAD of the task's department | never |
| Review + approve parent task | creator (original assigner) only | never |
| Create/manage subtasks within a task | creator, or task coordinator | never (may only submit own subtask) |
| Reject own assignment (reason mandatory) | if assignee | yes (unless they are the coordinator) |
| Post in discussion | participants (see below) | participants |
| Publish club-wide announcement | never — creation removed (403) | no |
| Publish dept announcement | own dept only | no |
| Receive dashboard | own-dept stats + departmentProgress across ALL departments (supervision) | personal |
| Read discussions of unrelated tasks | own dept's tasks | no (participants only) |

"Creator" = the user in `Task.createdById` (the original assigner). The coordinator is `Task.coordinatorId` and must be one of the task's active assignees.

Every "**only own dept**"/"own dept only"/"creator or LEAD/CO_LEAD of the task's department" cell above also permits the seeded dev account (dev/demo only — see Roles).

### Task participants (discussion access + notification fan-out)

Participants of a task = original assigner (`createdById`) + ACTIVE (non-rejected) assignees + coordinator + LEAD/CO_LEAD of the task's department + the seeded dev account (dev/demo only, every task). (The former club-wide management clause was removed with the role.) Subtask assignees are always drawn from parent assignees, so they are covered by "active assignees".

Legacy DB role aliases (`DEPT_LEAD`, `DEPT_CO_LEAD`, `MEMBER`) normalize to `LEAD`/`CO_LEAD`/`CORE_MEMBER`
in sessions; every role-filtered DATABASE query includes the legacy values as well
(`LEAD_TEAM_ROLE_VALUES` / `CORE_MEMBER_ROLE_VALUES` in src/lib/constants.ts), so legacy-role users are
counted as participants/leads everywhere.

## Data model (prisma/schema.prisma)

Status values are plain strings, validated with zod in services.

- `Task.status`: `ASSIGNED | IN_PROGRESS | UNDER_REVIEW | CHANGES_REQUESTED | COMPLETED`
- `TaskAssignment.status`: `ACTIVE | SUBMITTED | REJECTED`
- `Subtask.status`: `ASSIGNED | IN_PROGRESS | SUBMITTED | ACCEPTED | CHANGES_REQUESTED`
- Announcement `departmentId = null` means club-wide — legacy display-only: creation now accepts
  only the author's own department (see Announcements).
- `Notification.dedupeKey` (nullable, UNIQUE): concurrency-safe dedupe for deadline reminders
  ("<userId>:DEADLINE_APPROACHING:<taskId>"). NULL for all other types.
- `TaskCreationKey` (`@@unique([key, userId])`, cascades with user+task): Idempotency-Key receipts
  for POST /tasks, lazily garbage-collected after 24h.
- Secondary indexes: Task (departmentId, status, projectId, createdById, updatedAt, deadline),
  TaskAssignment (userId), Subtask (taskId, assigneeId), TaskTag (tagId), Message (taskId),
  TaskActivity (taskId), Notification (userId+read, taskId), Announcement (departmentId),
  Project (departmentId), User (departmentId) — one per hot filter/order path.

Migration notes: the product (PostgreSQL) database picks the new column/table/indexes up via
`npm --prefix server run db:push` (or `prisma migrate dev`). The SQLite demo/test databases are
force-reset and re-derived from `schema.prisma` by `demo:push` / `test:prepare`
(scripts/make-sqlite-schema.mjs) — no manual sqlite migration is ever needed. The nullable UNIQUE
`dedupeKey` behaves identically on both providers (multiple NULLs are allowed).

## Task lifecycle (state machine)

```
ASSIGNED → IN_PROGRESS        (auto: first member action — any subtask leaves ASSIGNED,
                               or any assignment becomes SUBMITTED, or any rejection)
IN_PROGRESS → UNDER_REVIEW     (a) task has subtasks: coordinator clicks "Submit for review"
                                        (requires every subtask ACCEPTED)
                               (b) task has no subtasks: auto when every ACTIVE
                                   (non-rejected) assignment is SUBMITTED
UNDER_REVIEW → COMPLETED       (original assigner approves)
UNDER_REVIEW → CHANGES_REQUESTED (original assigner requests changes w/ note)
CHANGES_REQUESTED → IN_PROGRESS (any resubmission/member action resumes work)
```

Member "marks complete": for tasks WITH subtasks the member submits their subtask (`ASSIGNED/IN_PROGRESS/CHANGES_REQUESTED → SUBMITTED`); for tasks WITHOUT subtasks the member submits their assignment (`ACTIVE → SUBMITTED`).

Subtask review: coordinator OR original assigner calls accept (`SUBMITTED → ACCEPTED`) or request-changes (`SUBMITTED → CHANGES_REQUESTED` with note). Rejected members' subtasks become unassigned (`assigneeId = null`), blocking submission for review until reassigned.

Parent task NEVER auto-completes. Only the original assigner's approval completes it.

## REST API (all under `/api`, JSON bodies, cookie session auth)

Error shape: `{ "error": "message" }` with status 400/401/403/404/409. Validation via zod → 400 with the first issue message.

Input limits enforced on every write (zod → 400): titles/names ≤ 200 chars, descriptions ≤ 10000,
notes/reasons/message bodies ≤ 2000, tag names ≤ 60, ids ≤ 200, id/tag/assignee lists ≤ 100 items,
tag colors must be 6-digit hex (`#rrggbb`).

Auth header: none — session cookie `sdc_session` (cookie-session, signed).

### Auth
- `POST /auth/login` `{email, password}` → `200 {user: UserDTO}`; sets session. Unknown
  emails burn the same bcrypt cost as wrong passwords (timing-equalized — no account
  enumeration by response latency); failures charge the login rate limiter (per IP + per email).
- `POST /auth/change-password` (session required) `{currentPassword, newPassword (8..200 chars, must differ)}` → `200 {ok: true, csrfToken}`; wrong current password → 401
  and charges the same rate limiter. The session's CSRF token rotates on success.
- `POST /auth/logout` → `204`
- `GET /auth/me` → `200 {user: UserDTO, csrfToken}` | 401

`UserDTO = {id, name, email, role, department: {id, name, slug}}`

### Departments / users / tags
- `GET /departments` → `{departments: Department[]}` (Department = {id, name, slug, description, _count?{tasks, users}})
- `GET /users?departmentId=` → any authenticated user (club roster, no secrets) → `{users: UserDTO[]}` (no passwordHash)
- `GET /tags` → `{tags: Tag[]}`
- `POST /tags` leadership only `{name (1..60), color? (6-digit hex, e.g. #7c5cff)}` → Tag; a
  case-insensitive duplicate name returns the existing tag. Exact-name concurrent creates
  converge on one tag (the unique-constraint loser maps P2002 onto return-the-existing).
  Accepted residual: the unique index is case-sensitive, so a concurrent case-VARIANT
  race ('Urgent' vs 'urgent') can still produce two tags

### Tasks
- `GET /tasks?departmentId=&status=&tagId=&q=&assigneeId=&mine=1&projectId=` → `{tasks: TaskCardDTO[]}`
  Optional pagination: `limit` (1..200, whole number) and `offset` (>=0). **Absent** → the full list
  (the shipped frontend sends neither). Invalid values (non-numeric, out of range) → 400.
  `TaskCardDTO = {id, title, status, department {id,name,slug}, createdById, creatorName, deadline, tags: Tag[], assignees: {id,name}[], coordinatorName?, assignmentCount, submittedCount, acceptedSubtasks, totalSubtasks, projectId?, createdAt, updatedAt}`
- `POST /tasks` leadership (leads/co-leads, own dept only) `{title, description, departmentId, deadline?, tagIds?: string[], assigneeIds: string[], coordinatorId?, subtasks?: [{title, description?, assigneeId?, deadline?}]}` → `{task: TaskDetailDTO}`
  Creates TaskAssignment(ACTIVE) per assignee, notifies + EMAILS each assignee, logs activity, auto-status ASSIGNED. If coordinatorId set it must be in assigneeIds.
  Everything (task + assignments + tags + subtasks + activity + notifications) commits in ONE transaction; socket emits and emails run after commit and never fail the request.
  **Optional `Idempotency-Key` header** (any non-empty string <=200 chars, e.g. a uuid/v4): a retry with the same key returns the ORIGINAL task (200, same body shape) instead of creating a duplicate. Two concurrent requests with the same key converge on one task. Receipts (`TaskCreationKey` rows) are lazily garbage-collected after 24h. No header → behavior unchanged.
- `GET /tasks/:id` → `{task: TaskDetailDTO}` (club-wide read). `TaskDetailDTO` = TaskCardDTO + `{description, assignments: TaskAssignmentDTO[], subtasks: SubtaskDTO[], project?, myAssignment?, coordinatorId, isCoordinator, isCreator}`
  `TaskAssignmentDTO = {id, user: UserDTO, status, rejectionReason?, rejectedAt?}`; `SubtaskDTO = {id, title, description, assignee?: UserDTO, status, deadline?, tags: Tag[], createdById, createdAt, updatedAt}`
- `PATCH /tasks/:id` creator only — `{title?, description?, deadline?, departmentId?, tagIds?}`. **The
  department is immutable after creation**: sending a different `departmentId` → 400
  (`Task department cannot be changed after creation`); sending the same one is a tolerated no-op.
- `DELETE /tasks/:id` creator OR lead/co-lead of the task's department → 204 (cascades; linked
  notifications are purged atomically with the delete; after commit the `task:deleted` event
  is pushed to the task room so open detail views navigate away instead of showing stale data;
  no new notification is sent for deletion)
- `POST /tasks/:id/assignees` creator only `{userIds: string[]}` (not already assigned) → task detail.
  A concurrent duplicate add hits the DB unique constraint and returns 409 (never a 500).
- `DELETE /tasks/:id/assignees/:userId` creator only (cannot remove coordinator unless coordinatorId cleared first)
- `PUT /tasks/:id/coordinator` creator OR lead/co-lead of the task's department `{coordinatorId | null}` (must be active assignee when non-null; `null` abolishes/clears the coordinator)
- `POST /tasks/:id/reject` self-assignee, not coordinator, not already rejected; their subtasks become unassigned; `{reason}` (min 3 chars) → assignment REJECTED, notify creator+coordinator, activity log
- `POST /tasks/:id/submit-assignment` — assignee marks their OWN assignment complete (ACTIVE → SUBMITTED, notify creator; triggers the auto-review rule below). Only for tasks WITHOUT subtasks (with subtasks, members submit subtasks instead). A duplicate/concurrent submit → 409 (the transition succeeds exactly once).
- `POST /tasks/:id/submit` (submit for final review) coordinator only; requires status IN_PROGRESS/CHANGES_REQUESTED and every subtask ACCEPTED (no unassigned subtasks) → UNDER_REVIEW, notify creator + activity + `task:update` socket event. (When a task has no subtasks the transition to UNDER_REVIEW happens automatically when every ACTIVE assignment is SUBMITTED — no manual submit needed.)
- `POST /tasks/:id/approve` creator only, UNDER_REVIEW → COMPLETED, notify participants. Duplicate/concurrent approve → exactly one success + one 409 (one activity row, one notification set).
- `POST /tasks/:id/request-changes` creator only, UNDER_REVIEW → CHANGES_REQUESTED `{note}` (notify participants; note also stored as activity)
- `GET /tasks/:id/activity` → `{activity: {id, type, detail, actorName?, createdAt}[]}` — optional
  `limit`/`offset` pagination (absent → full feed; invalid → 400), newest first
- `POST /tasks/:id/read` → upsert TaskReadState to now (marks discussion read)

All task/subtask state transitions use conditional updates inside transactions: a transition
  succeeds exactly once. Duplicate or concurrent requests for the same transition get 409 — no
  duplicate activity rows, no duplicate notifications, no conflicting statuses.

### Subtasks
- `POST /tasks/:id/subtasks` coordinator or task creator `{title, description?, assigneeId? (must be ACTIVE parent assignee), deadline?, tagIds?}`
- `PATCH /subtasks/:id` coordinator or task creator `{title?, description?, deadline?, assigneeId?}` (reassignment within scope)
- `DELETE /subtasks/:id` coordinator or task creator
- `POST /subtasks/:id/submit` assignee only (ASSIGNED|IN_PROGRESS|CHANGES_REQUESTED → SUBMITTED) — notify coordinator + creator
- `POST /subtasks/:id/accept` coordinator or creator (SUBMITTED → ACCEPTED)
- `POST /subtasks/:id/request-changes` coordinator or creator `{note}` (SUBMITTED → CHANGES_REQUESTED)

### Discussions
- `GET /tasks/:id/messages` participants only → `{messages: MessageDTO[]}` (oldest first; the shipped
  client loads all for V1) — optional `limit`/`offset` pagination (absent → whole thread; invalid → 400)
- `POST /tasks/:id/messages` participants only `{body, parentId?}` → `{message: MessageDTO}`; broadcasts `task:message:new`; notifies other participants (mention scan: exact `@Full Name` → that user only, if participant). Message + notification rows commit atomically; socket emits run after commit.
- `GET /tasks/:id/unread` → `{unread: number}` (messages newer than TaskReadState.lastReadAt, excluding own)

`MessageDTO = {id, taskId, author: {id,name}, body, parentId?, createdAt}`

### Announcements
- `GET /announcements` → `{announcements: AnnouncementDTO[]}` (club-wide + user's dept; pinned first, then newest). The seeded dev account sees EVERY department's feed (its write scope).
- `POST /announcements` LEAD/CO_LEAD, own dept id only `{title, body, pinned?}` → notifies audience
  (the seeded dev account may publish for any department — see Roles).
  Club-wide creation (`departmentId: null`) is **removed** — returns 403; club-wide items that
  already exist in a database remain readable, display-only (the seed creates none).
- `AnnouncementDTO = {id, title, body, author: {id,name}, department: {id,name,slug} | null, pinned, createdAt}`

### Notifications
- `GET /notifications` → `{notifications: NotificationDTO[]}` newest first
- `POST /notifications/:id/read`, `POST /notifications/read-all`
- `NotificationDTO = {id, type, title, body, taskId?, announcementId?, read, createdAt}`

### Projects (light grouping)
- `GET /projects` → `{projects: ProjectDTO[]}` (ProjectDTO = {id, name, description, department, deadline?, milestones: {id,title,dueDate}[], taskCount, creatorName, createdAt})
- `POST /projects` leadership (leads/co-leads, own dept only) `{name, description?, departmentId, deadline?}`
- `POST /projects/:id/milestones` leadership (same scope) `{title, dueDate?}`

### Dashboard
- `GET /dashboard` → role-adaptive:
  - leads/co-leads: `{kind: 'department', scope: {department}, stats: {total, completed, inProgress, underReview, changesRequested, overdue, pendingApproval, rejectedAssignments}, departmentProgress: [{department, total, completed, overdue}], upcomingDeadlines: TaskCardDTO[], pendingApprovals: TaskCardDTO[], recentActivity: ActivityDTO[], rejections: TaskCardDTO[]}` — stats cover the lead's OWN department, while departmentProgress covers ALL departments (supervision of all club projects). There is no 'management' kind anymore.
  - core member: `{kind:'member', assignedTasks: TaskCardDTO[], inHand: SubtaskDTO+{taskTitle, taskId}[], completedTasks: TaskCardDTO[], upcomingDeadlines: TaskCardDTO[]}`
  - seeded dev account (dev/demo only): `{kind: 'department'}` with the department filter dropped — stats, queues, upcomingDeadlines and recentActivity cover EVERY department (see Roles).

## Socket.IO (same origin as HTTP)

Client connects with the session cookie (io() same-origin). Server: `io.use()` validates session and joins `user:{id}`.

Client → server:
- `task:join {taskId}` — only task participants (discussion privacy). Ack `{ok}`.
- `task:leave {taskId}`

Room membership is REVOKED live: when a user loses participant status (assignment
rejected or removed, coordinator cleared/replaced), the server removes their sockets
from the room after the commit — re-checked against fresh DB state, so users who
remain participants under another capacity (creator, department lead) keep their
membership. A revoked member stops receiving `task:message:new`/`task:update`
immediately instead of on next reconnect.

Server → client:
- `notification:new` `NotificationDTO` → room `user:{id}` (joined automatically at connect)
- `task:message:new` `{message: MessageDTO}` → room `task:{taskId}`
- `task:update` `{taskId, status, updatedAt}` → room `task:{taskId}`
- `task:deleted` `{taskId}` → room `task:{taskId}` (emitted after DELETE /tasks/:id commits; the
  client navigates open detail views away)

## Notifications + email matrix

| Event | Notify (in-app) | Email |
|---|---|---|
| Task assigned | each assignee | **each assignee (SMTP if configured, else log)** |
| Assignment rejected | creator + coordinator | no |
| Subtask submitted ("completed") | coordinator + creator | no |
| Subtask changes requested | subtask assignee | no |
| Parent submitted for review | creator | no |
| Parent approved | active assignees + coordinator | no |
| Parent changes requested | active assignees + coordinator | no |
| Discussion message (non-mention) | other participants | no |
| Mention (@Full Name) | mentioned participant | no |
| Deadline approaching (≤48h, hourly scan, dedupe per user+task) | creator, active assignees, coordinator | no |
| Announcement published | audience (own department; club-wide creation removed) | no |
| Task deleted | none — linked notifications are purged (no stale links) | no |

Deadline-reminder dedupe is CONCURRENCY-SAFE: each reminder row carries a unique
`Notification.dedupeKey = "<userId>:DEADLINE_APPROACHING:<taskId>"` (nullable unique column; every
other notification type keeps NULL and is unaffected). Overlapping scans or restarts collide on
the unique index and the loser treats Prisma P2002 as "already reminded". In-app notification rows
are always written inside the same transaction as the mutation that caused them; socket emits and
emails run strictly after commit and can never fail a committed request.

Email provider: nodemailer with SMTP_HOST/SMTP_PORT/SMTP_USER/SMTP_PASS/SMTP_FROM/APP_URL env. If SMTP_HOST missing, log `EMAIL_SKIPPED` line. Only task assignment ever sends email.

## Frontend routes

`/login`, `/` (Dashboard), `/tasks` (list+filters), `/tasks/new` (leadership), `/tasks/:id` (detail tabs: Overview, Subtasks, Discussion, Activity), `/departments`, `/departments/:slug`, `/announcements`, `/notifications`, `/projects`, fallback 404. Layout: left sidebar (brand, nav, notification bell w/ badge, user chip w/ logout), top page header. Cross-department tasks are visible read-only (no action buttons without permission).

## Conventions

- Server: CommonJS, `src/routes/*.ts` export `express.Router`, mounted in `src/app.ts` under `/api/<name>`; services in `src/services/*.ts` do permission checks + prisma; zod for input validation; wrap async with the `aw` helper; errors via `httpError(status, msg)`.
- camelCase JSON; ISO date strings; ids are cuid strings.
- Client: pages in `src/pages/`, shared components in `src/components/` (already provided in foundation), data via `src/api.ts` `api.get/post/patch/del` + `useData` hook, socket via `src/socket.ts`.
- Every mutation re-checks authorization server-side. Frontend hiding is cosmetic.
- No TODOs / dead buttons. If a button exists, it works.
