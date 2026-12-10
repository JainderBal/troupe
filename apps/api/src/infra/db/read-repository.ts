import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { inWorkspace } from '../../domain/policies.js';
import { ROLES } from '../../domain/projects.js';
import type { ChannelUnread, ReadMarker } from '../../domain/reads.js';
import { channelNotFound } from '../../repositories/chat.js';
import type { ReadRepository } from '../../repositories/reads.js';
import { constraintOf, SQLSTATE, sqlStateOf } from './errors.js';
import { channels, messages } from './schema/chat.js';
import { projectMembers } from './schema/members.js';
import { channelReads } from './schema/reads.js';
import type { PostgresUnitOfWork } from './unit-of-work.js';

type MarkerRow = typeof channelReads.$inferSelect;

function toMarker(row: MarkerRow): ReadMarker {
  return {
    userId: row.userId,
    projectId: row.projectId,
    channelId: row.channelId,
    lastReadMessageId: row.lastReadMessageId,
    lastReadMessageAt: row.lastReadMessageAt,
    updatedAt: row.updatedAt,
  };
}

/** Moves a marker only forward: the row comparison is `comparePositions`. */
const MOVES_FORWARD = sql`(excluded.last_read_message_at, excluded.last_read_message_id) > (${channelReads.lastReadMessageAt}, ${channelReads.lastReadMessageId})`;

export class PostgresReadRepository implements ReadRepository {
  readonly #uow: PostgresUnitOfWork;

  constructor(uow: PostgresUnitOfWork) {
    this.#uow = uow;
  }

  async get(userId: string, channelId: string): Promise<ReadMarker | null> {
    const [row] = await this.#uow
      .executor()
      .select()
      .from(channelReads)
      .where(and(eq(channelReads.channelId, channelId), eq(channelReads.userId, userId)));
    return row === undefined ? null : toMarker(row);
  }

  async advance(marker: ReadMarker): Promise<ReadMarker> {
    let moved: MarkerRow | undefined;
    try {
      [moved] = await this.#uow
        .executor()
        .insert(channelReads)
        .values(marker)
        .onConflictDoUpdate({
          target: [channelReads.channelId, channelReads.userId],
          set: {
            lastReadMessageId: sql`excluded.last_read_message_id`,
            lastReadMessageAt: sql`excluded.last_read_message_at`,
            updatedAt: sql`excluded.updated_at`,
          },
          setWhere: MOVES_FORWARD,
        })
        .returning();
    } catch (error) {
      // The channel went after the caller read it: its task or project was deleted meanwhile.
      if (
        sqlStateOf(error) === SQLSTATE.foreignKeyViolation &&
        constraintOf(error) === 'channel_reads_channel_fk'
      ) {
        throw channelNotFound();
      }
      throw error;
    }
    if (moved !== undefined) return toMarker(moved);
    // It stands there or later already: the conflicting row is locked, so it is still there.
    const current = await this.get(marker.userId, marker.channelId);
    if (current === null) throw new Error('The read marker that stood ahead is gone.');
    return current;
  }

  async advanceAll(projectId: string, userId: string, at: Date): Promise<number> {
    const result = await this.#uow.executor().execute(sql`
      insert into ${channelReads} (channel_id, user_id, project_id, last_read_message_id,
        last_read_message_at, updated_at)
      select c.id, ${userId}::uuid, c.project_id, latest.id, latest.created_at,
        ${at.toISOString()}::timestamptz
      from ${channels} c
      cross join lateral (
        select m.id, m.created_at from ${messages} m
        where m.channel_id = c.id
        order by m.created_at desc, m.id desc
        limit 1
      ) latest
      where c.project_id = ${projectId}::uuid and (c.kind <> 'lane' or c.owner_id = ${userId}::uuid)
      on conflict (channel_id, user_id) do update set
        last_read_message_id = excluded.last_read_message_id,
        last_read_message_at = excluded.last_read_message_at,
        updated_at = excluded.updated_at
      where ${MOVES_FORWARD}
      returning 1`);
    return result.rows.length;
  }

  async unreadCounts(userId: string): Promise<ChannelUnread[]> {
    return (
      this.#uow
        .executor()
        .select({
          projectId: channels.projectId,
          channelId: channels.id,
          kind: channels.kind,
          taskId: channels.taskId,
          unread: sql<number>`count(*)::int`,
          mentions: sql<number>`(count(*) filter (where ${userId}::uuid = any(${messages.mentions})))::int`,
        })
        .from(projectMembers)
        .innerJoin(
          channels,
          and(
            eq(channels.projectId, projectMembers.projectId),
            sql`(${channels.kind} <> 'lane' or ${channels.ownerId} = ${projectMembers.userId})`,
          ),
        )
        .leftJoin(
          channelReads,
          and(
            eq(channelReads.channelId, channels.id),
            eq(channelReads.userId, projectMembers.userId),
          ),
        )
        // `isUnread`: after the marker, since joining, not deleted, and not typed by the member.
        .innerJoin(
          messages,
          and(
            eq(messages.channelId, channels.id),
            isNull(messages.deletedAt),
            sql`(${messages.authorId} = ${projectMembers.userId} and ${messages.via} = 'web') is not true`,
            sql`${messages.createdAt} >= ${projectMembers.joinedAt}`,
            sql`(${channelReads.channelId} is null or (${messages.createdAt}, ${messages.id}) > (${channelReads.lastReadMessageAt}, ${channelReads.lastReadMessageId}))`,
          ),
        )
        .where(
          and(
            eq(projectMembers.userId, userId),
            isNull(projectMembers.leftAt),
            inArray(projectMembers.role, ROLES.filter(inWorkspace)),
          ),
        )
        .groupBy(channels.id)
        // `byProjectAndKind`.
        .orderBy(
          channels.projectId,
          sql`case ${channels.kind} when 'project' then 0 when 'lane' then 1 else 2 end`,
          channels.id,
        )
    );
  }
}
