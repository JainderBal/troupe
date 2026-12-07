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
}
