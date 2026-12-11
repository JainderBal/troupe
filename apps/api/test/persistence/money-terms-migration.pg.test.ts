import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { PostgresAgreementRepository } from '../../src/infra/db/agreement-repository.js';
import { sqlStateOf } from '../../src/infra/db/errors.js';
import { MIGRATIONS_FOLDER, runMigrations } from '../../src/infra/db/migrate.js';
import { PostgresTermsRepository } from '../../src/infra/db/terms-repository.js';
import { PostgresUnitOfWork } from '../../src/infra/db/unit-of-work.js';
import { MemoryLogger, silentLogger } from '../../src/testing/memory-logger.js';
import { useTestDatabase } from '../../src/testing/postgres.js';
import { withClient } from '../../src/testing/postgres-admin.js';
import { defaultMoneyTerms } from '../../src/testing/terms.js';

// Empty: the test migrates to just before money terms, agrees terms, then runs the rest.
const testDatabase = useTestDatabase({ empty: true });
const before = mkdtempSync(join(tmpdir(), 'troupe-before-money-terms-'));
afterAll(() => rmSync(before, { recursive: true, force: true }));

/** The migrations folder as it was before money terms (#95): later entries left out. */
function migrationsBeforeMoneyTerms(): string {
  cpSync(MIGRATIONS_FOLDER, before, { recursive: true });
  const journalPath = join(before, 'meta', '_journal.json');
  const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as { entries: { tag: string }[] };
  const at = journal.entries.findIndex(({ tag }) => tag.endsWith('_money_terms'));
  expect(at).toBeGreaterThan(0);
  writeFileSync(journalPath, JSON.stringify({ ...journal, entries: journal.entries.slice(0, at) }));
  return before;
}

describe('the money terms migration (#95)', () => {
  it('reads every earlier version back as shares, kept money and the defaults', async () => {
    const logger = new MemoryLogger();
    await runMigrations({ url: testDatabase.url, logger, folder: migrationsBeforeMoneyTerms() });

    const ada = '00000000-0000-7000-8000-000000000001';
    const grace = '00000000-0000-7000-8000-000000000002';
    const project = '00000000-0000-7000-8000-000000000011';
    const agreedId = '00000000-0000-7000-8000-000000000101';
    const openId = '00000000-0000-7000-8000-000000000102';
    await withClient(testDatabase.url, async (client) => {
      for (const [id, name] of [
        [ada, 'Ada'],
        [grace, 'Grace'],
      ] as const) {
        await client.query(
          `insert into users (id, clerk_user_id, display_name, created_at, updated_at)
           values ($1, $2, $3, now(), now())`,
          [id, `user_money_${name}`, name],
        );
      }
      await client.query(
        `insert into projects
           (id, title, timezone, status, activated_at, created_by, created_at, updated_at)
         values ($1, 'Spring', 'UTC', 'active', now(), $2, now(), now())`,
        [project, ada],
      );
      // Version 1, which both accepted, and Grace's counter, version 2, still open.
      const versions = [
        [agreedId, 1, null, ada, 'accepted', 6_000],
        [openId, 2, 1, grace, 'open', 5_000],
      ] as const;
      for (const [id, version, parent, proposer, status, adaBps] of versions) {
        await client.query(
          `insert into terms_proposals
             (id, project_id, version, parent_version, proposed_by, status, notes, created_at)
           values ($1, $2, $3, $4, $5, $6, 'Two films.', '2026-03-01')`,
          [id, project, version, parent, proposer, status],
        );
        await client.query(
          `insert into terms_split_lines (proposal_id, user_id, position, bps)
           values ($1, $2, 0, $3), ($1, $4, 1, $5)`,
          [id, ada, adaBps, grace, 10_000 - adaBps],
        );
      }
      await client.query(
        `insert into agreements
           (id, project_id, version, proposal_id, proposal_version, effective_from, notes)
         values ($1, $2, 1, $3, 1, '2026-03-02', 'Two films.')`,
        ['00000000-0000-7000-8000-000000000201', project, agreedId],
      );
      await client.query(
        `insert into agreement_split_lines (agreement_id, user_id, position, bps)
         values ($1, $2, 0, 6000), ($1, $3, 1, 4000)`,
        ['00000000-0000-7000-8000-000000000201', ada, grace],
      );
    });

    await runMigrations({ url: testDatabase.url, logger });

    const { db } = testDatabase.database;
    const uow = new PostgresUnitOfWork(db, silentLogger);
    const terms = new PostgresTermsRepository(uow);
    const agreements = new PostgresAgreementRepository(uow);
    // The project's creator had the idea, whoever proposed the version. Costs were repaid first
    // by default then (#143 turned that default off for terms proposed since).
    const money = { ...defaultMoneyTerms(ada), costsRepaidFirst: true };
    const shares = (adaBps: number) => [
      { userId: ada, kind: 'share', bps: adaBps },
      { userId: grace, kind: 'share', bps: 10_000 - adaBps },
    ];
    expect(await terms.get(project, 1)).toMatchObject({ split: shares(6_000), ...money });
    expect(await terms.get(project, 2)).toMatchObject({ split: shares(5_000), ...money });
    expect(await agreements.current(project)).toMatchObject({ split: shares(6_000), ...money });

    // The agreement's trigger is back on after the backfill, and guards its sources too.
    for (const statement of [
      'update agreements set notes = notes',
      'update agreement_sources set label = label',
    ]) {
      const error = await db.execute(statement).then(
        () => null,
        (caught: unknown) => caught,
      );
      expect(sqlStateOf(error)).toBe('23001');
    }
  });
});
