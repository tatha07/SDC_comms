import { Router } from 'express';
import type { Request } from 'express';
import { z } from 'zod';
import { aw, httpError } from '../lib/errors';
import { prisma } from '../db';
import { tagRef } from '../lib/serialize';
import { isLeadership } from '../lib/auth-middleware';
import { isUniqueConstraintError } from '../services/tasks.service';
import type { AuthUser } from '../lib/auth-middleware';

const router = Router();

function requireUser(req: Request): AuthUser {
  if (!req.user) throw httpError(401, 'Authentication required');
  return req.user;
}

// Hex color only (3/4/6/8 digit forms): the stored value is rendered verbatim into an
// inline style for every viewer (TagChip), so it must be a color — not an arbitrary
// CSS string. React's CSSOM-based style assignment already prevents rule injection,
// this keeps the data clean at the source.
const createSchema = z.object({
  name: z.string().trim().min(1, 'Tag name is required').max(60, 'Tag name is too long (60 characters max)'),
  color: z
    .string()
    .regex(/^#[0-9a-fA-F]{3,8}$/, 'Color must be a hex value like #7c5cff')
    .optional()
    .nullable(),
});

// GET / — all tags, any authenticated user.
router.get('/', aw(async (req, res) => {
  requireUser(req);
  const tags = await prisma.tag.findMany({ orderBy: { name: 'asc' } });
  res.json({ tags: tags.map(tagRef) });
}));

// POST / — create a tag (leadership only). A case-insensitive duplicate name
// returns the existing tag unchanged, so concurrent creates stay idempotent: the
// pre-check is advisory and the UNIQUE constraint is the real guard — the loser of
// a same-name race maps P2002 to the documented return-the-existing behavior
// instead of surfacing a 500.
router.post('/', aw(async (req, res) => {
  const user = requireUser(req);
  if (!isLeadership(user)) throw httpError(403, 'Only leadership can create tags');
  const input = createSchema.parse(req.body);
  const name = input.name.trim();
  if (name.length === 0) throw httpError(400, 'Tag name is required');

  const existing = await prisma.tag.findMany();
  const duplicate = existing.find((t) => t.name.toLowerCase() === name.toLowerCase());
  if (duplicate) {
    res.json({ tag: tagRef(duplicate) });
    return;
  }

  try {
    const tag = await prisma.tag.create({
      data: { name, color: input.color ?? null, createdBy: user.id },
    });
    res.json({ tag: tagRef(tag) });
  } catch (err) {
    if (isUniqueConstraintError(err)) {
      // Concurrent create won the name — return the winner, per the contract.
      const all = await prisma.tag.findMany();
      const winner = all.find((t) => t.name.toLowerCase() === name.toLowerCase());
      if (winner) {
        res.json({ tag: tagRef(winner) });
        return;
      }
    }
    throw err;
  }
}));

export default router;
