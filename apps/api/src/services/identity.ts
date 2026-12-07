import { looksLikeAgentToken } from '../domain/agent-tokens.js';
import { normalizeEmailAddress } from '../domain/email.js';
import { Unauthenticated, Validation } from '../domain/errors.js';
import { type Actor, DEFAULT_TIMEZONE, displayNameFrom, type User } from '../domain/users.js';
import type { Clock } from '../ports/clock.js';
import type {
  ExternalProfile,
  IdentityProvider,
  RequestHeaders,
  SignInFailure,
} from '../ports/identity.js';
import type { IdGenerator } from '../ports/ids.js';
import type { Logger } from '../ports/logger.js';
import type { UnitOfWork } from '../repositories/unit-of-work.js';
import type { UserRepository } from '../repositories/users.js';

/**
 * Why a request is not signed in: the provider's reasons, an account deleted in Troupe, or an
 * agent token (#26), which works only at the MCP endpoint.
 */
export type SignInRefusal = SignInFailure | 'deleted' | 'agent_token';

export type Authentication =
  | { readonly ok: true; readonly actor: Actor; readonly user: User }
  | { readonly ok: false; readonly reason: SignInRefusal };

const REFUSALS: Readonly<Record<SignInRefusal, { code: string; message: string }>> = {
  missing: { code: 'unauthenticated', message: 'Sign in to continue.' },
  invalid: { code: 'session_invalid', message: 'The session is not valid. Sign in again.' },
  expired: {
    code: 'session_expired',
    message: 'The session has expired. Refresh it and try again.',
  },
  deleted: { code: 'account_deleted', message: 'This account has been deleted.' },
  agent_token: {
    code: 'agent_token_not_accepted',
    message: 'Agent tokens work only for Claude Code, at /mcp. Sign in to the web app instead.',
  },
};

/** The error for a request that has to be signed in and is not. */
export function signInRequired(reason: SignInRefusal): Unauthenticated {
  const { code, message } = REFUSALS[reason];
  return new Unauthenticated(code, message);
}

export interface IdentityServiceDeps {
  readonly unitOfWork: UnitOfWork;
  readonly users: UserRepository;
  readonly provider: IdentityProvider;
  readonly clock: Clock;
  readonly ids: IdGenerator;
  readonly logger: Logger;
}

/**
 * Turns a request's credentials into an actor. The provider (Clerk) proves who is calling; Troupe
 * keeps its own user record, created the first time someone is seen, from the profile the provider
 * holds. Webhooks (#11) keep that record up to date afterwards.
 */
export class IdentityService {
  readonly #deps: IdentityServiceDeps;

  constructor(deps: IdentityServiceDeps) {
    this.#deps = deps;
  }

  /**
   * Who is making the request. A missing, invalid or expired session and a deleted account are
   * refusals, not exceptions.
   *
   * @throws ExternalService when the provider cannot be reached.
   */
  async authenticate(headers: RequestHeaders): Promise<Authentication> {
    // Never handed to the provider: an agent token is no session, and works only at /mcp.
    const bearer = /^Bearer +(\S+)/i.exec(headers.get('authorization') ?? '')?.[1];
    if (bearer !== undefined && looksLikeAgentToken(bearer)) {
      return { ok: false, reason: 'agent_token' };
    }
    const verification = await this.#deps.provider.verify(headers);
    if (!verification.ok) return verification;
    const user =
      (await this.#deps.users.getByClerkUserId(verification.externalUserId)) ??
      (await this.#provision(verification.externalUserId));
    if (user === null) return { ok: false, reason: 'invalid' };
    if (user.deletedAt !== null) return { ok: false, reason: 'deleted' };
    return { ok: true, actor: { userId: user.id, via: 'web' }, user };
  }

  /** Creates the user the first time they are seen. Null if the provider no longer knows them. */
  async #provision(externalUserId: string): Promise<User | null> {
    const { provider, users, unitOfWork, ids, clock, logger } = this.#deps;
    const profile = await provider.fetchUser(externalUserId);
    if (profile === null) return null;
    const id = ids.next();
    // Two first requests may race: the repository keeps the first and returns it to both.
    const user = await unitOfWork.run(() =>
      users.provision({
        id,
        clerkUserId: externalUserId,
        ...userFieldsFrom(profile),
        timezone: DEFAULT_TIMEZONE,
        createdAt: clock.now(),
      }),
    );
    if (user.id === id) logger.info({ userId: id, provider: provider.name }, 'user provisioned');
    return user;
  }
}

/**
 * The fields Troupe keeps from a provider's profile: the address normalized (and dropped if it is
 * not one), and the display name picked by `displayNameFrom`.
 */
export function userFieldsFrom(profile: ExternalProfile) {
  const email = emailOrNull(profile.email);
  return {
    email,
    emailVerified: email !== null && profile.emailVerified,
    displayName: displayNameFrom({
      firstName: profile.firstName,
      lastName: profile.lastName,
      username: profile.username,
      email,
    }),
    avatarUrl: profile.avatarUrl,
    clerkUpdatedAt: profile.updatedAt,
  };
}

/** The provider's address, normalized; null when there is none or it is not an address. */
function emailOrNull(address: string | null): string | null {
  if (address === null) return null;
  try {
    return normalizeEmailAddress(address);
  } catch (error) {
    if (error instanceof Validation) return null;
    throw error;
  }
}
