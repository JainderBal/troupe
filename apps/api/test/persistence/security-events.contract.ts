import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import type { SecurityEvent } from '../../src/domain/security-events.js';
import type { SecurityEventRepository } from '../../src/repositories/security-events.js';
import { type UnitOfWork, UnitOfWorkRequiredError } from '../../src/repositories/unit-of-work.js';
import type { UserRepository } from '../../src/repositories/users.js';

export interface SecurityEventHarness {
  readonly securityEvents: SecurityEventRepository;
  readonly unitOfWork: UnitOfWork;
  /** For the people whose logs they are, and who acted. */
  readonly users: UserRepository;
}

/** Ids that sort as their numbers do. */
function id(n: number): string {
  return `00000000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;
}

/** The contract every store of security logs (#57) passes, each test on an empty one. */
export function securityEventContract(
  name: string,
  create: () => Promise<SecurityEventHarness>,
): void {
  describe(`security event repository contract (${name})`, () => {
    let harness: SecurityEventHarness;
    let grace: string;
    let ada: string;
    const at = new Date('2027-03-02T10:00:00.000Z');
    const minutes = (n: number) => new Date(at.getTime() + n * 60_000);
    let sequence = 0x700;
    const nextId = () => id((sequence += 1));

    const run = <T>(work: () => Promise<T>) => harness.unitOfWork.run(work);

    async function user(displayName: string): Promise<string> {
      const userId = randomUUID();
      await harness.users.provision({
        id: userId,
        clerkUserId: `user_${userId}`,
        email: null,
        emailVerified: false,
        displayName,
        avatarUrl: null,
        timezone: 'UTC',
        clerkUpdatedAt: null,
        createdAt: at,
      });
      return userId;
    }

    function entry(overrides: Partial<SecurityEvent> = {}): SecurityEvent {
      return {
        id: nextId(),
        userId: grace,
        type: 'agent_token.created',
        projectId: null,
        actorId: grace,
        via: 'web',
        details: { tokenId: randomUUID(), prefix: 'trp_abcdefgh', limitedTo: null },
        occurredAt: at,
        ...overrides,
      };
    }

    beforeEach(async () => {
      harness = await create();
      grace = await user('Grace');
      ada = await user('Ada');
    });

    it('keeps an entry once, with all it says, and only in a unit of work', async () => {
      const kept = entry({
        type: 'member.role_changed',
        projectId: randomUUID(),
        actorId: ada,
        via: 'claude_code',
        details: { membershipId: randomUUID(), userId: grace, from: 'member', to: 'owner' },
        occurredAt: minutes(1),
      });

      await expect(harness.securityEvents.insert(kept)).rejects.toBeInstanceOf(
        UnitOfWorkRequiredError,
      );
      expect(await run(() => harness.securityEvents.insert(kept))).toBe(true);
      // Delivered again: the entry stays as it was.
      expect(
        await run(() => harness.securityEvents.insert({ ...kept, details: { other: true } })),
      ).toBe(false);

      expect(await harness.securityEvents.listOf(grace, { after: null, limit: 10 })).toEqual([
        kept,
      ]);
    });

    it("lists one person's log, newest first, ties by id, a page at a time", async () => {
      const oldest = entry({ occurredAt: minutes(1) });
      const tiedLow = entry({ occurredAt: minutes(2) });
      const tiedHigh = entry({ occurredAt: minutes(2) });
      const newest = entry({ occurredAt: minutes(3) });
      const adas = entry({ userId: ada, actorId: ada, occurredAt: minutes(4) });
      for (const kept of [tiedHigh, oldest, adas, newest, tiedLow]) {
        await run(() => harness.securityEvents.insert(kept));
      }

      const first = await harness.securityEvents.listOf(grace, { after: null, limit: 2 });
      // limit + 1, so the caller knows of a next page.
      expect(first.map(({ id: entryId }) => entryId)).toEqual([newest.id, tiedHigh.id, tiedLow.id]);
      const rest = await harness.securityEvents.listOf(grace, {
        after: { createdAt: tiedHigh.occurredAt, id: tiedHigh.id },
        limit: 2,
      });
      expect(rest.map(({ id: entryId }) => entryId)).toEqual([tiedLow.id, oldest.id]);
      expect(await harness.securityEvents.listOf(ada, { after: null, limit: 10 })).toEqual([adas]);
      expect(await harness.securityEvents.listOf(randomUUID(), { after: null, limit: 10 })).toEqual(
        [],
      );
    });

    it("deletes a person's whole log, and no one else's", async () => {
      for (const kept of [entry(), entry({ type: 'agent_token.revoked' })]) {
        await run(() => harness.securityEvents.insert(kept));
      }
      const adas = entry({ userId: ada, actorId: grace });
      await run(() => harness.securityEvents.insert(adas));

      expect(await harness.securityEvents.deleteOf(grace)).toBe(2);
      expect(await harness.securityEvents.deleteOf(grace)).toBe(0);
      expect(await harness.securityEvents.listOf(grace, { after: null, limit: 10 })).toEqual([]);
      expect(await harness.securityEvents.listOf(ada, { after: null, limit: 10 })).toEqual([adas]);
    });
  });
}
