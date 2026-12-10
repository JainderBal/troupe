import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import type { Message } from '../../src/domain/chat.js';
import type { ReadMarker } from '../../src/domain/reads.js';
import { PostgresChatRepository } from '../../src/infra/db/chat-repository.js';
import { sqlStateOf } from '../../src/infra/db/errors.js';
import {
  PostgresMembershipRepository,
  PostgresProjectRepository,
} from '../../src/infra/db/project-repository.js';
import { PostgresReadRepository } from '../../src/infra/db/read-repository.js';
import { PostgresTaskRepository } from '../../src/infra/db/task-repository.js';
import { PostgresUnitOfWork } from '../../src/infra/db/unit-of-work.js';
import { PostgresUserRepository } from '../../src/infra/db/user-repository.js';
import { silentLogger } from '../../src/testing/memory-logger.js';
import { useTestDatabase } from '../../src/testing/postgres.js';
import { cascadesWithoutIndex } from '../support/schema.js';
import { readContract } from './reads.contract.js';

const testDatabase = useTestDatabase();

async function harness() {
  const { db } = testDatabase.database;
  await db.execute('truncate users cascade');
  const uow = new PostgresUnitOfWork(db, silentLogger);
  return {
    uow,
    reads: new PostgresReadRepository(uow),
    users: new PostgresUserRepository(uow),
    projects: new PostgresProjectRepository(uow),
    memberships: new PostgresMembershipRepository(uow),
    tasks: new PostgresTaskRepository(uow),
    chat: new PostgresChatRepository(uow),
  };
}

readContract('postgres', harness);

/** A person, two projects, and a message in each project's channel, inserted directly. */
async function setting() {
  const stores = await harness();
  const at = new Date('2026-03-01T09:00:00.000Z');
  const userId = randomUUID();
  await stores.users.provision({
    id: userId,
    clerkUserId: `user_${userId}`,
    email: null,
    emailVerified: false,
    displayName: 'Creator',
    avatarUrl: null,
    timezone: 'UTC',
    clerkUpdatedAt: null,
    createdAt: at,
  });
  const messages: Message[] = [];
  for (const title of ['Spring launch', 'Summer tour']) {
    const projectId = randomUUID();
    await stores.projects.insert({
      id: projectId,
      title,
      description: null,
      pitchVideoUrl: null,
      plan: null,
      pageStatus: 'draft',
      pageToken: null,
      pageOpenedAt: null,
      pageClosedAt: null,
      timezone: 'UTC',
      status: 'active',
      activatedAt: at,
      completedAt: null,
      cancelledAt: null,
      createdBy: userId,
      createdAt: at,
      updatedAt: at,
      version: 1,
    });
    const general = await stores.chat.ensureChannel({
      id: randomUUID(),
      projectId,
      kind: 'project',
      taskId: null,
      ownerId: null,
      createdAt: at,
      lastMessageAt: null,
    });
    for (const minute of [1, 2]) {
      const message: Message = {
        id: randomUUID(),
        projectId,
        channelId: general.id,
        authorId: userId,
        body: 'First cut is up',
        mentions: [],
        assetIds: [],
        via: 'claude_code',
        createdAt: new Date(at.getTime() + minute * 60_000),
        editedAt: null,
        deletedAt: null,
        deletedBy: null,
        version: 1,
      };
      await stores.chat.insertMessage(message);
      messages.push(message);
    }
  }
  const readTo = (message: Message): ReadMarker => ({
    userId,
    projectId: message.projectId,
    channelId: message.channelId,
    lastReadMessageId: message.id,
    lastReadMessageAt: message.createdAt,
    updatedAt: at,
  });
  return { ...stores, userId, messages, readTo };
}

/** The SQLSTATE a statement failed with, or `ok`. */
function outcome(statement: Promise<unknown>): Promise<string | undefined> {
  return statement.then(
    () => 'ok',
    (error: unknown) => sqlStateOf(error),
  );
}

function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { opened, open };
}

describe('read markers in Postgres', () => {
  it('refuses markers that break their rules', async () => {
    const { db } = testDatabase.database;
    const { userId, messages } = await setting();
    const [first, , elsewhere] = messages;
    const insert = (values: { user?: string; project?: string }) =>
      outcome(
        db.execute(
          sql`insert into channel_reads (channel_id, user_id, project_id, last_read_message_id,
                last_read_message_at, updated_at)
              values (${first!.channelId}, ${values.user ?? userId},
                ${values.project ?? first!.projectId}, ${first!.id}, now(), now())`,
        ),
      );

    // 23503: foreign_key_violation, for a person who does not exist, or a channel of another
    // project.
    expect(await insert({ user: randomUUID() })).toBe('23503');
    expect(await insert({ project: elsewhere!.projectId })).toBe('23503');
    expect(await insert({})).toBe('ok');
    // 23505: unique_violation. One marker for each member in each channel.
    expect(await insert({})).toBe('23505');
  });

  it('deletes markers with their channel through an index', async () => {
    expect(await cascadesWithoutIndex(testDatabase.database, ['channel_reads'])).toEqual([]);
  });

  it.each([
    ['the later message first', 1, 0],
    ['the earlier message first', 0, 1],
  ])('keeps the later message when two moves meet, %s', async (_name, held, waiting) => {
    const { uow, reads, userId, messages, readTo } = await setting();
    const [earlier, later] = messages;
    const markers = [readTo(earlier!), readTo(later!)];
    const firstMoved = gate();
    const secondWaits = gate();

    // The first moves the marker and holds its unit open until the second waits on the row.
    const first = uow.run(async () => {
      const moved = await reads.advance(markers[held]!);
      firstMoved.open();
      await secondWaits.opened;
      return moved;
    });
    await firstMoved.opened;
    const second = uow.run(() => reads.advance(markers[waiting]!));
    await expect
      .poll(async () => {
        const waits = await testDatabase.database.db.execute<{ count: number }>(
          sql`select count(*)::int as count from pg_stat_activity
              where datname = current_database() and wait_event_type = 'Lock'`,
        );
        return waits.rows[0]?.count;
      })
      .toBe(1);
    secondWaits.open();

    await Promise.all([first, second]);
    expect(await reads.get(userId, later!.channelId)).toEqual(readTo(later!));
  });
});
