# repositories

Repository **interfaces**: how services load and save aggregates (`get`, `getForUpdate`, `save`, queries).

- Imports: `domain/` and `ports/` only.
- In-memory versions live in `memory/` (tests and local runs); Postgres versions live in `infra/db/`.
- Both versions pass the same contract tests.
