import { defineConfig } from 'vitest/config';

/**
 * The Postgres suites (`*.pg.test.ts`) and the other suites that need Docker (`*.docker.test.ts`,
 * such as stripe-mock): `node --run test:pg`. A global setup starts one Postgres container with
 * Testcontainers (or uses TEST_DATABASE_URL), migrates a template database, and each test file
 * clones its own database from it.
 */
export default defineConfig({
  test: {
    // The db adapter's plain unit tests run here too, so its coverage is measured in one place.
    include: [
      'src/**/*.pg.test.ts',
      'test/**/*.pg.test.ts',
      'src/infra/db/**/*.test.ts',
      'src/**/*.docker.test.ts',
    ],
    environment: 'node',
    globalSetup: ['test/setup/postgres.ts'],
    hookTimeout: 120_000,
    testTimeout: 30_000,
    coverage: {
      provider: 'v8',
      include: ['src/infra/db/**/*.ts'],
      exclude: ['src/**/*.test.ts'],
      reporter: ['text-summary'],
      reportsDirectory: 'coverage/postgres',
      thresholds: { lines: 90, statements: 90, functions: 90, branches: 80 },
    },
  },
});
