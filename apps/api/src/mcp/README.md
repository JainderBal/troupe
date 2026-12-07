# mcp

The MCP controller layer: tools that creators' own Claude Code calls through `/mcp`. Like `http/`, each tool validates its input with zod and calls services; it holds no business rules.

- Imports: `services/`, `domain/`, `ports/`, `config/`.
- Never imports `repositories/`, `infra/` or `jobs/`.
