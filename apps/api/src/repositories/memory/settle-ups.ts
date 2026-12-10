import type { Agreement } from '../../domain/agreements.js';
import type { TimePosition } from '../../domain/pagination.js';
import type { Project } from '../../domain/projects.js';
import type { SettleUp } from '../../domain/settle-ups.js';
import type {
  ReminderCandidate,
  SettleUpQuery,
  SettleUpReminder,
  SettleUpRepository,
} from '../settle-ups.js';
import { type UnitOfWork, UnitOfWorkRequiredError } from '../unit-of-work.js';
import type { MemoryStore } from './store.js';
import { MemoryTable } from './table.js';

export const SETTLE_UP_REMINDERS = 'settle_up_reminders';

interface ReminderRow extends SettleUpReminder {
  /** `<projectId>:<sourceKey>:<month>`: one reminder per source and month. */
  readonly id: string;
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function oldestFirst(a: SettleUp, b: SettleUp): number {
  return a.declaredAt.getTime() - b.declaredAt.getTime() || compare(a.id, b.id);
}

function olderThan(settleUp: SettleUp, position: TimePosition): boolean {
  const time = settleUp.declaredAt.getTime() - position.createdAt.getTime();
  return time < 0 || (time === 0 && settleUp.id < position.id);
}

/** Settle-ups (#100) in the memory store. */
export class MemorySettleUpRepository implements SettleUpRepository {
  readonly #rows: MemoryTable<SettleUp>;
  readonly #reminders: MemoryTable<ReminderRow>;
  readonly #projects: MemoryTable<Project>;
  readonly #agreements: MemoryTable<Agreement>;
  readonly #uow: UnitOfWork;

  constructor(store: MemoryStore, uow: UnitOfWork) {
    this.#rows = new MemoryTable(store, 'settle_ups');
    this.#reminders = new MemoryTable(store, SETTLE_UP_REMINDERS);
    this.#projects = new MemoryTable(store, 'projects');
    this.#agreements = new MemoryTable(store, 'agreements');
    this.#uow = uow;
  }

  get(settleUpId: string): Promise<SettleUp | null> {
    return Promise.resolve(this.#rows.get(settleUpId));
  }

  list(projectId: string, query: SettleUpQuery): Promise<SettleUp[]> {
    const { sourceKey, status, before, limit } = query;
    return Promise.resolve(
      this.#rows
        .all()
        .filter(
          (row) =>
            row.projectId === projectId &&
            (sourceKey === null || row.sourceKey === sourceKey) &&
            (status === null || row.status === status) &&
            (before === null || olderThan(row, before)),
        )
        .sort((a, b) => oldestFirst(b, a))
        .slice(0, limit + 1),
    );
  }

  ofProject(projectId: string): Promise<SettleUp[]> {
    return Promise.resolve(
      this.#rows
        .all()
        .filter((row) => row.projectId === projectId)
        .sort(oldestFirst),
    );
  }

  declaredBy(userId: string): Promise<SettleUp[]> {
    return Promise.resolve(
      this.#rows
        .all()
        .filter((row) => row.declaredBy === userId)
        .sort(oldestFirst),
    );
  }

  ofMonth(projectId: string, sourceKey: string, month: string): Promise<SettleUp[]> {
    return Promise.resolve(
      this.#rows
        .all()
        .filter(
          (row) =>
            row.projectId === projectId && row.sourceKey === sourceKey && row.month === month,
        )
        .sort(oldestFirst),
    );
  }

  insert(settleUp: SettleUp): Promise<void> {
    if (!this.#uow.isActive()) {
      return Promise.reject(new UnitOfWorkRequiredError('SettleUpRepository.insert'));
    }
    // Like Postgres' partial unique index: one declaration waiting to be paid in per month.
    const open = this.#rows
      .all()
      .some(
        (row) =>
          settleUp.status === 'declared' &&
          row.status === 'declared' &&
          row.projectId === settleUp.projectId &&
          row.sourceKey === settleUp.sourceKey &&
          row.month === settleUp.month,
      );
    if (open) {
      return Promise.reject(
        new Error(`${settleUp.sourceKey} ${settleUp.month} is declared already.`),
      );
    }
    this.#rows.insert(settleUp);
    return Promise.resolve();
  }

  update(settleUp: SettleUp): Promise<void> {
    if (!this.#uow.isActive()) {
      return Promise.reject(new UnitOfWorkRequiredError('SettleUpRepository.update'));
    }
    const current = this.#rows.get(settleUp.id);
    if (current === null) {
      return Promise.reject(new Error(`Settle-up ${settleUp.id} is not stored.`));
    }
    // Like Postgres: what was declared never changes, only what became of it.
    this.#rows.update({
      ...current,
      status: settleUp.status,
      payAttempts: settleUp.payAttempts,
      checkoutSessionId: settleUp.checkoutSessionId,
      checkoutExpiresAt: settleUp.checkoutExpiresAt,
      paymentIntentId: settleUp.paymentIntentId,
      paidAt: settleUp.paidAt,
      cancelledAt: settleUp.cancelledAt,
      updatedAt: settleUp.updatedAt,
    });
    return Promise.resolve();
  }

  reminderCandidates(): Promise<ReminderCandidate[]> {
    const current = new Map<string, Agreement>();
    for (const agreement of this.#agreements.all()) {
      const known = current.get(agreement.projectId);
      if (known === undefined || known.version < agreement.version) {
        current.set(agreement.projectId, agreement);
      }
    }
    return Promise.resolve(
      this.#projects
        .all()
        .filter(
          ({ id, status }) =>
            status !== 'cancelled' &&
            current.get(id)?.sources.some(({ kind }) => kind === 'settled_up') === true,
        )
        .map(({ id, timezone }) => ({ projectId: id, timezone }))
        .sort((a, b) => compare(a.projectId, b.projectId)),
    );
  }

  remind(reminder: SettleUpReminder): Promise<boolean> {
    if (!this.#uow.isActive()) {
      return Promise.reject(new UnitOfWorkRequiredError('SettleUpRepository.remind'));
    }
    const id = `${reminder.projectId}:${reminder.sourceKey}:${reminder.month}`;
    if (this.#reminders.get(id) !== null) return Promise.resolve(false);
    this.#reminders.insert({ id, ...reminder });
    return Promise.resolve(true);
  }

  countDeclaredBefore(before: Date): Promise<number> {
    const rows = this.#rows
      .all()
      .filter(
        (settleUp) =>
          settleUp.status === 'declared' && settleUp.declaredAt.getTime() < before.getTime(),
      );
    return Promise.resolve(rows.length);
  }
}
