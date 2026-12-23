# CI/CD

Every change to `main` passes through GitHub Actions. The short version is in `CONTRIBUTING.md`; this page explains what runs, why, and how to react when something is red.

## CI — the quality gate (`.github/workflows/ci.yml`)

CI runs on every pull request targeting `main` and on every push to `main`. It has eight jobs — two package quality gates (server, client), two end-to-end verification jobs (PostgreSQL integration tests, clean-install setup), and four security checks. Seven belong in the required-check set before merge (see Branch protection below); the eighth (Dependency Review) is fully configured but waits on a one-time repository setting (see its section below).

### Server Quality Gate

Runs in `server/` on Node 22, from a fresh clone (nothing from a contributor's machine is reused):

1. `npm ci` — install exactly what `package-lock.json` pins.
2. `npx prisma validate --schema prisma/schema.prisma` — the product schema must be valid before anything else runs.
3. `npm run generate:all` — regenerate both Prisma clients: the PostgreSQL product client and the SQLite variant.
4. **Generation validation** — a `node -e` step requires both `src/generated/client` and `src/generated/client-test` to export `PrismaClient`; a half-generated tree fails the gate instead of failing later with confusing "cannot find module" errors.
5. `npm run lint`
6. `npm run typecheck`
7. `npm test` — `test` runs `test:prepare` first, which generates BOTH Prisma clients (the gitignored PostgreSQL product client that `src/db.ts` imports unconditionally AND the SQLite variant), derives the SQLite schema from it, and force-pushes a throwaway `test.db`. No database service container is needed in this job; the suite is fully self-contained — the product provider itself is covered by the PostgreSQL Integration Tests job below.
8. `npm run build`

**Why `generate:all` runs first:** the generated Prisma clients live in `server/src/generated/` (`client` and `client-test`), which is gitignored — a fresh clone has none of them. `src/db.ts` statically imports **both** (the server picks the SQLite one when `SDC_USE_SQLITE=1`), so lint, typecheck, and build all fail with "cannot find module" errors on a fresh clone unless both are generated up front. Generating both makes every later step meaningful.

### Client Quality Gate

Runs in `client/` on Node 22:

1. `npm ci`
2. `npm run lint`
3. `npm run typecheck`
4. `npm test` — vitest + React Testing Library component tests in `src/**/__tests__/` (jsdom). They pin the role-dependent UI: New Task visibility for LEAD/CO_LEAD, its absence for CORE_MEMBER and while auth resolves, department defaulting/locking on the create form, and the contextual Delete action (own-department tasks only, confirmation required, single request, toasts, list refresh).
5. `npm run build`

### PostgreSQL Integration Tests

The product database is PostgreSQL, so the suite must prove itself against real PostgreSQL — not only the SQLite stand-in used by the Server Quality Gate. This job starts a `postgres:16-alpine` service container (ephemeral, per-run, health-checked with `pg_isready` before any step runs) and then, in `server/`:

1. `npm ci`
2. `npm run generate:all` — both Prisma clients (the suite's own setup test fails fast if either is missing).
3. `npx prisma db push --schema prisma/schema.prisma --skip-generate` with `DATABASE_URL=postgresql://sdc:sdc@localhost:5432/sdc_test` — applies the product schema to the real provider. The schema is authored FOR PostgreSQL, so it must apply cleanly; this is the same DDL path a deployment uses.
4. `npm run test:pg` — the SAME server vitest suite against PostgreSQL.

**How the provider switch works:** `test:pg` is `cross-env SDC_USE_SQLITE=0 vitest run`. It deliberately skips `test:prepare` (which force-resets the SQLite `test.db` and would point the suite at SQLite). `server/vitest.config.ts` defaults the run to the SQLite test database and switches provider only when the runner explicitly sets `SDC_USE_SQLITE` to something other than `'1'` — in that mode the pre-set `DATABASE_URL` is passed through; in the default mode it is pinned to `file:./test.db` so a stray `DATABASE_URL` in the shell/runner can never hijack `npm test` (that hazard was observed locally). `src/db.ts` then picks the PostgreSQL product client whenever `SDC_USE_SQLITE !== '1'`. Nothing else changes: same tests, same helpers (`src/tests/helpers.ts` is Prisma-Client-API-only, no raw SQL), same expectations.

To run it against your own PostgreSQL locally:

```bash
npm --prefix server run generate:all
(cd server && DATABASE_URL="postgresql://user:pass@localhost:5432/sdc_test" npx prisma db push --schema prisma/schema.prisma --skip-generate)
DATABASE_URL="postgresql://user:pass@localhost:5432/sdc_test" npm --prefix server run test:pg
```

The SQLite run stays the default for `npm test` — a local PostgreSQL is NOT required to contribute.

### Clean-Install Setup Verification

Spec requirement: "Clean-install setup is tested." From a bare checkout (nothing generated — `server/src/generated` is gitignored) this job runs the exact developer onboarding path:

1. `npm run setup:demo` at the root — `install-all` (root + server + client), generate BOTH Prisma clients, push the SQLite demo schema, seed it; the job then asserts `server/prisma/demo.db` exists (Prisma resolves `file:./demo.db` relative to the schema directory). This is the end-to-end proof of the one-command demo setup: the Phase-1 P0 defects (partial client generation, broken SQLite push/seed) can never silently regress.
2. It then deletes `server/src/generated` and runs `npm --prefix server run test:prepare` ALONE — asserting that BOTH `server/src/generated/client` and `server/src/generated/client-test` come back exporting `PrismaClient`. That proves a contributor's first `npm --prefix server test` on a fresh clone is self-sufficient: `test:prepare` generates everything, no prior `generate:all` step needed.

This job intentionally exercises the DEVELOPER path (`npm install` through `install-all`, not `npm ci`): it verifies the documented onboarding flow itself. The quality-gate jobs keep using `npm ci` against the committed lockfiles only.

### Security Audit

The hard gate is `npm audit --omit=dev --audit-level=high` in both `server/` and `client/` — the **runtime** dependency tree, which is what ships in the artifact. It fails on high/critical advisories. Lower-severity findings are reported in the log but do not block. Run it locally with `npm run audit` at the root.

The same CI job also prints a **full-tree** advisory report (dev tooling included) as an informational step that never fails the gate. The dev-only chains (test/build tooling: vitest, vite, esbuild, jsdom) currently carry advisories whose fixes require major-version upgrades of the test infrastructure — deliberately deferred as follow-up work rather than bundled into feature PRs ("avoid arbitrary dependency upgrades"). The runtime tree — what actually gets deployed — is and stays clean.

**Recent history:** this gate caught exactly what it exists for — the runtime tree carried real advisories (nodemailer, zod, react-router-dom, and the prisma config chain). They were fixed by deliberate security-driven upgrades (zod 3 → 4, nodemailer 6 → 10, react-router-dom 6 → 7) with the full test suite re-run as compatibility evidence, plus a non-breaking `npm audit fix` for the prisma chain — not by blanket `--force` upgrades.

### CodeQL Security Analysis

GitHub-native static analysis (`javascript-typescript`) on the whole repo, on both PRs and pushes. It uploads findings as SARIF to the repo's **Security → Code scanning** tab. The job carries only the permissions it needs (`security-events: write`).

### Dependency Review

Runs **only on pull requests** (that is when a diff of dependencies exists). It fails the PR if the newly introduced dependencies bring vulnerabilities of severity **high or critical**, and also surfaces license information. Baseline findings in existing lockfiles are the Security Audit's job, not this one's.

> **Current status — one-time owner action required.** This repository's **Dependency graph is disabled**, and it can only be enabled by the repo owner in the web UI: **Settings → Security and quality → Advanced Security → "Dependency graph" → Enable** (a consent click granting GitHub read-only access; the REST API `security_and_analysis` PATCH silently ignores the field, and the dependency submission API returns 404 "dependency graph is disabled" — verified). While the graph is off, the check **cannot pass** — it fails with an explanatory error — so it is deliberately **not in the required-check set yet**. After the owner enables it: snapshots generate automatically from the npm lockfiles on the next push/PR, the check goes green, and it should be added to the required status checks:
>
> ```bash
> # add the check once the dependency graph is enabled
> gh api -X PUT repos/tatha07/SDC_comms/branches/main/protection \
>   -f 'required_status_checks[strict]=true' \
>   -f 'required_status_checks[checks][]=Server Quality Gate' \
>   -f 'required_status_checks[checks][]=Client Quality Gate' \
>   -f 'required_status_checks[checks][]=PostgreSQL Integration Tests' \
>   -f 'required_status_checks[checks][]=Clean-Install Setup Verification' \
>   -f 'required_status_checks[checks][]=Security Audit' \
>   -f 'required_status_checks[checks][]=CodeQL Security Analysis' \
>   -f 'required_status_checks[checks][]=Secret Scanning' \
>   -f 'required_status_checks[checks][]=Dependency Review' \
>   -F 'enforce_admins=true' -F 'required_pull_request_reviews=null' -F 'restrictions=null' \
>   -F 'allow_force_pushes=false' -F 'allow_deletions=false'
> ```

The check itself is fully configured (`fail-on-severity: high`, runtime scope by default, SHA-pinned action, `contents: read`) — nothing else needs to change to activate it.

### Secret Scanning

`gitleaks/gitleaks-action` scans the **full git history** (checkout with `fetch-depth: 0`), not just the tip — a leaked token can hide in an old commit. Any detected secret fails the job. The repo belongs to a personal account, so no `GITLEAKS_LICENSE` is needed. PR commenting and SARIF upload are disabled so the job needs no token scopes beyond `contents: read`; findings appear in the job log and step summary.

### Housekeeping

- `concurrency` with `cancel-in-progress: true`: pushing a new commit to the same PR cancels the now-stale run, so runner minutes are not wasted.
- `permissions: contents: read` at the workflow level — the default grant for every job is read-only; CodeQL overrides with exactly the one extra scope it needs.
- npm caching keyed on each package's `package-lock.json`.
- **All actions are pinned to verified commit SHAs** (with the tag noted in a comment), never floating tags — a hijacked tag cannot change what runs in this repo.
- Node 22 everywhere; `npm ci` against the committed lockfiles only — CI never installs anything not pinned in a lockfile.

## CD — verify, package, and hand off (`.github/workflows/cd.yml`)

On merge to `main` (and via manual `workflow_dispatch`), CD runs a four-stage pipeline:

1. **Verify release quality** — re-runs the package gates on `main` (server: install, schema validation, generation + validation, lint, typecheck, tests, build; client: install, lint, typecheck, component tests, build). The CI-only jobs — PostgreSQL integration tests, clean-install setup verification, CodeQL, Dependency Review, history-wide secret scanning — run on the same commit via `ci.yml` (CI also fires on pushes to `main`), so CD does not duplicate them. Nothing is packaged from an unverified tree: every later stage `needs` this one.
2. **Package release artifacts** — production builds of both packages, then `scripts/validate-artifacts.mjs write`:
   - structural validation (server `dist/index.js`/`app.js` + both generated clients present and non-trivial; client `index.html` present and referencing its hashed assets, which must exist on disk),
   - a **sha256 checksum of every file** in both build outputs,
   - `deploy/metadata.json` with build + dependency metadata (git SHA, timestamp, node/npm versions, lockfile dependency counts, file count, total size).
   - The artifact `sdc-workspace-dist` (both dist trees + metadata) is uploaded with `if-no-files-found: error`, 14-day retention.
3. **Deployment readiness check** — downloads the artifact and re-validates it byte-for-byte against its own `metadata.json` checksums (this also proves the upload/download path didn't corrupt anything), then prints a summary that says exactly what happened: **release artifacts READY — deployment is MANUAL** (the pipeline builds and validates; it never deploys, and no hosting credential exists in this repository).
4. **Post-deployment health check** — manual only: dispatch CD with a `base_url` input after deploying, and the job polls `<base_url>/api/health` until it returns `{ ok: true }` (10 tries, 2 s apart) using `scripts/health-check.mjs`.

### Deployment is a documented manual handoff

There is **no hosting target or deployment credential in this repository** — that is deliberate (do not invent one). The handoff procedure:

1. Merge lands on `main` → CD runs verify → package → readiness. All three green means a validated artifact exists.
2. Download `sdc-workspace-dist` from the CD run page (**Actions** tab → latest CD run on `main` → Artifacts).
3. Unzip; you get `server/dist` (self-contained: API + generated Prisma clients), `client/dist` (the SPA the server also serves), and `deploy/metadata.json` (provenance + checksums).
4. Provision PostgreSQL, set `server/.env` (`DATABASE_URL`, a real `SESSION_SECRET`, optional SMTP), push the schema (`npx prisma db push`), then `node server/dist/index.js` — it serves the API, Socket.IO and the SPA from one origin.
5. Verify with the same tooling CD uses:
   ```bash
   node scripts/validate-artifacts.mjs check <unzipped-artifact-dir>
   node scripts/health-check.mjs https://your-deployment.example.com
   ```
   Or dispatch the CD workflow with `base_url` to run the health check in CI.

A failed gate anywhere above means **no release-ready artifact**: the package job never runs, and the readiness job is what marks a build READY.

## Branch protection on `main`

These rules are what make the gates mandatory rather than advisory:

- **Pull requests only** — no direct pushes to `main`, ever.
- **Required status checks** (exact names): `Server Quality Gate`, `Client Quality Gate`, `PostgreSQL Integration Tests`, `Clean-Install Setup Verification`, `Security Audit`, `CodeQL Security Analysis`, `Secret Scanning`. A PR is not mergeable until all are green. (`Dependency Review` is fully configured but waits on the one-time dependency-graph enablement above — add it to the required set as soon as that is done.)
- **Strict up-to-date branches** — your branch must be current with `main` before merging. If `main` moved under you, run `git fetch origin && git rebase origin/main` (or merge `origin/main`), fix anything that broke, and push again; CI reruns on the new head.
- **Enforced for admins** — admins get no bypass.
- **Force pushes disallowed** — history on `main` cannot be rewritten.

## Reading a failure

Open the PR → **Checks** tab (or the failed run under the Actions tab). Each gate's steps are exactly the local commands, so the failing step's name already tells you what to run locally:

- **`npm ci` failed** — your lockfile is out of sync with `package.json` (usually after hand-editing dependencies). Run `npm install` in the affected package and commit the refreshed lockfile.
- **`npm run lint` failed** — the linter output lists file, line, and rule. Run `npm --prefix server run lint` / `npm --prefix client run lint` to reproduce.
- **`npm run typecheck` failed** — plain `tsc` errors with file and line. Fastest to read; usually a real bug or a stale type.
- **`npm test` failed** — vitest prints the failing test name and assertion diff. Reproduce with `npm --prefix server run test` / `npm --prefix client run test`; the server suite prepares its own throwaway SQLite database, so your local dev database is untouched.
- **`npm run build` failed** — build output; rare when typecheck already passed, usually a build-specific config issue.
- **PostgreSQL Integration Tests failed** — the suite passed on SQLite but failed against the real provider (container/connection issue, or genuinely provider-specific behavior). Reproduce locally: `DATABASE_URL="postgresql://…" npm --prefix server run test:pg` — the failing test name prints exactly like the SQLite run.
- **Clean-Install Setup Verification failed** — the documented one-command setup broke on a clean checkout. Reproduce exactly: fresh clone → `npm run setup:demo` → `rm -rf server/src/generated` → `npm --prefix server run test:prepare`. Do not "fix" it by adding preparatory steps to the job — the point is that zero extra steps are needed.
- **Security Audit failed** — a high/critical advisory in the **runtime** tree of a lockfile. Read the advisory link in the log; upgrade the affected dependency deliberately (lockfile + any code changes through a PR) and re-run the suite — do not blanket-run `npm audit fix --force`. Full-tree advisories in dev tooling appear in the informational step and do not block the gate.
- **CodeQL failed** — a security query flagged real code. Open the finding under **Security → Code scanning alerts**; fix the code path (not the query).
- **Dependency Review failed** — the PR introduced a dependency version with a high/critical vulnerability. Pick a non-vulnerable version of that dependency in the PR.
- **Secret Scanning failed** — a real secret is in the history. Do not just remove it and push: **rotate the credential first**, then remove it (rewriting history on `main` is disallowed — consult the maintainers).

Fix locally, push, and CI reruns automatically on the new commit.

## Running the same checks locally

```bash
npm run verify   # lint + typecheck + BOTH test suites + build (server & client)
npm run audit    # runtime dependency audit (high/critical fail) for both packages
```

Green `verify` + `audit` before pushing means the gates should pass too. Individual pieces are also available at the root: `npm run lint`, `npm run typecheck`, `npm test`, `npm run build`, or target one package with `npm --prefix server run …` / `npm --prefix client run …`. The PostgreSQL integration run is `DATABASE_URL="postgresql://…" npm --prefix server run test:pg` (see its section above; it needs a reachable PostgreSQL and is otherwise run by CI). CodeQL, Dependency Review and history-wide secret scanning only run in CI (they need GitHub infrastructure) — keep secrets out of the tree and they will never be the thing that goes red.

## If a red PR must be blocked

It cannot be merged — that is the point. Required checks, admin enforcement, and the no-force-push rule leave no override path for a red PR. You do not need to police anyone manually; the merge queue enforces itself. If a PR is red and its author is unreachable, close the PR — `main` stays green either way.
