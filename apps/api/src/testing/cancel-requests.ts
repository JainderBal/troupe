import { type CancelRequest, newCancelRequest } from '../domain/cancel-requests.js';
import type { MemoryProjects } from './projects.js';

/**
 * Puts in an open request to cancel the project, by `requestedBy`, directly (#99): asking through
 * the service takes a campaign that collected its pledges, which a test of who may do what has no
 * need of.
 */
export async function openCancelRequest(
  memory: MemoryProjects,
  projectId: string,
  requestedBy: string,
  reason = "We can't finish it.",
): Promise<CancelRequest> {
  const request = newCancelRequest({
    id: memory.ids.next(),
    projectId,
    requestedBy,
    reason,
    now: memory.clock.now(),
  });
  await memory.unitOfWork.run(() => memory.cancelRequestRepository.insert(request));
  return request;
}
