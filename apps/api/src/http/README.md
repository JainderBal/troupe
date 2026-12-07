# http

The HTTP controller layer (Hono + OpenAPI): routes validate input with zod, call one service method, and map the result or `DomainError` to a response. No business rules live here.

- Imports: `services/`, `domain/`, `ports/`, `config/`.
- Never imports `repositories/`, `infra/` or `jobs/`.
