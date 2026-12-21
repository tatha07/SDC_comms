# Agent Working Context — READ FIRST

You are implementing a well-scoped module of **SDC Workspace** (an internal task-management
platform for a university Software Development Club). The repo root is
`/home/z/my-project/SDC_comms`. Node 24 + npm are available. There is **no** PostgreSQL
server in this sandbox — the test/demo database is an auto-derived SQLite variant of the
identical schema; PostgreSQL remains the product database.

## Before writing any code, READ these files completely:

1. `/home/z/my-project/SDC_comms/docs/CONTRACT.md` — the single source of truth (API, DTOs,
   permission matrix, status machines, notification/email matrix, socket events).
2. `/home/z/my-project/SDC_comms/docs/DECISIONS.md` — documented product assumptions.
3. The foundation files relevant to your module (listed in your task brief).

## Hard rules

- TypeScript strict; CommonJS on the server (`import x from` works via esModuleInterop),
  ESM on the client.
- Do NOT add npm dependencies. Everything needed is installed.
- Do NOT start long-running servers or watchers. Never run `npm run dev` or background
  processes. Verify with `tsc --noEmit` (server: `npx tsc --noEmit`; client:
  `npx tsc --noEmit && npx vite build`) and, when told, `npm test`.
- Only create/modify files in YOUR manifest. Shared files are off-limits unless the brief
  explicitly lists them.
- No TODOs, no dead buttons, no placeholder text in finished code.
- Every authorization rule is enforced in services/routes (backend), not only by hiding UI.

## Server facts

- Prisma client access: `import { prisma } from '../db'` (typed as any — read model
  shapes from `server/prisma/schema.prisma`).
- DTO serializers: `server/src/lib/serialize.ts` (userDTO, userRef, tagRef, assignmentDTO,
  subtaskDTO, taskCardDTO).
- Errors: `httpError(status, message)` + `aw()` wrapper from `server/src/lib/errors.ts`.
- Auth on a request: `requireAuth(req)` from `server/src/lib/auth-middleware.ts`
  (`req.user` is the AuthUser). Helpers there: `isLeadership`, `isManagement`, `isDeptLead`,
  `canOperateInDepartment(user, departmentId)`.
- Notifications: `notifyMany({userIds, type, title, body, taskId?, announcementId?, excludeUserId?})`
  from `server/src/services/notifications.service.ts`; types from `server/src/lib/constants.ts`.
- Email (ONLY on task assignment): `sendTaskAssignmentEmails(userIds, {taskTitle, taskDescription,
  departmentName, deadline, taskId, creatorName})` from `server/src/services/email.service.ts`.
  In tests, `setEmailMock()` + `emailLog()` verify calls.
- Realtime: `pushToTask(taskId, event, payload)` from `server/src/services/realtime.service.ts`.
  Event names: `SOCKET_EVENTS` in constants.ts.
- Test harness: `server/src/tests/helpers.ts` — `app`, `resetDb()`, `seedTestUsers()`,
  `loginAgent(email)` (supertest agent with session cookie). Vitest config env switches the
  Prisma client to SQLite (`SDC_USE_SQLITE=1`, DATABASE_URL=file:./test.db). Run tests:
  `cd /home/z/my-project/SDC_comms/server && npm run test` (it regenerates the SQLite schema
  + resets test.db first). Run only your file: `npx vitest run src/tests/<file>.test.ts`.

## Client facts

- React 18 + Vite. Shared components exist in `client/src/components/` (Button, Badge/
  StatusBadge/RoleBadge, Card/StatCard, Field/Input/Textarea/Select, Modal, Tabs,
  EmptyState, Spinner/LoadingBlock, Avatar/AvatarStack, ProgressBar, TagChip/TagChips,
  TagPicker, UserPicker, TaskCard/DeadlineChip, Toast, NotificationBell, Layout, PageHeader,
  icons). Import them; do not re-implement.
- Data: `api` from `client/src/api.ts`; `useData(path, deps)` from `client/src/hooks.ts`
  (returns `{data, error, loading, refresh, setData}`); socket singleton from
  `client/src/socket.ts` (`getSocket()`).
- Types: `client/src/types.ts` (mirror of server DTOs).
- Auth: `useAuth()` from `client/src/auth.tsx`.
- CSS: design tokens + component classes are in `client/src/styles/global.css` — read it;
  use existing classes (`.card`, `.grid`, `.list-stack`, `.filter-bar`, `.chat-*`, etc.) as
  much as possible. You may create your own CSS file `client/src/styles/<yourpage>.css` and
  import it from your pages. Do NOT edit global.css or shared components.
- Toasts: `useToast()` → `push('message', 'success' | 'error' | 'default')`.
- Date utils in `client/src/utils.ts` (fmtDate, fmtDateTime, relTime, deadlineMeta, initials).

## Quality bar

- Handle loading + error states on every data surface. Useful empty states (EmptyState).
- Confirm destructive actions with a Modal. No page that is only a stub.
- `npx tsc --noEmit` must pass when you finish; run it after every few files.
- If something in the contract is ambiguous, choose the simplest behaviour consistent with
  the permission matrix and note it in your final message.
