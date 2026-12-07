import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts', 'test/**/*.test.ts'],
    exclude: ['test/fixtures/**', 'node_modules/**'],
    environment: 'node',
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: [
        'src/**/*.test.ts',
        'src/testing/**',
        // Process entry points: exercised by the smoke script, not unit tests.
        'src/main.ts',
        'src/worker.ts',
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
