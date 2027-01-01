# SDC Workspace V1 — Documented Assumptions & Decisions

Product rules came from the V1 brief. Where the brief was silent, we chose the simplest
sensible behaviour and documented it here so the product owner can change it later.

1. **Department for every user** — "Every member belongs to exactly one department." We
   require a department for ALL roles. (Historically this included MANAGEMENT, whose authority
   was club-wide; that role has since been removed — see #20. Leads/co-leads are the department
   authority.) The department is just membership data.
2. **No account-creation hierarchy in V1** — no public registration, no role admin UI.
   Accounts exist only via the seed script / DB provisioning. The seed provisions the
   club's four real departments plus exactly ONE dev account (see #28); real members are
   provisioned the same way for real deployments. The login page's dev-account
   quick-login button is purely for local development and is compiled OUT of production
   builds (`import.meta.env.DEV` gate — `vite build` tree-shakes it away), so the seeded
   password is never advertised on a deployed login screen. A
   `POST /api/auth/change-password` endpoint lets provisioned users replace a seeded
   password (there is intentionally still no self-service account creation).
3. **Auto submit-for-review when a task has no subtasks** — for individual / group tasks
   without subtasks, when every ACTIVE assignment is SUBMITTED the task automatically
   becomes UNDER_REVIEW (the original assigner is notified). Tasks WITH subtasks require
   the coordinator to click "Submit for review" (all subtasks ACCEPTED), as specified.
4. **Parent-level "request changes" does not reset subtask states** — the original
   assigner's note is logged and participants are notified; the coordinator decides what
   to rework and submits again when all subtasks are ACCEPTED again.
5. **Rejecting an assignment with outstanding subtasks** — the rejecter's subtasks become
   *unassigned* (assigneeId = null). An unassigned subtask blocks "submit for review"
   until the coordinator/creator reassigns it. The task itself continues for others.
6. **Coordinator cannot reject their own assignment** in V1 (they must be relieved by the
   original assigner first). This avoids a coordinator-less task with a coordinator field.
7. **Task auto-moves to IN_PROGRESS** on the first member action (any subtask leaves
   ASSIGNED, any assignment submitted, or any rejection). There is no separate Blocked
   status, per the brief.
8. **Discussion visibility** — participants are: original assigner, active assignees,
   coordinator, subtask assignees (subset of assignees), and the task's department
   lead/co-lead. Rejected assignees lose access — over HTTP immediately (every request
   re-checks), and over Socket.IO the server evicts their live sockets from the task
   room after the rejecting mutation commits (see CONTRACT.md → Socket.IO). This is the
   "authorized leadership where appropriate" interpretation. (The former MANAGEMENT club-wide oversight clause was removed
   with the role — see #20.)
9. **Mentions** — plain-text `@Full Name` exact match among task participants triggers a
   mention notification for that user only. No rich editor in V1.
10. **Deadline reminders** — an hourly in-app scan notifies creator, active assignees and
    coordinator of tasks due within 48h (not completed), deduplicated per user+task.
11. **Email only on task assignment** — exactly per the brief. Subtask assignment notifies
    in-app only (the member already knows the parent task). SMTP is configurable; without
    SMTP_HOST the email is logged and skipped so local dev works.
12. **Projects are lightweight** — a grouping (name, department, optional deadline) with
    milestones (title + due date). Tasks link to a project directly; milestones do not
    aggregate task lists in V1.
13. **Tags are free-form** — any leadership user can create tags; anyone can filter by
    them. No fixed priority/complexity system.
14. **PostgreSQL is the product database.** The test suite and the sandbox preview run on
    a SQLite variant auto-derived from the same schema (the schema intentionally avoids
    Prisma enums/JSON/array columns so both providers behave identically). CI / local
    tests therefore need no Postgres server; production setup uses Postgres per README.
15. **Sessions** — signed stateless cookie (cookie-session), sameSite=lax, httpOnly.
    Mutations require JSON content-type; CSRF surface is minimal and documented.
    Consequence of the stateless design: changing your password does NOT revoke other
    outstanding sessions (there is no server-side session store to invalidate) —
    `passwordChangedAt`-based session invalidation is a V2 candidate.
16. **Auto-review for subtask-less tasks** — when every ACTIVE (non-rejected) assignment is
    SUBMITTED the task moves to UNDER_REVIEW automatically; tasks WITH subtasks always require the
    coordinator's explicit "Submit for review" (all subtasks ACCEPTED). Members mark their own work
    complete via `POST /tasks/:id/submit-assignment` on subtask-less tasks.
17. **Parent-level request-changes on subtask-less tasks** resets SUBMITTED assignments back to
    ACTIVE so members can rework and resubmit; subtask states are never force-reset (see #4).
18. **Tasks can link to a project of the same department** at creation or later (creator-only
    patch); the projects feature is grouping + milestones only.
19. **Deleting a task** hard-deletes it with all subtasks, assignments, messages and
    activity (confirmation dialog in the UI). No archive in V1. Linked notifications are purged
    and no deletion notification is sent (see #22/#24).
20. **Management role removed** (product decision) — there is no club-wide management role
    anymore. LEAD and CO_LEAD are the department authority, and everything is department-scoped:
    "leads can post only in their respective departments." The permission matrix drops the
    MANAGEMENT column; participants and dashboards drop the management clauses. Supersedes the
    management clauses of #1 and #8.
21. **Co-lead has identical powers to lead** — CO_LEAD mirrors LEAD exactly: create/assign,
    announcements, review, delete, coordinator changes, supervision dashboard. Documented so
    the co-lead is never silently de-scoped later.
22. **Lead delete + coordinator abolish/change powers** — `DELETE /api/tasks/:id` and
    `PUT /api/tasks/:id/coordinator` allow the creator OR the lead/co-lead of the task's
    department. A lead can delete any task in their department (not just their own) and can
    change or abolish (clear) the coordinator/assigner of any task in their department, even
    when someone else created it. Both endpoints were creator-only before.
23. **Club-wide announcement creation removed** — `POST /api/announcements` with
    `departmentId: null` returns 403; leads/co-leads publish only for their own department
    (the seeded dev account may publish for any department — see #28). Club-wide items that
    already exist in a database stay readable, display-only; the seed creates none.
24. **No notification on task deletion** — when a task is deleted, its linked notifications
    are purged (so nobody follows a stale link), and no new "task deleted" notification is sent.
25. **Dashboard supervision scope** — leads/co-leads receive kind `department`: stats for their
    own department plus `departmentProgress` covering ALL departments, so they supervise all
    club projects. The `management` dashboard kind no longer exists.
26. **Boot screen durations compressed** — the pixel dot-matrix decoder loading animation was
    ported from the club's Loading-animation-for-sdc repo, whose original demo loop ran ~12s;
    the app plays a compressed ~3.5s cut once per full page load, and click/Esc skips it.
27. **Theme: solid tokens, no gradients** — dark/light mode is implemented with solid colour
    tokens switched via a `data-theme` attribute (persisted per user; default follows the
    system). The palette is purple-tinted and deliberately gradient-free.
28. **One dev account, app runs on real data** — the fabricated demo universe (16 invented
    members, their tasks, subtasks, discussions, project, announcements and notifications)
    was removed from the seed. The seed now provisions only the four real departments and a
    single dev account (`dev@sdc.dev`, role LEAD, home department Technical). From there the
    app runs on real data: every task, project, announcement, discussion and notification
    comes from actual usage. The dev account carries lead-team powers in EVERY department —
    create tasks/projects in any department, publish announcements for any department, task
    participant everywhere, club-wide leadership dashboard — so one quick login covers every
    domain, while regular LEAD/CO_LEAD stay strictly department-scoped per #20. It is an
    email-marker account (`server/src/lib/dev-account.ts`), not a role — and the marker is
    structurally inert when `NODE_ENV=production`, so even a mistakenly seeded production
    database leaves it a plain department lead. The read scopes match: the dev account's
    announcement feed and dashboard cover every department. Dev/demo only: never seed a
    production database.
