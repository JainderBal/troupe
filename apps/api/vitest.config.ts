import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts', 'test/**/*.test.ts'],
    // Suites that need Docker (Postgres, stripe-mock) run with vitest.postgres.config.ts
    // (node --run test:pg).
    exclude: ['test/fixtures/**', 'node_modules/**', '**/*.pg.test.ts', '**/*.docker.test.ts'],
    environment: 'node',
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: [
        'src/**/*.test.ts',
        'src/testing/**',
        // Covered by the Postgres suites, which have their own thresholds.
        'src/infra/db/**',
        // Process entry points: exercised by the smoke script and the Postgres suites.
        'src/main.ts',
        'src/worker.ts',
        'src/stripe-replay.ts',
      ],
      reporter: ['text-summary', 'html'],
      thresholds: {
        lines: 80,
        statements: 80,
        functions: 80,
        branches: 75,
        'src/domain/**': { lines: 90, statements: 90, functions: 90, branches: 85 },
        'src/services/**': { lines: 90, statements: 90, functions: 90, branches: 85 },
      },
    },
  },
});
