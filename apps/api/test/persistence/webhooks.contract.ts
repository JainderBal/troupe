import { beforeEach, describe, expect, it } from 'vitest';
import type { UnitOfWork } from '../../src/repositories/unit-of-work.js';
import { UnitOfWorkRequiredError } from '../../src/repositories/unit-of-work.js';
import type { ProcessedWebhookRepository } from '../../src/repositories/webhooks.js';

export interface ProcessedWebhookHarness {
  readonly uow: UnitOfWork;
  readonly processed: ProcessedWebhookRepository;
}

/** The contract every processed-webhook store passes. `create` returns an empty store per test. */
export function processedWebhookContract(
  name: string,
  create: () => Promise<ProcessedWebhookHarness>,
): void {
  describe(`ProcessedWebhookRepository contract (${name})`, () => {
    let uow: UnitOfWork;
    let processed: ProcessedWebhookRepository;
    const at = new Date('2026-02-01T10:00:00.000Z');
    const later = new Date('2026-02-02T10:00:00.000Z');

    beforeEach(async () => {
      ({ uow, processed } = await create());
    });

    const mark = (provider: string, id: string, when = at) =>
      uow.run(() => processed.markProcessed(provider, id, when));

    it('remembers a delivery once per provider', async () => {
      expect(await mark('clerk', 'msg_1')).toBe(true);
      expect(await mark('clerk', 'msg_1')).toBe(false);
      expect(await mark('stripe', 'msg_1')).toBe(true);
    });

    it('forgets the mark when the unit rolls back', async () => {
      await expect(
        uow.run(async () => {
          await processed.markProcessed('clerk', 'msg_1', at);
          throw new Error('the change failed');
        }),
      ).rejects.toThrow('the change failed');
      expect(await mark('clerk', 'msg_1')).toBe(true);
    });

    it('marks only inside a unit of work', async () => {
      await expect(processed.markProcessed('clerk', 'msg_1', at)).rejects.toBeInstanceOf(
        UnitOfWorkRequiredError,
      );
    });

    it('purges deliveries processed before the cutoff', async () => {
      await mark('clerk', 'msg_old', at);
      await mark('clerk', 'msg_new', later);
      expect(await processed.purgeBefore(later)).toBe(1);
      expect(await mark('clerk', 'msg_old')).toBe(true);
      expect(await mark('clerk', 'msg_new')).toBe(false);
    });
  });
}
