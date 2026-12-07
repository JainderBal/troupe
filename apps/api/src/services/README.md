# services

Use cases: one method per action a person or agent can take. Services check permissions, load aggregates through repository interfaces, apply domain rules, save, and record domain events, all inside a unit of work.

- Imports: `domain/`, `ports/`, `repositories/` (interfaces only).
- Never imports `infra/`, `http/`, `mcp/`, `jobs/` or `repositories/memory/`.
