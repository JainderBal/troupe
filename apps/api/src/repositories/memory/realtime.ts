import type { StreamTicket } from '../../domain/realtime.js';
import type { StreamTicketRepository } from '../realtime.js';
import type { MemoryStore } from './store.js';
import { MemoryTable } from './table.js';

/** A ticket, keyed by its hash as in Postgres. */
interface TicketRow {
  readonly id: string;
  readonly ticket: StreamTicket;
}

export class MemoryStreamTicketRepository implements StreamTicketRepository {
  readonly #rows: MemoryTable<TicketRow>;

  constructor(store: MemoryStore) {
    this.#rows = new MemoryTable(store, 'stream_tickets');
  }

  insert(ticket: StreamTicket): Promise<void> {
    this.#rows.insert({ id: ticket.hash, ticket });
    return Promise.resolve();
  }

  redeem(hash: string, now: Date): Promise<string | null> {
    const row = this.#rows.get(hash);
    if (row === null) return Promise.resolve(null);
    this.#rows.delete(hash);
    const { userId, expiresAt } = row.ticket;
    return Promise.resolve(expiresAt.getTime() > now.getTime() ? userId : null);
  }

  purgeExpired(before: Date): Promise<number> {
    let purged = 0;
    for (const row of this.#rows.all()) {
      if (row.ticket.expiresAt.getTime() < before.getTime()) {
        this.#rows.delete(row.id);
        purged += 1;
      }
    }
    return Promise.resolve(purged);
  }
}
