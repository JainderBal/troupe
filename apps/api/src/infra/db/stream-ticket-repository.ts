import { eq, lt } from 'drizzle-orm';
import type { StreamTicket } from '../../domain/realtime.js';
import type { StreamTicketRepository } from '../../repositories/realtime.js';
import { streamTickets } from './schema/realtime.js';
import type { PostgresUnitOfWork } from './unit-of-work.js';

export class PostgresStreamTicketRepository implements StreamTicketRepository {
  readonly #uow: PostgresUnitOfWork;

  constructor(uow: PostgresUnitOfWork) {
    this.#uow = uow;
  }

  async insert(ticket: StreamTicket): Promise<void> {
    await this.#uow.executor().insert(streamTickets).values(ticket);
  }

  async redeem(hash: string, now: Date): Promise<string | null> {
    // Deleting is taking: a second redemption, at once or later, finds nothing.
    const [taken] = await this.#uow
      .executor()
      .delete(streamTickets)
      .where(eq(streamTickets.hash, hash))
      .returning({ userId: streamTickets.userId, expiresAt: streamTickets.expiresAt });
    return taken !== undefined && taken.expiresAt.getTime() > now.getTime() ? taken.userId : null;
  }

  async purgeExpired(before: Date): Promise<number> {
    const purged = await this.#uow
      .executor()
      .delete(streamTickets)
      .where(lt(streamTickets.expiresAt, before));
    return purged.rowCount ?? 0;
  }
}
