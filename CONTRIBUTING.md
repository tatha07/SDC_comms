# Contributing to SDC Workspace

The short guide to getting a change merged. Details live in `docs/ci.md`; conventions in `docs/AGENT_CONTEXT.md`.

## Setup

```bash
npm run setup
```

Installs `server/` and `client/` dependencies, generates the Prisma client, pushes the schema to your local database, and provisions the four departments plus the single dev account (no mock data — the app runs on real data from there; see README §9). See the README if you need a different database configuration (SQLite demo mode, Postgres, etc.).

## The golden rule

Run this before every push:

```bash
npm run verify
```

It runs lint, typecheck, **both test suites** (177 server tests + 52 client component tests), and build across both packages — the same sequence CI runs on your pull request. If it fails locally, it will fail in CI. Fix it before pushing and save everyone the round trip.

Also keep the tree secret-free and the runtime dependencies clean:

```bash
npm run audit   # fails on high/critical advisories in either package's RUNTIME tree
```

CI additionally runs CodeQL analysis, dependency review of your PR's diff, and a full-history secret scan (gitleaks) — none of those can be run locally, so never commit credentials, tokens, or `.env` files.

## Pull request workflow

1. Branch off `main` (`git checkout -b my-branch`).
2. Commit your changes. Short imperative subject, e.g. `Add task filter chips`.
3. Push and open a pull request against `main`.
4. Wait for the required checks to go green:
   - **Server Quality Gate** — install, Prisma schema validation, client generation (+ validation), lint, typecheck, tests (throwaway SQLite database), build.
   - **Client Quality Gate** — install, lint, typecheck, component tests (Vitest + React Testing Library), build.
   - **Security Audit** — `npm audit --omit=dev --audit-level=high` on both packages' runtime trees.
   - **CodeQL Security Analysis** — static security analysis of the whole repo.
   - **Dependency Review** — blocks newly introduced dependencies with high/critical vulnerabilities. Configured and running, but advisory until the repo owner enables the **Dependency graph** once in the web UI (Settings → Advanced Security — see docs/ci.md); it joins the required set right after that.
   - **Secret Scanning** — gitleaks over the full git history.
5. Merge once everything is green, then delete your branch.

If a check is red, open it and read the failing step's log. The steps are the local commands where possible, so you can reproduce them (`npm --prefix server run typecheck`, `npm --prefix client run test`, `npm run audit`, …). `docs/ci.md` has a longer guide to reading failures — including what to do (rotate first!) if secret scanning ever goes red.

## Branch protection on `main`

`main` is protected — pull requests only:

- No direct pushes and no force pushes.
- Required checks `Server Quality Gate`, `Client Quality Gate`, `Security Audit`, `CodeQL Security Analysis` and `Secret Scanning` must pass before merge (`Dependency Review` joins them once the dependency graph is enabled — see docs/ci.md).
- Your branch must be up to date with `main` before merging.
- The rules apply to admins too.

A red PR therefore cannot be merged. That is the point: broken code does not land on `main`, for anyone.
