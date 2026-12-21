# SDC Workspace V1 — Documented Assumptions & Decisions

Product rules came from the V1 brief. Where the brief was silent, we chose the simplest
sensible behaviour and documented it here so the product owner can change it later.

1. **Department for every user** — "Every member belongs to exactly one department." We
   require a department for ALL roles, including MANAGEMENT. Management authority is
   club-wide regardless of their department; the department is just membership data.
2. **No account-creation hierarchy in V1** — no public registration, no role admin UI.
   Accounts exist only via the seed script / DB provisioning. Login page includes demo
   account quick-select purely for local development.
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
   coordinator, subtask assignees (subset of assignees), MANAGEMENT (read+post, club-wide
   oversight), and the task's department lead/co-lead. Rejected assignees lose access.
   This is the "authorized leadership where appropriate" interpretation.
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
16. **Auto-review for subtask-less tasks** — when every ACTIVE (non-rejected) assignment is
    SUBMITTED the task moves to UNDER_REVIEW automatically; tasks WITH subtasks always require the
    coordinator's explicit "Submit for review" (all subtasks ACCEPTED). Members mark their own work
    complete via `POST /tasks/:id/submit-assignment` on subtask-less tasks.
17. **Parent-level request-changes on subtask-less tasks** resets SUBMITTED assignments back to
    ACTIVE so members can rework and resubmit; subtask states are never force-reset (see #4).
18. **Tasks can link to a project of the same department** at creation or later (creator-only
    patch); the projects feature is grouping + milestones only.
19. **Deleting a task** hard-deletes it with all subtasks, assignments, messages and
    activity (confirmation dialog in the UI). No archive in V1.
