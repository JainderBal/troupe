import { eq } from 'drizzle-orm';
import type { User } from '../../domain/users.js';
import type { NewUser, UserRepository } from '../../repositories/users.js';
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
}
