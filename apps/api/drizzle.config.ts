import { defineConfig } from 'drizzle-kit';

/**
 * drizzle-kit settings. `node --run db:generate` compares the schema with the migrations in
 * ./drizzle and writes the next SQL migration; `node --run db:migrate` applies them.
 */
export default defineConfig({
  dialect: 'postgresql',
  schema: './src/infra/db/schema/index.ts',
  out: './drizzle',
  casing: 'snake_case',
  strict: true,
});
