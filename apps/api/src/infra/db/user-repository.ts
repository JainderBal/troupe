import { DRAWN_AVATAR_PREFIX } from '../../domain/profiles.js';
import { and, eq, exists, getTableColumns, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { NotFound } from '../../domain/errors.js';
import type { SocialLink } from '../../domain/profiles.js';
import { ANONYMIZED, type User } from '../../domain/users.js';
import {
  type AnonymizeOutcome,
  type ClerkChangeOutcome,
  type ClerkProfileChange,
  type CreatorMatch,
  handleTaken,
  type NewUser,
  type SearchPosition,
  type UserRepository,
} from '../../repositories/users.js';
import { SQLSTATE, sqlStateOf } from './errors.js';
import { projectMembers } from './schema/members.js';
import { socialLinks, users } from './schema/users.js';
import type { PostgresUnitOfWork } from './unit-of-work.js';

/** Escapes LIKE's wildcards (and its escape character), so the text matches only itself. */
function likeLiteral(text: string): string {
  return text.replace(/[\\%_]/g, (char) => `\\${char}`);
}

export class PostgresUserRepository implements UserRepository {
  readonly #uow: PostgresUnitOfWork;

  constructor(uow: PostgresUnitOfWork) {
    this.#uow = uow;
  }

  async get(id: string): Promise<User | null> {
    const [row] = await this.#uow.executor().select().from(users).where(eq(users.id, id));
    return row ?? null;
  }

  async getMany(ids: readonly string[]): Promise<User[]> {
    if (ids.length === 0) return [];
    return this.#uow
      .executor()
      .select()
      .from(users)
      .where(inArray(users.id, [...new Set(ids)]));
  }

  async getForUpdate(id: string): Promise<User | null> {
    const [row] = await this.#uow
      .transaction('UserRepository.getForUpdate')
      .select()
      .from(users)
      .where(eq(users.id, id))
      .for('update');
    return row ?? null;
  }

  async getByClerkUserId(clerkUserId: string): Promise<User | null> {
    const [row] = await this.#uow
      .executor()
      .select()
      .from(users)
      .where(eq(users.clerkUserId, clerkUserId));
    return row ?? null;
  }

  async getByHandle(handle: string): Promise<User | null> {
    const [row] = await this.#uow
      .executor()
      .select()
      .from(users)
      .where(sql`lower(${users.handle}) = lower(${handle})`);
    return row ?? null;
  }

  async provision(user: NewUser): Promise<User> {
    const db = this.#uow.executor();
    // A concurrent first request may insert the same person first: the insert then does
    // nothing (after waiting for that transaction), and the select below finds its row.
    const [inserted] = await db
      .insert(users)
      .values({ ...user, updatedAt: user.createdAt })
      .onConflictDoNothing({ target: users.clerkUserId })
      .returning();
    if (inserted) return inserted;
    const existing = await this.getByClerkUserId(user.clerkUserId);
    if (!existing) throw new Error('A conflicting user vanished while it was being provisioned.');
    return existing;
  }

  async applyClerkChange(
    change: ClerkProfileChange,
    create: { readonly id: string; readonly timezone: string; readonly at: Date },
  ): Promise<ClerkChangeOutcome> {
    const { clerkUserId, ...fields } = change;
    // One statement: the conflict locks the existing row, so concurrent changes for one user
    // take turns, and the condition sees the newest committed state.
    const [row] = await this.#uow
      .executor()
      .insert(users)
      .values({
        id: create.id,
        clerkUserId,
        ...fields,
        timezone: create.timezone,
        createdAt: create.at,
        updatedAt: create.at,
      })
      .onConflictDoUpdate({
        target: users.clerkUserId,
        set: {
          ...fields,
          // A name the creator chose in Troupe stays.
          displayName: sql`case when ${users.displayNameChosen} then ${users.displayName} else excluded.display_name end`,
          // So does a drawn avatar the creator picked.
          avatarUrl: sql`case when ${users.avatarUrl} like ${`${DRAWN_AVATAR_PREFIX}%`} then ${users.avatarUrl} else excluded.avatar_url end`,
          updatedAt: create.at,
          version: sql`${users.version} + 1`,
        },
        setWhere: sql`${users.deletedAt} is null and (${users.clerkUpdatedAt} is null or ${users.clerkUpdatedAt} < ${change.clerkUpdatedAt.toISOString()})`,
      })
      .returning({ id: users.id });
    if (!row) return 'ignored';
    return row.id === create.id ? 'created' : 'updated';
  }

  async anonymize(
    clerkUserId: string,
    placeholder: { readonly id: string; readonly timezone: string; readonly at: Date },
  ): Promise<AnonymizeOutcome> {
    const { at } = placeholder;
    const anonymized = { ...ANONYMIZED, niches: [] };
    const db = this.#uow.executor();
    const [row] = await db
      .insert(users)
      .values({
        id: placeholder.id,
        clerkUserId,
        ...anonymized,
        timezone: placeholder.timezone,
        deletedAt: at,
        createdAt: at,
        updatedAt: at,
      })
      .onConflictDoUpdate({
        target: users.clerkUserId,
        set: { ...anonymized, deletedAt: at, updatedAt: at, version: sql`${users.version} + 1` },
        setWhere: sql`${users.deletedAt} is null`,
      })
      .returning();
    if (!row) return { outcome: 'already_deleted' };
    if (row.id === placeholder.id) return { outcome: 'placeholder' };
    await db.delete(socialLinks).where(eq(socialLinks.userId, row.id));
    return { outcome: 'anonymized', user: row };
  }

  async saveProfile(user: User): Promise<void> {
    let updated: { id: string }[];
    try {
      updated = await this.#uow
        .executor()
        .update(users)
        .set({
          displayName: user.displayName,
          displayNameChosen: user.displayNameChosen,
          avatarUrl: user.avatarUrl,
          handle: user.handle,
          bio: user.bio,
          niches: [...user.niches],
          timezone: user.timezone,
          updatedAt: user.updatedAt,
          version: user.version,
        })
        .where(eq(users.id, user.id))
        .returning({ id: users.id });
    } catch (error) {
      // The handle is the only unique value a profile change can collide on.
      if (sqlStateOf(error) === SQLSTATE.uniqueViolation) throw handleTaken(user.handle);
      throw error;
    }
    if (updated.length === 0) throw new NotFound('user_not_found', 'No such user.');
  }

  socialLinks(userId: string): Promise<SocialLink[]> {
    return this.#uow
      .executor()
      .select({ platform: socialLinks.platform, url: socialLinks.url })
      .from(socialLinks)
      .where(eq(socialLinks.userId, userId))
      .orderBy(socialLinks.position);
  }

  async replaceSocialLinks(userId: string, links: readonly SocialLink[]): Promise<void> {
    const tx = this.#uow.transaction('UserRepository.replaceSocialLinks');
    await tx.delete(socialLinks).where(eq(socialLinks.userId, userId));
    if (links.length === 0) return;
    await tx
      .insert(socialLinks)
      .values(links.map((link, position) => ({ userId, position, ...link })));
  }

  async searchCreators(
    viewerId: string,
    query: string,
    after: SearchPosition | null,
    limit: number,
  ): Promise<CreatorMatch[]> {
    const literal = likeLiteral(query);
    // The viewer, and people in a project the viewer is in, neither having left it (#89).
    const mine = alias(projectMembers, 'mine');
    const theirs = alias(projectMembers, 'theirs');
    const visible = or(
      eq(users.id, viewerId),
      exists(
        this.#uow
          .executor()
          .select({ one: sql`1` })
          .from(mine)
          .innerJoin(theirs, eq(theirs.projectId, mine.projectId))
          .where(
            and(
              eq(mine.userId, viewerId),
              isNull(mine.leftAt),
              eq(theirs.userId, users.id),
              isNull(theirs.leftAt),
            ),
          ),
      ),
    );
    // Byte order, as in memory: collations disagree on where `_` and `.` sort.
    const handle = sql`${users.handle} collate "C"`;
    const rank = sql<number>`(case when ${users.handle} = ${query} then 0 when ${users.handle} like ${`${literal}%`} then 1 else 2 end)`;
    const rows = await this.#uow
      .executor()
      .select({ user: getTableColumns(users), rank })
      .from(users)
      .where(
        and(
          isNull(users.deletedAt),
          isNotNull(users.handle),
          visible,
          or(
            sql`${users.handle} like ${`%${literal}%`}`,
            sql`lower(${users.displayName}) like ${`%${literal}%`}`,
          ),
          after === null
            ? undefined
            : sql`(${rank}, ${handle}) > (${after.rank}::int, ${after.handle}::text collate "C")`,
        ),
      )
      .orderBy(rank, handle)
      .limit(limit + 1);
    return rows.map((row) => ({
      user: { ...row.user, handle: row.user.handle ?? '' },
      rank: Number(row.rank),
    }));
  }
}
