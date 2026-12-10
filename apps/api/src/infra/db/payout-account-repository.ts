import { eq, inArray } from 'drizzle-orm';
import type { PayoutAccount } from '../../domain/payout-accounts.js';
import type { PayoutAccountRepository } from '../../repositories/payout-accounts.js';
import { payoutAccounts } from './schema/payout-accounts.js';
import type { PostgresUnitOfWork } from './unit-of-work.js';

type PayoutAccountRow = typeof payoutAccounts.$inferSelect;

function toPayoutAccount(row: PayoutAccountRow): PayoutAccount {
  return row;
}

/** Payout accounts in Postgres. */
export class PostgresPayoutAccountRepository implements PayoutAccountRepository {
  readonly #uow: PostgresUnitOfWork;

  constructor(uow: PostgresUnitOfWork) {
    this.#uow = uow;
  }

  async get(userId: string): Promise<PayoutAccount | null> {
    const [row] = await this.#uow
      .executor()
      .select()
      .from(payoutAccounts)
      .where(eq(payoutAccounts.userId, userId));
    return row ? toPayoutAccount(row) : null;
  }

  async byStripeAccount(
    stripeAccountId: string,
    options: { forUpdate?: boolean } = {},
  ): Promise<PayoutAccount | null> {
    const query = this.#uow
      .executor()
      .select()
      .from(payoutAccounts)
      .where(eq(payoutAccounts.stripeAccountId, stripeAccountId));
    const [row] = options.forUpdate === true ? await query.for('update') : await query;
    return row ? toPayoutAccount(row) : null;
  }

  async many(userIds: readonly string[]): Promise<PayoutAccount[]> {
    if (userIds.length === 0) return [];
    const rows = await this.#uow
      .executor()
      .select()
      .from(payoutAccounts)
      .where(inArray(payoutAccounts.userId, [...userIds]));
    return rows.map(toPayoutAccount);
  }

  async insert(account: PayoutAccount): Promise<boolean> {
    const inserted = await this.#uow
      .transaction('PayoutAccountRepository.insert')
      .insert(payoutAccounts)
      .values({ ...account, requirementsDue: [...account.requirementsDue] })
      // The person has an account already: theirs is kept.
      .onConflictDoNothing()
      .returning({ userId: payoutAccounts.userId });
    return inserted.length > 0;
  }

  async update(account: PayoutAccount): Promise<void> {
    const updated = await this.#uow
      .executor()
      .update(payoutAccounts)
      .set({
        status: account.status,
        transfersActive: account.transfersActive,
        payoutsEnabled: account.payoutsEnabled,
        detailsSubmitted: account.detailsSubmitted,
        requirementsDue: [...account.requirementsDue],
        disabledReason: account.disabledReason,
        updatedAt: account.updatedAt,
      })
      .where(eq(payoutAccounts.userId, account.userId))
      .returning({ userId: payoutAccounts.userId });
    if (updated.length !== 1) {
      throw new Error(`The payout account of ${account.userId} is not stored.`);
    }
  }
}
