import type { ProcessedWebhookRepository } from '../webhooks.js';
import { type UnitOfWork, UnitOfWorkRequiredError } from '../unit-of-work.js';
import type { MemoryStore } from './store.js';

interface ProcessedWebhookRow {
  readonly provider: string;
  readonly deliveryId: string;
  readonly processedAt: Date;
}

export class MemoryProcessedWebhookRepository implements ProcessedWebhookRepository {
  readonly #store: MemoryStore;
  readonly #uow: UnitOfWork;

  constructor(store: MemoryStore, uow: UnitOfWork) {
    this.#store = store;
    this.#uow = uow;
  }

  markProcessed(provider: string, deliveryId: string, at: Date): Promise<boolean> {
    if (!this.#uow.isActive()) {
      return Promise.reject(
        new UnitOfWorkRequiredError('ProcessedWebhookRepository.markProcessed'),
      );
    }
    const rows = this.#rows();
    const key = JSON.stringify([provider, deliveryId]);
    if (rows.has(key)) return Promise.resolve(false);
    rows.set(key, { provider, deliveryId, processedAt: new Date(at) });
    return Promise.resolve(true);
  }

  purgeBefore(before: Date): Promise<number> {
    const rows = this.#rows();
    let purged = 0;
    for (const [key, row] of rows) {
      if (row.processedAt.getTime() < before.getTime()) {
        rows.delete(key);
        purged += 1;
      }
    }
    return Promise.resolve(purged);
  }

  #rows(): Map<string, ProcessedWebhookRow> {
    return this.#store.table<ProcessedWebhookRow>('processed_webhooks');
  }
}
