import { randomUUID } from 'node:crypto';
import { type SQL, sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { sqlStateOf } from '../../src/infra/db/errors.js';
import {
  PostgresDataExportRepository,
  PostgresPrivacyRequestRepository,
} from '../../src/infra/db/privacy-repository.js';
import { PostgresUnitOfWork } from '../../src/infra/db/unit-of-work.js';
import { PostgresUserRepository } from '../../src/infra/db/user-repository.js';
import { silentLogger } from '../../src/testing/memory-logger.js';
import { useTestDatabase } from '../../src/testing/postgres.js';
import { privacyContract } from './privacy.contract.js';

const testDatabase = useTestDatabase();

async function harness() {
  const { db } = testDatabase.database;
  await db.execute('truncate users, privacy_requests cascade');
  const unitOfWork = new PostgresUnitOfWork(db, silentLogger);
  return {
    exports: new PostgresDataExportRepository(unitOfWork),
    requests: new PostgresPrivacyRequestRepository(unitOfWork),
    unitOfWork,
    users: new PostgresUserRepository(unitOfWork),
  };
}

privacyContract('postgres', harness);

describe('privacy tables in Postgres', () => {
  const at = new Date('2027-03-02T10:00:00.000Z');
  const later = new Date('2027-03-02T10:05:00.000Z');
  const hash = 'a'.repeat(64);

  async function refused(query: SQL): Promise<string | undefined> {
    try {
      await testDatabase.database.db.execute(query);
      return undefined;
    } catch (error) {
      return sqlStateOf(error);
    }
  }

  async function person(): Promise<string> {
    const userId = randomUUID();
    await testDatabase.database.db.execute(sql`
      insert into users (id, clerk_user_id, display_name, timezone, created_at, updated_at)
      values (${userId}, ${`user_${userId}`}, 'Grace', 'UTC', ${at}, ${at})`);
    return userId;
  }

  interface ExportRow {
    readonly userId?: string;
    readonly status?: string;
    readonly archive?: string | null;
    readonly bytes?: number | null;
    readonly readyAt?: Date | null;
    readonly expiresAt?: Date | null;
  }

  function insertExport(grace: string, row: ExportRow = {}): SQL {
    const ready = row.status === undefined || row.status === 'ready';
    return sql`
      insert into data_exports
        (id, user_id, status, archive, bytes, created_at, ready_at, expires_at)
      values (${randomUUID()}, ${row.userId ?? grace}, ${row.status ?? 'ready'},
              ${row.archive === undefined ? (ready ? '{}' : null) : row.archive},
              ${row.bytes === undefined ? (ready ? 2 : null) : row.bytes}, ${at},
              ${row.readyAt === undefined ? (ready ? later : null) : row.readyAt},
              ${row.expiresAt === undefined ? (ready ? later : null) : row.expiresAt})`;
  }

  interface RequestRow {
    readonly kind?: string;
    readonly email?: string | null;
    readonly tokenHash?: string;
    readonly status?: string;
    readonly doneAt?: Date | null;
  }

  function insertRequest(row: RequestRow = {}): SQL {
    return sql`
      insert into privacy_requests (id, kind, email, token_hash, status, created_at, expires_at,
                                    done_at)
      values (${randomUUID()}, ${row.kind ?? 'export'},
              ${row.email === undefined ? 'backer@example.com' : row.email},
              ${row.tokenHash ?? hash}, ${row.status ?? 'pending'}, ${at}, ${later},
              ${row.doneAt === undefined ? null : row.doneAt})`;
  }

  it('refuse an export outside the rules, and keep the person it is for', async () => {
    await harness();
    const grace = await person();

    for (const broken of [
      { status: 'failed' },
      // Ready means all of it is there; pending means none of it is.
      { archive: null },
      { bytes: null },
      { readyAt: null },
      { expiresAt: null },
      { status: 'pending', archive: '{}' },
      { status: 'pending', bytes: 2 },
      { bytes: -1 },
    ] satisfies ExportRow[]) {
      expect(await refused(insertExport(grace, broken)), JSON.stringify(broken)).toBe('23514');
    }
    expect(await refused(insertExport(grace, { userId: randomUUID() }))).toBe('23503');
    expect(await refused(insertExport(grace, { status: 'pending' }))).toBeUndefined();
    expect(await refused(insertExport(grace))).toBeUndefined();
    // People are anonymized, never deleted: their exports are deleted with the account.
    expect(await refused(sql`delete from users where id = ${grace}`)).toBe('23503');
  });

  it('refuse a request outside the rules', async () => {
    await harness();

    for (const broken of [
      { kind: 'delete' },
      { status: 'confirmed' },
      // Pending keeps the address to email; done forgets it.
      { email: null },
      { status: 'done', doneAt: later },
      { email: 'ab' },
      { email: `${'a'.repeat(250)}@example.com` },
      { status: 'done', email: null },
      { doneAt: later },
      { tokenHash: 'A'.repeat(64) },
      { tokenHash: 'a'.repeat(63) },
    ] satisfies RequestRow[]) {
      expect(await refused(insertRequest(broken)), JSON.stringify(broken)).toBe('23514');
    }
    const done = { status: 'done', email: null, doneAt: later, tokenHash: 'b'.repeat(64) };
    expect(await refused(insertRequest(done))).toBeUndefined();
    expect(await refused(insertRequest())).toBeUndefined();
    expect(await refused(insertRequest())).toBe('23505');
  });
});
