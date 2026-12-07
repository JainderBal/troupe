import type { StreamTicket } from '../domain/realtime.js';

/** Stream tickets (#23): single use, short lived, kept by their hash. */
export interface StreamTicketRepository {
  insert(ticket: StreamTicket): Promise<void>;
  /**
   * Takes the ticket with this hash, which is gone afterwards: of two redemptions at once, one
   * gets it. Returns its user if it had not expired at `now`; otherwise null, as for no ticket.
   */
  redeem(hash: string, now: Date): Promise<string | null>;
  /** Deletes the tickets that expired unredeemed before `before`, and returns how many. */
  purgeExpired(before: Date): Promise<number>;
}
