import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import type { PayoutAccount } from '../../src/domain/payout-accounts.js';
import type { PayoutAccountRepository } from '../../src/repositories/payout-accounts.js';
import { UnitOfWorkRequiredError, type UnitOfWork } from '../../src/repositories/unit-of-work.js';
import type { UserRepository } from '../../src/repositories/users.js';

export interface PayoutAccountHarness {
  readonly payoutAccounts: PayoutAccountRepository;
  readonly unitOfWork: UnitOfWork;
  /** For the people the accounts belong to. */
  readonly users: UserRepository;
}

/** The contract every store of payout accounts (#37) passes. */
export function payoutAccountContract(
  name: string,
  create: () => Promise<PayoutAccountHarness>,
): void {
  describe(`payout account repository contract (${name})`, () => {
    let harness: PayoutAccountHarness;
    const at = new Date('2026-12-10T10:00:00.000Z');
    const later = new Date('2026-12-10T11:00:00.000Z');
    let accounts = 0;

    async function person(): Promise<string> {
      const id = randomUUID();
      await harness.users.provision({
        id,
        clerkUserId: `user_${id}`,
        email: null,
        emailVerified: false,
        displayName: 'Creator',
        avatarUrl: null,
        timezone: 'UTC',
        clerkUpdatedAt: null,
        createdAt: at,
      });
      return id;
    }

    /** A new account of `userId`'s, as Stripe makes it. */
    function account(userId: string, changes: Partial<PayoutAccount> = {}): PayoutAccount {
      accounts += 1;
      return {
        userId,
        stripeAccountId: `acct_test${String(accounts)}`,
        country: 'CA',
        status: 'onboarding',
        transfersActive: false,
        payoutsEnabled: false,
        detailsSubmitted: false,
        requirementsDue: ['business_type', 'external_account', 'tos_acceptance.date'],
        disabledReason: 'requirements.past_due',
        createdAt: at,
        updatedAt: at,
        ...changes,
      };
    }

    function insert(kept: PayoutAccount): Promise<boolean> {
      return harness.unitOfWork.run(() => harness.payoutAccounts.insert(kept));
    }

    beforeEach(async () => {
      harness = await create();
    });

    it('keeps a new account and reads it back', async () => {
      const ada = await person();
      const kept = account(ada);

      expect(await insert(kept)).toBe(true);

      expect(await harness.payoutAccounts.get(ada)).toEqual(kept);
      expect(await harness.payoutAccounts.byStripeAccount(kept.stripeAccountId)).toEqual(kept);
    });

    it('is null for a person without an account, and for an account not of Troupe', async () => {
      expect(await harness.payoutAccounts.get(await person())).toBeNull();
      expect(await harness.payoutAccounts.byStripeAccount('acct_testUnknown')).toBeNull();
    });

    it('keeps one account per person: a second changes nothing', async () => {
      const ada = await person();
      const first = account(ada);
      await insert(first);

      expect(await insert(account(ada, { country: 'US' }))).toBe(false);

      expect(await harness.payoutAccounts.get(ada)).toEqual(first);
    });

    it('keeps an account only in a unit of work', async () => {
      const ada = await person();

      await expect(harness.payoutAccounts.insert(account(ada))).rejects.toBeInstanceOf(
        UnitOfWorkRequiredError,
      );
      expect(await harness.payoutAccounts.get(ada)).toBeNull();
    });

    it('reads the accounts of the people asked for who have one', async () => {
      const [ada, grace, alan] = [await person(), await person(), await person()];
      const [adas, graces] = [account(ada), account(grace)];
      await insert(adas);
      await insert(graces);

      const found = await harness.payoutAccounts.many([ada, alan, grace, randomUUID()]);

      expect(found.map(({ userId }) => userId).sort()).toEqual([ada, grace].sort());
      expect(found.find(({ userId }) => userId === grace)).toEqual(graces);
      expect(await harness.payoutAccounts.many([])).toEqual([]);
      expect(await harness.payoutAccounts.many([alan])).toEqual([]);
    });

    it('saves what Stripe now says, keeping who, where and since when', async () => {
      const ada = await person();
      const kept = account(ada);
      await insert(kept);
      const enabled: PayoutAccount = {
        ...kept,
        status: 'enabled',
        transfersActive: true,
        payoutsEnabled: true,
        detailsSubmitted: true,
        requirementsDue: [],
        disabledReason: null,
        updatedAt: later,
      };

      await harness.unitOfWork.run(async () => {
        const locked = await harness.payoutAccounts.byStripeAccount(kept.stripeAccountId, {
          forUpdate: true,
        });
        expect(locked).toEqual(kept);
        await harness.payoutAccounts.update(enabled);
      });

      expect(await harness.payoutAccounts.get(ada)).toEqual(enabled);
      expect(await harness.payoutAccounts.byStripeAccount(kept.stripeAccountId)).toEqual(enabled);
    });

    it('refuses to save an account it does not keep', async () => {
      const ada = await person();

      await expect(
        harness.unitOfWork.run(() => harness.payoutAccounts.update(account(ada))),
      ).rejects.toThrow(/not stored/);
    });
  });
}
