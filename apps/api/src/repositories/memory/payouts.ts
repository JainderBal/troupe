import type { Currency } from '../../domain/money.js';
import type { TimePosition } from '../../domain/pagination.js';
import {
  PAID_OUT_STATUSES,
  type Payout,
  type PayoutStatus,
  type PayoutUnwind,
  type Transfer,
  type TransferReversal,
} from '../../domain/payouts.js';
import {
  newestFirst,
  oldestFirst,
  type PayoutPageQuery,
  type PayoutRepository,
  type PayoutUnwindRepository,
  type TransferRepository,
} from '../payouts.js';
import { type Backlog, backlogOf } from '../../domain/system-status.js';
import { type UnitOfWork, UnitOfWorkRequiredError } from '../unit-of-work.js';
import type { MemoryStore } from './store.js';
import { MemoryTable } from './table.js';

/** Whether a row comes after `position`, newest first: older, or as old with a lower id. */
function olderThan(row: { createdAt: Date; id: string }, position: TimePosition): boolean {
  const time = row.createdAt.getTime() - position.createdAt.getTime();
  return time < 0 || (time === 0 && row.id < position.id);
}

function page<T extends { createdAt: Date; id: string }>(rows: T[], query: PayoutPageQuery): T[] {
  return rows
    .filter((row) => query.before === null || olderThan(row, query.before))
    .sort(newestFirst)
    .slice(0, query.limit + 1);
}

/** Payouts (#40) in the memory store. */
export class MemoryPayoutRepository implements PayoutRepository {
  readonly #rows: MemoryTable<Payout>;
  readonly #uow: UnitOfWork;

  constructor(store: MemoryStore, uow: UnitOfWork) {
    this.#rows = new MemoryTable(store, 'payouts');
    this.#uow = uow;
  }

  insert(payout: Payout): Promise<void> {
    if (!this.#uow.isActive()) {
      return Promise.reject(new UnitOfWorkRequiredError('PayoutRepository.insert'));
    }
    const taken = this.#rows
      .all()
      .some(
        (row) =>
          row.projectId === payout.projectId &&
          (row.number === payout.number ||
            (payout.status === 'proposed' &&
              row.status === 'proposed' &&
              row.currency === payout.currency)),
      );
    if (taken) {
      return Promise.reject(new Error(`Payout ${String(payout.number)} or an open one exists.`));
    }
    this.#rows.insert(payout);
    return Promise.resolve();
  }

  update(payout: Payout): Promise<void> {
    if (!this.#uow.isActive()) {
      return Promise.reject(new UnitOfWorkRequiredError('PayoutRepository.update'));
    }
    if (!this.#rows.update(payout)) {
      return Promise.reject(new Error(`Payout ${payout.id} is not stored.`));
    }
    return Promise.resolve();
  }

  get(projectId: string, payoutId: string): Promise<Payout | null> {
    const payout = this.#rows.get(payoutId);
    return Promise.resolve(payout?.projectId === projectId ? payout : null);
  }

  list(projectId: string, query: PayoutPageQuery): Promise<Payout[]> {
    return Promise.resolve(
      page(
        this.#rows.all().filter((row) => row.projectId === projectId),
        query,
      ),
    );
  }

  open(projectId: string, currency: Currency): Promise<Payout | null> {
    return Promise.resolve(
      this.#rows
        .all()
        .find(
          (row) =>
            row.projectId === projectId && row.currency === currency && row.status === 'proposed',
        ) ?? null,
    );
  }

  paidOut(projectId: string, currency: Currency): Promise<Payout[]> {
    return Promise.resolve(
      this.#rows
        .all()
        .filter(
          (row) =>
            row.projectId === projectId &&
            row.currency === currency &&
            PAID_OUT_STATUSES.includes(row.status),
        )
        .sort((a, b) => a.number - b.number),
    );
  }

  count(projectId: string): Promise<number> {
    return Promise.resolve(this.#rows.all().filter((row) => row.projectId === projectId).length);
  }

  withStatus(statuses: readonly PayoutStatus[], limit: number): Promise<Payout[]> {
    return Promise.resolve(
      this.#rows
        .all()
        .filter((row) => statuses.includes(row.status))
        .sort(oldestFirst)
        .slice(0, limit),
    );
  }

  awaitingApproval(): Promise<Backlog> {
    const proposed = this.#rows.all().filter((payout) => payout.status === 'proposed');
    return Promise.resolve(backlogOf(proposed.map((payout) => payout.createdAt)));
  }
}

/** Transfers (#40) in the memory store. */
export class MemoryTransferRepository implements TransferRepository {
  readonly #rows: MemoryTable<Transfer>;
  readonly #uow: UnitOfWork;

  constructor(store: MemoryStore, uow: UnitOfWork) {
    this.#rows = new MemoryTable(store, 'transfers');
    this.#uow = uow;
  }

  insert(transfers: readonly Transfer[]): Promise<void> {
    if (!this.#uow.isActive()) {
      return Promise.reject(new UnitOfWorkRequiredError('TransferRepository.insert'));
    }
    for (const transfer of transfers) {
      const taken = this.#rows
        .all()
        .some(
          (row) => row.payoutId === transfer.payoutId && row.membershipId === transfer.membershipId,
        );
      if (taken) {
        return Promise.reject(new Error(`Payout ${transfer.payoutId} pays that member already.`));
      }
      this.#rows.insert(transfer);
    }
    return Promise.resolve();
  }

  update(transfer: Transfer): Promise<void> {
    if (!this.#uow.isActive()) {
      return Promise.reject(new UnitOfWorkRequiredError('TransferRepository.update'));
    }
    if (!this.#rows.update(transfer)) {
      return Promise.reject(new Error(`Transfer ${transfer.id} is not stored.`));
    }
    return Promise.resolve();
  }

  get(transferId: string): Promise<Transfer | null> {
    return Promise.resolve(this.#rows.get(transferId));
  }

  ofPayout(payoutId: string): Promise<Transfer[]> {
    return Promise.resolve(
      this.#rows
        .all()
        .filter((row) => row.payoutId === payoutId)
        .sort(oldestFirst),
    );
  }

  byStripeId(stripeTransferId: string): Promise<Transfer | null> {
    return Promise.resolve(
      this.#rows.all().find((row) => row.stripeTransferId === stripeTransferId) ?? null,
    );
  }

  unsent(projectId: string): Promise<Transfer[]> {
    return Promise.resolve(
      this.#rows
        .all()
        .filter(
          (row) =>
            row.projectId === projectId &&
            (row.status === 'held' || row.status === 'pending' || row.status === 'failed'),
        )
        .sort(oldestFirst),
    );
  }

  heldFor(userId: string): Promise<Transfer[]> {
    return Promise.resolve(
      this.#rows
        .all()
        .filter((row) => row.userId === userId && row.status === 'held')
        .sort(oldestFirst),
    );
  }

  heldSince(createdBefore: Date, limit: number): Promise<Transfer[]> {
    return Promise.resolve(
      this.#rows
        .all()
        .filter(
          (row) =>
            row.status === 'held' &&
            row.heldRemindedAt === null &&
            row.createdAt.getTime() <= createdBefore.getTime(),
        )
        .sort(oldestFirst)
        .slice(0, limit),
    );
  }

  ofUser(userId: string, query: PayoutPageQuery): Promise<Transfer[]> {
    return Promise.resolve(
      page(
        this.#rows.all().filter((row) => row.userId === userId),
        query,
      ),
    );
  }

  projectsOf(userId: string): Promise<string[]> {
    const projects = this.#rows
      .all()
      .filter((row) => row.userId === userId)
      .map((row) => row.projectId);
    return Promise.resolve([...new Set(projects)].sort());
  }

  stuck(): Promise<{ readonly held: Backlog; readonly failed: number }> {
    const rows = this.#rows.all();
    return Promise.resolve({
      held: backlogOf(rows.filter((row) => row.status === 'held').map((row) => row.createdAt)),
      failed: rows.filter((row) => row.status === 'failed').length,
    });
  }

  sentSince(since: Date, limit: number): Promise<Transfer[]> {
    return Promise.resolve(
      this.#rows
        .all()
        .filter((row) => row.sentAt !== null && row.sentAt.getTime() >= since.getTime())
        .sort(
          (a, b) =>
            (a.sentAt?.getTime() ?? 0) - (b.sentAt?.getTime() ?? 0) || (a.id < b.id ? -1 : 1),
        )
        .slice(0, limit),
    );
  }
}

/** Unwinds and reversals (#40) in the memory store. */
export class MemoryPayoutUnwindRepository implements PayoutUnwindRepository {
  readonly #unwinds: MemoryTable<PayoutUnwind>;
  readonly #reversals: MemoryTable<TransferReversal>;
  readonly #uow: UnitOfWork;

  constructor(store: MemoryStore, uow: UnitOfWork) {
    this.#unwinds = new MemoryTable(store, 'payout_unwinds');
    this.#reversals = new MemoryTable(store, 'transfer_reversals');
    this.#uow = uow;
  }

  insert(unwind: PayoutUnwind, reversals: readonly TransferReversal[]): Promise<void> {
    if (!this.#uow.isActive()) {
      return Promise.reject(new UnitOfWorkRequiredError('PayoutUnwindRepository.insert'));
    }
    this.#unwinds.insert(unwind);
    for (const reversal of reversals) this.#reversals.insert(reversal);
    return Promise.resolve();
  }

  ofProject(projectId: string, currency: Currency): Promise<PayoutUnwind[]> {
    return Promise.resolve(
      this.#unwinds
        .all()
        .filter((row) => row.projectId === projectId && row.currency === currency)
        .sort(oldestFirst),
    );
  }

  reversal(reversalId: string): Promise<TransferReversal | null> {
    return Promise.resolve(this.#reversals.get(reversalId));
  }

  updateReversal(reversal: TransferReversal): Promise<void> {
    if (!this.#uow.isActive()) {
      return Promise.reject(new UnitOfWorkRequiredError('PayoutUnwindRepository.updateReversal'));
    }
    if (!this.#reversals.update(reversal)) {
      return Promise.reject(new Error(`Reversal ${reversal.id} is not stored.`));
    }
    return Promise.resolve();
  }

  reversalsOf(projectId: string, currency: Currency): Promise<TransferReversal[]> {
    return Promise.resolve(
      this.#reversals
        .all()
        .filter((row) => row.projectId === projectId && row.currency === currency)
        .sort(oldestFirst),
    );
  }

  pending(limit: number): Promise<TransferReversal[]> {
    return Promise.resolve(
      this.#reversals
        .all()
        .filter((row) => row.status === 'pending')
        .sort(oldestFirst)
        .slice(0, limit),
    );
  }
}
