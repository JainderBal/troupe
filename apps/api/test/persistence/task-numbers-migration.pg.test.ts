import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { MIGRATIONS_FOLDER, runMigrations } from '../../src/infra/db/migrate.js';
import { MemoryLogger } from '../../src/testing/memory-logger.js';
import { useTestDatabase } from '../../src/testing/postgres.js';
import { withClient } from '../../src/testing/postgres-admin.js';

// Empty: the test migrates to just before task numbers, makes tasks, then runs the rest.
const testDatabase = useTestDatabase({ empty: true });
const before = mkdtempSync(join(tmpdir(), 'troupe-before-task-numbers-'));
afterAll(() => rmSync(before, { recursive: true, force: true }));

/** The migrations folder as it was before task numbers (#28): later entries left out. */
function migrationsBeforeTaskNumbers(): string {
  cpSync(MIGRATIONS_FOLDER, before, { recursive: true });
  const journalPath = join(before, 'meta', '_journal.json');
  const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as { entries: { tag: string }[] };
  const at = journal.entries.findIndex(({ tag }) => tag.endsWith('_task_numbers'));
  expect(at).toBeGreaterThan(0);
  writeFileSync(journalPath, JSON.stringify({ ...journal, entries: journal.entries.slice(0, at) }));
  return before;
}

describe('the task numbers migration (#28)', () => {
  it('numbers the tasks of each project in the order they were made', async () => {
    const logger = new MemoryLogger();
    await runMigrations({ url: testDatabase.url, logger, folder: migrationsBeforeTaskNumbers() });

    const user = '00000000-0000-7000-8000-000000000001';
    const spring = '00000000-0000-7000-8000-000000000011';
    const summer = '00000000-0000-7000-8000-000000000012';
    const empty = '00000000-0000-7000-8000-000000000013';
    await withClient(testDatabase.url, async (client) => {
      await client.query(
        `insert into users (id, clerk_user_id, display_name, timezone, created_at, updated_at)
         values ($1, 'user_numbers', 'Creator', 'UTC', now(), now())`,
        [user],
      );
      for (const [id, title] of [
        [spring, 'Spring'],
        [summer, 'Summer'],
        [empty, 'Nothing yet'],
      ]) {
        await client.query(
          `insert into projects (id, title, timezone, status, created_by, created_at, updated_at)
           values ($1, $2, 'UTC', 'forming', $3, now(), now())`,
          [id, title, user],
        );
      }
      // Made out of id order, and two at the same moment: time first, then id.
      const tasks = [
        ['00000000-0000-7000-8000-000000000103', spring, 'Third', '2026-01-03'],
        ['00000000-0000-7000-8000-000000000101', spring, 'First', '2026-01-01'],
        ['00000000-0000-7000-8000-000000000105', spring, 'Second, by id', '2026-01-02'],
        ['00000000-0000-7000-8000-000000000104', spring, 'Second', '2026-01-02'],
        ['00000000-0000-7000-8000-000000000201', summer, 'Only', '2026-01-05'],
      ];
      for (const [id, project, title, day] of tasks) {
        await client.query(
          `insert into tasks (id, project_id, title, kind, status, priority, labels, rank,
             requires_review, created_by, created_at, updated_at)
           values ($1, $2, $3, 'work', 'todo', 'normal', '{}', $4, false, $5, $6, $6)`,
          [id, project, title, `i${String(id).slice(-3)}`, user, `${String(day)}T09:00:00Z`],
        );
      }
    });

    expect(await runMigrations({ url: testDatabase.url, logger })).toMatchObject({
      applied: expect.any(Number) as number,
    });

    await withClient(testDatabase.url, async (client) => {
      const numbered = await client.query<{ project_id: string; title: string; number: number }>(
        'select project_id, title, number from tasks order by project_id, number',
      );
      expect(numbered.rows).toEqual([
        { project_id: spring, title: 'First', number: 1 },
        { project_id: spring, title: 'Second', number: 2 },
        { project_id: spring, title: 'Second, by id', number: 3 },
        { project_id: spring, title: 'Third', number: 4 },
        { project_id: summer, title: 'Only', number: 1 },
      ]);
      const counters = await client.query<{ project_id: string; last_number: number }>(
        'select project_id, last_number from task_counters order by project_id',
      );
      expect(counters.rows).toEqual([
        { project_id: spring, last_number: 4 },
        { project_id: summer, last_number: 1 },
      ]);
    });
  });
});
