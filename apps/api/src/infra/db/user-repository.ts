import { eq, sql } from 'drizzle-orm';
import { ANONYMIZED, type User } from '../../domain/users.js';
import type {
  AnonymizeOutcome,
  ClerkChangeOutcome,
  ClerkProfileChange,
  NewUser,
  UserRepository,
} from '../../repositories/users.js';
import { users } from './schema/users.js';
import type { PostgresUnitOfWork } from './unit-of-work.js';

export class PostgresUserRepository implements UserRepository {
  readonly #uow: PostgresUnitOfWork;

  constructor(uow: PostgresUnitOfWork) {
    this.#uow = uow;
  }

  async get(id: string): Promise<User | null> {
    const [row] = await this.#uow.executor().select().from(users).where(eq(users.id, id));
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
        set: { ...fields, updatedAt: create.at, version: sql`${users.version} + 1` },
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
    const [row] = await this.#uow
      .executor()
      .insert(users)
      .values({
        id: placeholder.id,
        clerkUserId,
        ...ANONYMIZED,
        timezone: placeholder.timezone,
        deletedAt: at,
        createdAt: at,
        updatedAt: at,
      })
      .onConflictDoUpdate({
        target: users.clerkUserId,
        set: { ...ANONYMIZED, deletedAt: at, updatedAt: at, version: sql`${users.version} + 1` },
        setWhere: sql`${users.deletedAt} is null`,
      })
      .returning();
    if (!row) return { outcome: 'already_deleted' };
    return row.id === placeholder.id
      ? { outcome: 'placeholder' }
      : { outcome: 'anonymized', user: row };
  }
}
