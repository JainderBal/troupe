import { systemActor } from '../domain/events.js';
import { DEFAULT_TIMEZONE } from '../domain/users.js';
import type { Clock } from '../ports/clock.js';
import type { ExternalProfile, IdentityWebhooks, RequestHeaders } from '../ports/identity.js';
import type { IdGenerator } from '../ports/ids.js';
import type { Logger } from '../ports/logger.js';
import type { UnitOfWork } from '../repositories/unit-of-work.js';
import type { UserRepository } from '../repositories/users.js';
import type { ProcessedWebhookRepository } from '../repositories/webhooks.js';
import type { EventRecorder } from './events.js';
import { userFieldsFrom } from './identity.js';

/** Processed webhook deliveries are forgotten after this long. */
export const WEBHOOK_RETENTION_MS = 30 * 24 * 60 * 60_000;

/**
 * What became of a delivery. `refused`: not signed by the provider. `invalid`: signed but
 * unreadable. Both are 400s, so the provider shows the failure and retries.
 */
export type WebhookOutcome = 'processed' | 'duplicate' | 'ignored' | 'refused' | 'invalid';

export interface UserSyncDeps {
  readonly unitOfWork: UnitOfWork;
  readonly users: UserRepository;
  readonly processedWebhooks: ProcessedWebhookRepository;
  readonly events: EventRecorder;
  /** Null when no signing secret is configured: every delivery is refused. */
  readonly webhooks: IdentityWebhooks | null;
  readonly clock: Clock;
  readonly ids: IdGenerator;
  readonly logger: Logger;
}

/**
 * Follows changes made in Clerk: profile edits and account deletions, reported by webhooks that
 * can arrive late, twice or out of order. Each delivery is handled once (remembered in the same
 * unit as its change), a change older than the newest one applied is ignored, and a deleted
 * account is anonymized and never brought back.
 */
export class UserSyncService {
  readonly #deps: UserSyncDeps;

  constructor(deps: UserSyncDeps) {
    this.#deps = deps;
  }

  async receiveWebhook(headers: RequestHeaders, body: string): Promise<WebhookOutcome> {
    const { webhooks, unitOfWork, processedWebhooks, clock, logger } = this.#deps;
    if (webhooks === null) {
      logger.warn({}, 'webhook refused: no signing secret is configured');
      return 'refused';
    }
    const receipt = await webhooks.receive(headers, body);
    if (!receipt.ok) {
      logger.warn({ provider: webhooks.provider, reason: receipt.reason }, 'webhook refused');
      return receipt.reason === 'signature' ? 'refused' : 'invalid';
    }
    const { deliveryId, event } = receipt;
    const fields = { provider: webhooks.provider, deliveryId, event: event.type };
    if (event.type === 'other') {
      logger.debug({ ...fields, event: event.name }, 'webhook ignored');
      return 'ignored';
    }
    const outcome = await unitOfWork.run(async () => {
      const first = await processedWebhooks.markProcessed(
        webhooks.provider,
        deliveryId,
        clock.now(),
      );
      if (!first) return 'duplicate';
      return event.type === 'user.changed'
        ? this.#applyChange(event.profile)
        : this.deleteLocally(event.externalUserId);
    });
    logger.info({ ...fields, outcome }, 'webhook processed');
    return outcome === 'duplicate' ? 'duplicate' : 'processed';
  }

  /** Creates or updates the user, unless a newer change was already applied. */
  #applyChange(profile: ExternalProfile & { readonly updatedAt: Date }) {
    const { users, ids, clock } = this.#deps;
    return users.applyClerkChange(
      {
        clerkUserId: profile.externalUserId,
        ...userFieldsFrom(profile),
        clerkUpdatedAt: profile.updatedAt,
      },
      { id: ids.next(), timezone: DEFAULT_TIMEZONE, at: clock.now() },
    );
  }

  /**
   * Anonymizes the user and records `user.deleted`, for whatever must follow (#14 hands their
   * projects over). An unknown user gets an anonymized placeholder, so a late change cannot
   * create them.
   */
  /**
   * Anonymizes the user with this Clerk id and records `user.deleted`, whose consumers remove
   * the rest (§13); a user deleted already changes nothing. In the caller's unit: Clerk's webhook
   * calls it, and so does deleting one's own account in Troupe (#58), before Clerk is told.
   */
  async deleteLocally(externalUserId: string) {
    const { users, events, ids, clock } = this.#deps;
    const result = await users.anonymize(externalUserId, {
      id: ids.next(),
      timezone: DEFAULT_TIMEZONE,
      at: clock.now(),
    });
    if (result.outcome === 'anonymized') {
      const userId = result.user.id;
      await events.record({
        type: 'user.deleted',
        projectId: null,
        actor: systemActor(userId),
        audience: { kind: 'users', userIds: [userId] },
        payload: { userId },
      });
    }
    return result.outcome;
  }
}
