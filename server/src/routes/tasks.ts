import { Router } from 'express';
import { aw } from '../lib/errors';

const router = Router();

// === AGENT backend-tasks: implement per docs/CONTRACT.md ===
// GET / (filters), POST / (create+assign+notify+email),
// GET /:id, PATCH /:id (creator), DELETE /:id (creator),
// POST /:id/assignees, DELETE /:id/assignees/:userId, PUT /:id/coordinator,
// POST /:id/reject, POST /:id/submit, POST /:id/approve, POST /:id/request-changes,
// GET /:id/activity, POST /:id/read, POST /:id/subtasks
// Do NOT define /:id/messages here (handled in routes/messages.ts).

export default router;
