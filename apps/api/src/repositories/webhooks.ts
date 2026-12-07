/**
 * Deliveries from webhook providers that have been handled, so a retried delivery is handled once.
 * Marked in the same unit of work as the change the delivery caused: if the change rolls back,
 * the mark does too and the provider's retry is handled again.
 */
export interface ProcessedWebhookRepository {
  /** Remembers the delivery. False if it was already remembered. Only inside a unit of work. */
  markProcessed(provider: string, deliveryId: string, at: Date): Promise<boolean>;
  /** Forgets deliveries processed before `before`. Returns how many. */
  purgeBefore(before: Date): Promise<number>;
}
