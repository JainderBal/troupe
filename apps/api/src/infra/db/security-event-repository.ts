import { and, desc, eq, type SQL, sql } from 'drizzle-orm';
import type { SecurityEvent } from '../../domain/security-events.js';
import type {
  SecurityEventQuery,
  SecurityEventRepository,
} from '../../repositories/security-events.js';
import { securityEvents } from './schema/security-events.js';
import type { PostgresUnitOfWork } from './unit-of-work.js';

/** People's security logs (#57) in Postgres. */
export class PostgresSecurityEventRepository implements SecurityEventRepository {
  readonly #uow: PostgresUnitOfWork;

  constructor(uow: PostgresUnitOfWork) {
    this.#uow = uow;
  }

  async insert(event: SecurityEvent): Promise<boolean> {
    const inserted = await this.#uow
      .transaction('SecurityEventRepository.insert')
      .insert(securityEvents)
      .values(event)
      .onConflictDoNothing({ target: securityEvents.id })
      .returning({ id: securityEvents.id });
    return inserted.length === 1;
  }

  async listOf(userId: string, query: SecurityEventQuery): Promise<SecurityEvent[]> {
    const conditions: SQL[] = [eq(securityEvents.userId, userId)];
    if (query.after !== null) {
      conditions.push(
        sql`(${securityEvents.occurredAt}, ${securityEvents.id}) < (${query.after.createdAt.toISOString()}::timestamptz, ${query.after.id}::uuid)`,
      );
    }
    return this.#uow
      .executor()
      .select()
      .from(securityEvents)
      .where(and(...conditions))
      .orderBy(desc(securityEvents.occurredAt), desc(securityEvents.id))
      .limit(query.limit + 1);
  }

  async deleteOf(userId: string): Promise<number> {
    const deleted = await this.#uow
      .executor()
      .delete(securityEvents)
      .where(eq(securityEvents.userId, userId))
      .returning({ id: securityEvents.id });
    return deleted.length;
  }
}
