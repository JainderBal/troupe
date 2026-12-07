# repositories/memory

In-memory repository versions used by tests and `DATA_DRIVER=memory`.

- They implement the interfaces in `repositories/` and must pass the same contract tests as Postgres.
- Only the composition root (`container.ts`) and tests may import them.
