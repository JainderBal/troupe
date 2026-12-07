import { lt } from 'drizzle-orm';
import type { ProcessedWebhookRepository } from '../../repositories/webhooks.js';
import { processedWebhooks } from './schema/webhooks.js';
import type { PostgresUnitOfWork } from './unit-of-work.js';

export class PostgresProcessedWebhookRepository implements ProcessedWebhookRepository {
  readonly #uow: PostgresUnitOfWork;

  constructor(uow: PostgresUnitOfWork) {
    this.#uow = uow;
  }

  async markProcessed(provider: string, deliveryId: string, at: Date): Promise<boolean> {
    const inserted = await this.#uow
      .transaction('ProcessedWebhookRepository.markProcessed')
      .insert(processedWebhooks)
      .values({ provider, deliveryId, processedAt: at })
      .onConflictDoNothing()
      .returning({ deliveryId: processedWebhooks.deliveryId });
    return inserted.length === 1;
  }

  async purgeBefore(before: Date): Promise<number> {
    const purged = await this.#uow
      .executor()
      .delete(processedWebhooks)
      .where(lt(processedWebhooks.processedAt, before));
    return purged.rowCount ?? 0;
  }
}
