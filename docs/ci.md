# CI/CD

Every change to `main` passes through GitHub Actions. The short version is in `CONTRIBUTING.md`; this page explains what runs, why, and how to react when something is red.

## CI — the quality gate (`.github/workflows/ci.yml`)

CI runs on every pull request targeting `main` and on every push to `main`. It has two independent jobs, one per package. Both must pass before a PR is mergeable.

### Server Quality Gate

Runs in `server/` on Node 22, from a fresh clone (nothing from a contributor's machine is reused):

1. `npm ci` — install exactly what `package-lock.json` pins.
2. `npm run generate:all` — regenerate both Prisma clients: the PostgreSQL product client and the SQLite variant.
3. `npm run lint`
4. `npm run typecheck`
5. `npm test` — `test` runs `test:prepare` first, which derives the SQLite schema, generates the SQLite client variant, and pushes a throwaway `test.db`. No database service container is needed; the suite is fully self-contained.
6. `npm run build`

**Why `generate:all` runs first:** the generated Prisma clients live in `server/src/generated/` (`client` and `client-test`), which is gitignored — a fresh clone has none of them. `src/db.ts` statically imports **both** (the server picks the SQLite one when `SDC_USE_SQLITE=1`), so lint, typecheck, and build all fail with "cannot find module" errors on a fresh clone unless both are generated up front. Generating both makes every later step meaningful.

### Client Quality Gate

Runs in `client/` on Node 22:

1. `npm ci`
2. `npm run lint`
3. `npm run typecheck`
4. `npm run build`

### Housekeeping

- `concurrency` with `cancel-in-progress: true`: pushing a new commit to the same PR cancels the now-stale run, so runner minutes are not wasted.
- `permissions: contents: read` — the workflows cannot write anything to the repo.
- npm caching keyed on each package's `package-lock.json`.

## CD — build and package (`.github/workflows/cd.yml`)

On merge to `main` (and via manual `workflow_dispatch`), CD builds both packages for real and uploads the outputs as one artifact:

- `server`: `npm ci` → `npm run generate:all` → `npm run build` → `server/dist`
- `client`: `npm ci` → `npm run build` → `client/dist`

The artifact is named `sdc-workspace-dist` and is kept for 14 days.

### Downloading the dist artifact

Repo page → **Actions** tab → pick the latest **CD** run on `main` → scroll to the **Artifacts** section at the bottom of the run page → download `sdc-workspace-dist`. Unzip it and you get both build outputs: `node server/dist/index.js` serves the API plus the SPA (point `client/dist` at the server, which is how the single-origin production setup works).

## Branch protection on `main`

These rules are what make the gates mandatory rather than advisory:

- **Pull requests only** — no direct pushes to `main`, ever.
- **Required status checks** — `Server Quality Gate` and `Client Quality Gate` (exact names). A PR is not mergeable until both are green.
- **Strict up-to-date branches** — your branch must be current with `main` before merging. If `main` moved under you, run `git fetch origin && git rebase origin/main` (or merge `origin/main`), fix anything that broke, and push again; CI reruns on the new head.
- **Enforced for admins** — admins get no bypass.
- **Force pushes disallowed** — history on `main` cannot be rewritten.

## Reading a failure

Open the PR → **Checks** tab (or the failed run under the Actions tab). Each gate's steps are exactly the local commands, so the failing step's name already tells you what to run locally:

- **`npm ci` failed** — your lockfile is out of sync with `package.json` (usually after hand-editing dependencies). Run `npm install` in the affected package and commit the refreshed lockfile.
- **`npm run lint` failed** — the linter output lists file, line, and rule. Run `npm --prefix server run lint` / `npm --prefix client run lint` to reproduce.
- **`npm run typecheck` failed** — plain `tsc` errors with file and line. Fastest to read; usually a real bug or a stale type.
- **`npm test` failed** — vitest prints the failing test name and assertion diff. Reproduce with `npm --prefix server run test`; it prepares its own throwaway SQLite database, so your local dev database is untouched.
- **`npm run build` failed** — build output; rare when typecheck already passed, usually a build-specific config issue.

Fix locally, push, and CI reruns automatically on the new commit.

## Running the same checks locally

```bash
npm run verify
```

That is the whole gate: lint + typecheck + tests + build, both packages, in the same order CI runs them (server tests are the only test suite — the client has none yet, so `npm test` covers the server). Green `verify` before pushing means the gates should pass too. Individual pieces are also available at the root: `npm run lint`, `npm run typecheck`, `npm test`, `npm run build`, or target one package with `npm --prefix server run …` / `npm --prefix client run …`.

## If a red PR must be blocked

It cannot be merged — that is the point. Required checks, admin enforcement, and the no-force-push rule leave no override path for a red PR. You do not need to police anyone manually; the merge queue enforces itself. If a PR is red and its author is unreachable, close the PR — `main` stays green either way.
