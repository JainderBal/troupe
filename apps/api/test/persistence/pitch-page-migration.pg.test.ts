import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { MIGRATIONS_FOLDER, runMigrations } from '../../src/infra/db/migrate.js';
import { MemoryLogger } from '../../src/testing/memory-logger.js';
import { useTestDatabase } from '../../src/testing/postgres.js';
import { withClient } from '../../src/testing/postgres-admin.js';

// Empty: the test migrates to just before the pitch page, makes projects, then runs the rest.
const testDatabase = useTestDatabase({ empty: true });
const before = mkdtempSync(join(tmpdir(), 'troupe-before-pitch-page-'));
afterAll(() => rmSync(before, { recursive: true, force: true }));

/** The migrations folder as it was before the pitch page (#90): later entries left out. */
function migrationsBeforePitchPage(): string {
  cpSync(MIGRATIONS_FOLDER, before, { recursive: true });
  const journalPath = join(before, 'meta', '_journal.json');
  const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as { entries: { tag: string }[] };
  const at = journal.entries.findIndex(({ tag }) => tag.endsWith('_pitch_page'));
  expect(at).toBeGreaterThan(0);
  writeFileSync(journalPath, JSON.stringify({ ...journal, entries: journal.entries.slice(0, at) }));
  return before;
}

describe('the pitch page migration (#90)', () => {
  it('keeps every story as the plan, and starts every page as a draft', async () => {
    const logger = new MemoryLogger();
    await runMigrations({ url: testDatabase.url, logger, folder: migrationsBeforePitchPage() });

    const user = '00000000-0000-7000-8000-000000000001';
    const told = '00000000-0000-7000-8000-000000000011';
    const untold = '00000000-0000-7000-8000-000000000012';
    const story = 'Line one.\n\nLine two, with a clapperboard 🎬 and “quotes”.';
    await withClient(testDatabase.url, async (client) => {
      await client.query(
        `insert into users (id, clerk_user_id, display_name, timezone, created_at, updated_at)
         values ($1, 'user_pitch', 'Creator', 'UTC', now(), now())`,
        [user],
      );
      await client.query(
        `insert into projects (id, title, story, timezone, status, created_by, created_at,
           updated_at)
         values ($1, 'Told', $2, 'UTC', 'forming', $3, now(), now())`,
        [told, story, user],
      );
      await client.query(
        `insert into projects (id, title, timezone, status, created_by, created_at, updated_at)
         values ($1, 'Untold', 'UTC', 'forming', $2, now(), now())`,
        [untold, user],
      );
    });

    expect(await runMigrations({ url: testDatabase.url, logger })).toMatchObject({
      applied: expect.any(Number) as number,
    });

    await withClient(testDatabase.url, async (client) => {
      const projects = await client.query(
        `select id, plan, description, pitch_video_url, page_status, page_token, page_opened_at,
           page_closed_at
         from projects order by id`,
      );
      const draft = {
        description: null,
        pitch_video_url: null,
        page_status: 'draft',
        page_token: null,
        page_opened_at: null,
        page_closed_at: null,
      };
      expect(projects.rows).toEqual([
        { id: told, plan: story, ...draft },
        { id: untold, plan: null, ...draft },
      ]);
      const columns = await client.query(
        `select column_name from information_schema.columns
         where table_name = 'projects' and column_name in ('story', 'plan')`,
      );
      expect(columns.rows).toEqual([{ column_name: 'plan' }]);
    });
  });
});
