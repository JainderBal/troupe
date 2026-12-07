import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import type { StreamTicket } from '../../src/domain/realtime.js';
import type { StreamTicketRepository } from '../../src/repositories/realtime.js';
import type { UserRepository } from '../../src/repositories/users.js';

export interface StreamTicketHarness {
  readonly tickets: StreamTicketRepository;
  /** For the people tickets belong to. */
  readonly users: UserRepository;
}

/** The contract every ticket store passes. `create` returns an empty store for each test. */
export function streamTicketContract(
  name: string,
  create: () => Promise<StreamTicketHarness>,
): void {
  describe(`StreamTicketRepository contract (${name})`, () => {
    let tickets: StreamTicketRepository;
    let users: UserRepository;
    let userId: string;
    const at = new Date('2026-03-01T09:00:00.000Z');
    const seconds = (count: number) => new Date(at.getTime() + count * 1_000);

    beforeEach(async () => {
      ({ tickets, users } = await create());
      userId = randomUUID();
      await users.provision({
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
    });

    async function issued(lifetimeSeconds = 30): Promise<StreamTicket> {
      const ticket = {
        hash: randomUUID().replaceAll('-', ''),
        userId,
        createdAt: at,
        expiresAt: seconds(lifetimeSeconds),
      };
      await tickets.insert(ticket);
      return ticket;
    }

    it('redeems a ticket once', async () => {
      const ticket = await issued();

      expect(await tickets.redeem(ticket.hash, seconds(5))).toBe(userId);
      expect(await tickets.redeem(ticket.hash, seconds(6))).toBeNull();
      expect(await tickets.redeem('no-such-ticket', seconds(6))).toBeNull();
    });

    it('refuses an expired ticket, which is gone all the same', async () => {
      const ticket = await issued();

      expect(await tickets.redeem(ticket.hash, seconds(30))).toBeNull();
      expect(await tickets.redeem(ticket.hash, seconds(1))).toBeNull();
    });

    it('gives a ticket redeemed twice at once to one of them', async () => {
      const ticket = await issued();

      const outcomes = await Promise.all([
        tickets.redeem(ticket.hash, seconds(1)),
        tickets.redeem(ticket.hash, seconds(1)),
      ]);
      expect(outcomes.filter((outcome) => outcome === userId)).toHaveLength(1);
      expect(outcomes.filter((outcome) => outcome === null)).toHaveLength(1);
    });

    it('purges the tickets that expired unredeemed', async () => {
      const [expired, current] = [await issued(30), await issued(90)];

      expect(await tickets.purgeExpired(seconds(60))).toBe(1);
      expect(await tickets.redeem(expired.hash, seconds(10))).toBeNull();
      expect(await tickets.redeem(current.hash, seconds(61))).toBe(userId);
      expect(await tickets.purgeExpired(seconds(600))).toBe(0);
    });
  });
}
