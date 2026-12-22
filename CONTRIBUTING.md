# Contributing to SDC Workspace

The short guide to getting a change merged. Details live in `docs/ci.md`; conventions in `docs/AGENT_CONTEXT.md`.

## Setup

```bash
npm run setup
```

Installs `server/` and `client/` dependencies, generates the Prisma client, pushes the schema to your local database, and seeds demo data. See the README if you need a different database configuration (SQLite demo mode, Postgres, etc.).

## The golden rule

Run this before every push:

```bash
npm run verify
```

It runs lint, typecheck, tests, and build across both packages — the same sequence CI runs on your pull request. If it fails locally, it will fail in CI. Fix it before pushing and save everyone the round trip.

## Pull request workflow

1. Branch off `main` (`git checkout -b my-branch`).
2. Commit your changes. Short imperative subject, e.g. `Add task filter chips`.
3. Push and open a pull request against `main`.
4. Wait for both quality gates to go green:
   - **Server Quality Gate** — install, regenerate the Prisma client, lint, typecheck, tests (throwaway SQLite database), build.
   - **Client Quality Gate** — install, lint, typecheck, build.
5. Merge once both are green, then delete your branch.

If a gate is red, open it and read the failing step's log. The step is one of the commands above, so you can reproduce it locally (`npm --prefix server run typecheck`, `npm --prefix client run lint`, and so on). `docs/ci.md` has a longer guide to reading failures.

## Branch protection on `main`

`main` is protected — pull requests only:

- No direct pushes and no force pushes.
- Required checks `Server Quality Gate` and `Client Quality Gate` must pass before merge.
- Your branch must be up to date with `main` before merging.
- The rules apply to admins too.

A red PR therefore cannot be merged. That is the point: broken code does not land on `main`, for anyone.
