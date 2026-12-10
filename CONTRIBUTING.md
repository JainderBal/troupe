# Contributing to Troupe

## Workflow

1. **Start from an issue.** Every change has an issue with the scope, acceptance criteria and
   planned commits.
2. **Branch** from `main` as `feat/<issue-number>-<short-slug>`, for example
   `feat/12-creator-profiles`.
3. **Commit by layer.** A pull request has several commits that show the work: domain,
   repositories, services, controllers, tests, docs. Commit messages follow
   [Conventional Commits](https://www.conventionalcommits.org/), for example
   `feat(service): invitation service and expiry sweep`.
4. **Verify locally** before pushing:

   ```bash
   corepack pnpm verify
   ```

   `git status` must be clean: every new file is committed.

   Changes that touch persistence also run the Postgres suites, which need Docker (CI runs
   them on every pull request):

   ```bash
   corepack pnpm test:pg
   ```

   They start a Postgres 16 container with Testcontainers, and stripe-mock for the Stripe
   adapter's suite (`*.docker.test.ts`). To use an existing Postgres server instead, such as the
   one from `docker compose up -d`, set `TEST_DATABASE_URL=postgres://troupe@localhost:5432/troupe`.

5. **Open a pull request** whose description says `Closes #<issue-number>`, and fill in the
   checklist from the template.
6. **Squash merge** once CI is green. The branch is deleted after merging.

## Rules that are never broken

- `.env` and `.env.*` are git-ignored. Only `.env.example` is tracked, with placeholder values.
- Secrets are never printed, logged or committed. CI runs gitleaks on the full history.
- Stripe runs in test mode only. The config refuses live keys.
- There is no seed or demo data. Tests create the data they need.

## Architecture rules

The backend in `apps/api` is layered: domain → repositories → services → controllers (HTTP and
MCP), with one composition root (`container.ts`). The import rules are enforced by
dependency-cruiser as part of `verify`. See `docs/DESIGN.md` for the details.
