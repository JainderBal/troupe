/** The header the development provider reads the user from: `X-Dev-User: ada`. Never in production. */
export const DEV_USER_HEADER = 'X-Dev-User';

/** The request headers an identity provider reads (a Fetch `Headers` object fits). */
export interface RequestHeaders {
  get(name: string): string | null;
}

/** Why a request has no signed-in user. */
export type SignInFailure = 'missing' | 'invalid' | 'expired';

export type Verification =
  | { readonly ok: true; readonly externalUserId: string }
  | { readonly ok: false; readonly reason: SignInFailure };

/** What the provider knows about a user, for creating Troupe's own record. */
export interface ExternalProfile {
  readonly externalUserId: string;
  /** The primary email address, verified or not. */
  readonly email: string | null;
  readonly emailVerified: boolean;
  readonly firstName: string | null;
  readonly lastName: string | null;
  readonly username: string | null;
  /** An uploaded picture; null when the provider would only show a generated one. */
  readonly avatarUrl: string | null;
  /** When the provider last changed the user; null if it does not say. */
  readonly updatedAt: Date | null;
}

/**
 * Signs requests in. Clerk in production; a development header locally and in tests. Troupe never
 * sees passwords: the provider's session token proves who is calling.
 */
export interface IdentityProvider {
  /** For logs, for example `clerk`. */
  readonly name: string;
  /**
   * Reads and checks the session in the request headers. A missing, malformed, expired or forged
   * session is a failed verification, never an exception; an exception means the provider itself
   * could not be reached.
   */
  verify(headers: RequestHeaders): Promise<Verification>;
  /**
   * The user's profile, or null when the provider no longer knows the user (deleted since the
   * session was issued).
   *
   * @throws ExternalService when the provider cannot be reached or answers with something else.
   */
  fetchUser(externalUserId: string): Promise<ExternalProfile | null>;
  /**
   * Deletes the user at the provider, so they can never sign in again (#58). One the provider no
   * longer knows counts as deleted: safe to call twice.
   *
   * @throws ExternalService when the provider cannot be reached or refuses.
   */
  deleteUser(externalUserId: string): Promise<void>;
}

/** A change the provider reports about one of its users. */
export type IdentityEvent =
  | {
      readonly type: 'user.changed';
      readonly profile: ExternalProfile & { readonly updatedAt: Date };
    }
  | { readonly type: 'user.deleted'; readonly externalUserId: string }
  /** An event Troupe does not use (the provider may send more than it subscribes to). */
  | { readonly type: 'other'; readonly name: string };

export type WebhookReceipt =
  | { readonly ok: true; readonly deliveryId: string; readonly event: IdentityEvent }
  /**
   * `signature`: not signed by the provider (or too old to trust). `payload`: signed, but not in a
   * shape Troupe understands.
   */
  | { readonly ok: false; readonly reason: 'signature' | 'payload' };

/** Checks and reads the provider's webhooks. */
export interface IdentityWebhooks {
  /** For logs and for remembering processed deliveries, for example `clerk`. */
  readonly provider: string;
  /**
   * Checks the signature over the exact bytes received, before anything is parsed, then reads the
   * event. Never throws for a bad request: that is a receipt with `ok: false`.
   */
  receive(headers: RequestHeaders, body: string): Promise<WebhookReceipt>;
}
