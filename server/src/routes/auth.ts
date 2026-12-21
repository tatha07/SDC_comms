import { Router } from 'express';
import { aw } from '../lib/errors';

const router = Router();

// === AGENT backend-platform: implement per docs/CONTRACT.md ===
// POST /login, POST /logout, GET /me

router.post('/login', aw(async (_req, res) => {
  res.status(501).json({ error: 'Not implemented yet' });
}));

export default router;
