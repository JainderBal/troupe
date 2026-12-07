# jobs

Background job handlers (pg-boss): emails, webhooks follow-ups, sweeps, reminders. A handler decodes its payload and calls services; it must be safe to run twice.

- Imports: `services/`, `domain/`, `ports/`.
- Never imports `repositories/`, `infra/`, `http/` or `mcp/`.
