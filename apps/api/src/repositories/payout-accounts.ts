import type { PayoutAccount } from '../domain/payout-accounts.js';

/** Members' payout accounts (#37): one per person. */
export interface PayoutAccountRepository {
  /** The person's account; null when they have none. */
  get(userId: string): Promise<PayoutAccount | null>;
  /**
   * The account Stripe knows as `stripeAccountId`; null when it isn't one of Troupe's. With
   * `forUpdate`, locks it until the unit ends, so syncs of one account take turns.
   */
  byStripeAccount(
    stripeAccountId: string,
    options?: { readonly forUpdate?: boolean },
  ): Promise<PayoutAccount | null>;
  /** The accounts of those of `userIds` who have one, in no order. */
  many(userIds: readonly string[]): Promise<PayoutAccount[]>;
  /**
   * Keeps a new account: false, changing nothing, when the person has one already. Only in a unit
   * of work.
   */
  insert(account: PayoutAccount): Promise<boolean>;
  /** Saves what Stripe now says of an account Troupe keeps. */
  update(account: PayoutAccount): Promise<void>;
}
