import type { PayoutAccount } from '../../domain/payout-accounts.js';
import type { PayoutAccountRepository } from '../payout-accounts.js';
import { type UnitOfWork, UnitOfWorkRequiredError } from '../unit-of-work.js';
import type { MemoryStore } from './store.js';
import { MemoryTable } from './table.js';

interface StoredPayoutAccount extends PayoutAccount {
  /** The person's id: one account per person, like the table's primary key. */
  readonly id: string;
}

function payoutAccount(row: StoredPayoutAccount): PayoutAccount {
  const { id, ...account } = row;
  void id;
  return account;
}

/** Payout accounts in the memory store. */
export class MemoryPayoutAccountRepository implements PayoutAccountRepository {
  readonly #rows: MemoryTable<StoredPayoutAccount>;
  readonly #uow: UnitOfWork;

  constructor(store: MemoryStore, uow: UnitOfWork) {
    this.#rows = new MemoryTable(store, 'payout_accounts');
    this.#uow = uow;
  }

  get(userId: string): Promise<PayoutAccount | null> {
    const row = this.#rows.get(userId);
    return Promise.resolve(row === null ? null : payoutAccount(row));
  }

  byStripeAccount(stripeAccountId: string): Promise<PayoutAccount | null> {
    const row = this.#rows.all().find((stored) => stored.stripeAccountId === stripeAccountId);
    return Promise.resolve(row === undefined ? null : payoutAccount(row));
  }

  many(userIds: readonly string[]): Promise<PayoutAccount[]> {
    const wanted = new Set(userIds);
    return Promise.resolve(
      this.#rows
        .all()
        .filter((row) => wanted.has(row.userId))
        .map(payoutAccount),
    );
  }

  insert(account: PayoutAccount): Promise<boolean> {
    if (!this.#uow.isActive()) {
      return Promise.reject(new UnitOfWorkRequiredError('PayoutAccountRepository.insert'));
    }
    const taken = this.#rows
      .all()
      .some(
        (row) => row.userId === account.userId || row.stripeAccountId === account.stripeAccountId,
      );
    if (taken) return Promise.resolve(false);
    this.#rows.insert({ ...account, id: account.userId });
    return Promise.resolve(true);
  }

  update(account: PayoutAccount): Promise<void> {
    if (!this.#rows.update({ ...account, id: account.userId })) {
      return Promise.reject(new Error(`The payout account of ${account.userId} is not stored.`));
    }
    return Promise.resolve();
  }
}
