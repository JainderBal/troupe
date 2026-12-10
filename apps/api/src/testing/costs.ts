import { type Cost, newCost } from '../domain/costs.js';
import type { MemoryProjects } from './projects.js';

const DAY = 24 * 60 * 60_000;

/**
 * Puts in an open cost for a task, proposed by `proposedBy` and shared evenly by `memberIds`,
 * directly (#42): proposing one through the service takes an active project, which a test of who
 * may do what has no need of.
 */
export async function openCost(
  memory: MemoryProjects,
  projectId: string,
  cost: {
    readonly proposedBy: string;
    readonly taskId: string;
    readonly memberIds: readonly string[];
  },
): Promise<Cost> {
  const now = memory.clock.now();
  const opened = newCost({
    id: memory.ids.next(),
    projectId,
    taskId: cost.taskId,
    proposedBy: cost.proposedBy,
    byHand: true,
    currency: 'usd',
    terms: {
      purpose: 'Studio rental',
      totalCents: 10_000 * cost.memberIds.length,
      deadline: new Date(now.getTime() + 14 * DAY),
      buyerId: cost.proposedBy,
      receiptRequired: true,
      shares: cost.memberIds.map((userId) => ({ userId, amountCents: 10_000 })),
    },
    now,
  });
  await memory.unitOfWork.run(() => memory.costRepository.insert(opened));
  return opened;
}
