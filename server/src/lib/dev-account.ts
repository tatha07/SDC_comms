// The single seeded bootstrap account for dev/demo databases (prisma/seed.ts
// provisions it with the email below). It carries lead-team powers across ALL
// departments — one login covers every domain (task/project creation, deletion,
// coordinator changes, announcements, task discussions, club-wide dashboard) —
// because a developer validating the whole club surface should not have to log in
// and out of four department-scoped accounts.
//
// This is an EMAIL MARKER, not a new role value: regular roles stay
// department-scoped, and the marker only ever exists on databases seeded from
// prisma/seed.ts. It is also structurally inert when NODE_ENV=production (see
// isDevAccount) — even if a production database were seeded by mistake, the
// account would hold no club-wide powers there. The comparison is
// case-insensitive so the marker survives email-casing quirks (login lowercases
// before the DB lookup, but sessions carry the stored email verbatim).
export const DEV_ACCOUNT_EMAIL = 'dev@sdc.dev';

/**
 * True when `user` is the seeded dev/demo bootstrap account (case-insensitive email match).
 * Inert in production: read from process.env at CALL time (not the cached env module) so
 * the claim "dev/demo only" is structural, not procedural — if a production database ever
 * gets seeded (or an admin provisions this email) despite the warnings, the account behaves
 * as the plain department lead its role says, with none of the club-wide powers. Tests keep
 * working because vitest runs with NODE_ENV=test, dev/demo with NODE_ENV unset or development.
 */
export function isDevAccount(user: { email: string } | undefined | null): boolean {
  if (process.env.NODE_ENV === 'production') return false;
  return !!user && user.email.toLowerCase() === DEV_ACCOUNT_EMAIL;
}
