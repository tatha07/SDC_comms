import { Router } from 'express';
import type { Request } from 'express';
import { z } from 'zod';
import { aw, httpError } from '../lib/errors';
import { prisma } from '../db';
import { tagRef } from '../lib/serialize';
import { isLeadership } from '../lib/auth-middleware';
import type { AuthUser } from '../lib/auth-middleware';

const router = Router();

function requireUser(req: Request): AuthUser {
  if (!req.user) throw httpError(401, 'Authentication required');
  return req.user;
}

const createSchema = z.object({
  name: z.string().trim().min(1, 'Tag name is required'),
  color: z.string().optional().nullable(),
});

// GET / — all tags, any authenticated user.
router.get('/', aw(async (req, res) => {
  requireUser(req);
  const tags = await prisma.tag.findMany({ orderBy: { name: 'asc' } });
  const rows = tags as Array<Parameters<typeof tagRef>[0]>;
  res.json({ tags: rows.map(tagRef) });
}));

// POST / — create a tag (leadership only). A case-insensitive duplicate name
// returns the existing tag unchanged, so concurrent creates stay idempotent.
router.post('/', aw(async (req, res) => {
  const user = requireUser(req);
  if (!isLeadership(user)) throw httpError(403, 'Only leadership can create tags');
  const input = createSchema.parse(req.body);
  const name = input.name.trim();
  if (name.length === 0) throw httpError(400, 'Tag name is required');

  const existing = (await prisma.tag.findMany()) as Array<Parameters<typeof tagRef>[0]>;
  const duplicate = existing.find((t) => t.name.toLowerCase() === name.toLowerCase());
  if (duplicate) {
    res.json({ tag: tagRef(duplicate) });
    return;
  }

  const tag = await prisma.tag.create({
    data: { name, color: input.color ?? null, createdBy: user.id },
  });
  res.json({ tag: tagRef(tag as Parameters<typeof tagRef>[0]) });
}));

export default router;
