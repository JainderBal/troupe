import type { Actor } from '../domain/users.js';
import type { IdentityProvider } from '../ports/identity.js';
import type { JobQueue } from '../ports/jobs.js';
import type { Logger } from '../ports/logger.js';
import type { UnitOfWork } from '../repositories/unit-of-work.js';
import type { UserRepository } from '../repositories/users.js';
import { assertWebActor } from './authz.js';
import type { ChatService } from './chat.js';
import type { UserSyncService } from './user-sync.js';

/** The queue of the job that deletes a person at the identity provider. */
export const DELETE_IDENTITY_QUEUE = 'identity.delete-user';

export interface AccountServiceDeps {
  readonly unitOfWork: UnitOfWork;
  readonly users: UserRepository;
  readonly userSync: UserSyncService;
  readonly chat: ChatService;
  readonly identity: IdentityProvider;
  readonly jobs: JobQueue;
  readonly logger: Logger;
}

export interface DeleteAccountInput {
  /** Delete every message they wrote too, each as if they deleted it, before the account goes. */
  readonly deleteMessages: boolean;
}

/**
 * Deleting one's own account (#58). Troupe deletes it first, in one unit: the messages if asked,
 * then the account anonymized and `user.deleted` recorded, whose consumers end the memberships
 * (lapsing and refunding unreleased shared costs), withdraw open applications, and delete tokens,
 * credits, exports and the security log (§13). Then a job deletes the person in Clerk, retried
 * until Clerk answers, so they can never sign in again; Clerk's own `user.deleted` webhook then
 * finds them deleted already. Money records stay, anonymized, as the books must (ADR 0041).
 */
export class AccountService {
  readonly #deps: AccountServiceDeps;

  constructor(deps: AccountServiceDeps) {
    this.#deps = deps;
  }

  /**
   * Deletes the actor's account.
   *
   * @throws Forbidden `agent_not_allowed`: only the person, in the web app
   */
  async delete(actor: Actor, input: DeleteAccountInput): Promise<void> {
    assertWebActor(actor);
    const { unitOfWork, users, userSync, chat, jobs, logger } = this.#deps;
    const messagesDeleted = await unitOfWork.run(async () => {
      const user = await users.getForUpdate(actor.userId);
      // Signing in refuses a deleted account, so this is one the same request raced.
      if (user === null || user.deletedAt !== null) return 0;
      const deleted = input.deleteMessages ? await chat.deleteAllOf(actor) : 0;
      await userSync.deleteLocally(user.clerkUserId);
      await jobs.enqueue(
        DELETE_IDENTITY_QUEUE,
        { externalUserId: user.clerkUserId },
        { key: `delete-identity:${user.id}` },
      );
      return deleted;
    });
    logger.info({ userId: actor.userId, messagesDeleted }, 'account deleted');
  }

  /** The job: deletes the person at the identity provider. Safe to run twice. */
  async deleteIdentity(externalUserId: string): Promise<void> {
    const { identity, logger } = this.#deps;
    await identity.deleteUser(externalUserId);
    logger.info({ provider: identity.name }, 'identity deleted');
  }
}
