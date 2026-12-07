import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { MIGRATIONS_FOLDER, runMigrations } from '../../src/infra/db/migrate.js';
import { MemoryLogger } from '../../src/testing/memory-logger.js';
import { useTestDatabase } from '../../src/testing/postgres.js';
import { withClient } from '../../src/testing/postgres-admin.js';

// Empty: the test migrates to just before done times, makes tasks, then runs the rest.
const testDatabase = useTestDatabase({ empty: true });
const before = mkdtempSync(join(tmpdir(), 'troupe-before-task-done-at-'));
afterAll(() => rmSync(before, { recursive: true, force: true }));

/** The migrations folder as it was before done times (#31): later entries left out. */
function migrationsBeforeDoneTimes(): string {
  cpSync(MIGRATIONS_FOLDER, before, { recursive: true });
  const journalPath = join(before, 'meta', '_journal.json');
  const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as { entries: { tag: string }[] };
  const at = journal.entries.findIndex(({ tag }) => tag.endsWith('_task_done_at'));
  expect(at).toBeGreaterThan(0);
  writeFileSync(journalPath, JSON.stringify({ ...journal, entries: journal.entries.slice(0, at) }));
  return before;
}

describe('the task done times migration (#31)', () => {
  it('gives each task already done the time it was last changed', async () => {
    const logger = new MemoryLogger();
    await runMigrations({ url: testDatabase.url, logger, folder: migrationsBeforeDoneTimes() });

    const user = '00000000-0000-7000-8000-000000000001';
    const project = '00000000-0000-7000-8000-000000000011';
    await withClient(testDatabase.url, async (client) => {
      await client.query(
        `insert into users (id, clerk_user_id, display_name, timezone, created_at, updated_at)
         values ($1, 'user_done_at', 'Creator', 'UTC', now(), now())`,
        [user],
      );
      await client.query(
        `insert into projects (id, title, timezone, status, created_by, created_at, updated_at)
         values ($1, 'Spring', 'UTC', 'forming', $2, now(), now())`,
        [project, user],
      );
      await client.query(`insert into task_counters (project_id, last_number) values ($1, 2)`, [
        project,
      ]);
      const tasks = [
        ['00000000-0000-7000-8000-000000000101', 1, 'Finished', 'done', '2026-01-04T10:00:00Z'],
        ['00000000-0000-7000-8000-000000000102', 2, 'Still going', 'in_progress', '2026-01-05'],
      ];
      for (const [id, number, title, status, updatedAt] of tasks) {
        await client.query(
          `insert into tasks (id, project_id, number, title, kind, status, priority, labels, rank,
             requires_review, created_by, created_at, updated_at)
           values ($1, $2, $3, $4, 'work', $5, 'normal', '{}', 'i', false, $6, '2026-01-01', $7)`,
          [id, project, number, title, status, user, updatedAt],
        );
      }
    });

    expect(await runMigrations({ url: testDatabase.url, logger })).toMatchObject({
      applied: expect.any(Number) as number,
    });

    await withClient(testDatabase.url, async (client) => {
      const rows = await client.query<{ title: string; done_at: Date | null }>(
        'select title, done_at from tasks order by number',
      );
      expect(rows.rows).toEqual([
        { title: 'Finished', done_at: new Date('2026-01-04T10:00:00Z') },
        { title: 'Still going', done_at: null },
      ]);
    });
  });
});
