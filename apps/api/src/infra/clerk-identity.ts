import { verifyToken } from '@clerk/backend';
import { TokenVerificationError, TokenVerificationErrorReason } from '@clerk/backend/errors';
import { z } from 'zod';
import { ExternalService } from '../domain/errors.js';
import type {
  ExternalProfile,
  IdentityProvider,
  RequestHeaders,
  Verification,
} from '../ports/identity.js';

export const CLERK_API_URL = 'https://api.clerk.com';

/**
 * Verification failures that mean Clerk, or Troupe's Clerk keys, are at fault rather than the
 * caller's token. They surface as a 502 instead of signing the caller out.
 */
const PROVIDER_FAILURES: ReadonlySet<string> = new Set([
  TokenVerificationErrorReason.InvalidSecretKey,
  TokenVerificationErrorReason.LocalJWKMissing,
  TokenVerificationErrorReason.RemoteJWKFailedToLoad,
  TokenVerificationErrorReason.RemoteJWKInvalid,
  TokenVerificationErrorReason.RemoteJWKMissing,
  TokenVerificationErrorReason.JWKFailedToResolve,
]);

const BEARER = /^Bearer +(?<token>\S+)$/i;

/**
 * The token in `Authorization: Bearer <token>`: undefined without the header, null when the header
 * holds something else.
 */
export function bearerToken(headers: RequestHeaders): string | null | undefined {
  const value = headers.get('authorization')?.trim();
  if (!value) return undefined;
  return BEARER.exec(value)?.groups?.token ?? null;
}

/** A user as Clerk's Backend API and its webhooks send it: the fields Troupe reads. */
export const ClerkUserSchema = z.object({
  id: z.string().min(1),
  first_name: z.string().nullish(),
  last_name: z.string().nullish(),
  username: z.string().nullish(),
  has_image: z.boolean().nullish(),
  image_url: z.string().nullish(),
  primary_email_address_id: z.string().nullish(),
  /** Milliseconds since the epoch. */
  updated_at: z.number().int().nonnegative().nullish(),
  email_addresses: z
    .array(
      z.object({
        id: z.string(),
        email_address: z.string(),
        verification: z.object({ status: z.string() }).nullish(),
      }),
    )
    .default([]),
});

export type ClerkUser = z.infer<typeof ClerkUserSchema>;

export interface ClerkIdentityOptions {
  readonly secretKey: string;
  /**
   * The instance's PEM public key (Clerk dashboard, API keys). With it, sessions are checked
   * without fetching signing keys from Clerk.
   */
  readonly jwtKey?: string | null;
  /** Origins a session may come from (its `azp` claim): the web app. */
  readonly authorizedParties: readonly string[];
  /** Clerk's Backend API, for tests. */
  readonly apiUrl?: string;
  /** How long a call to the Backend API may take. Default 10 seconds. */
  readonly timeoutMs?: number;
}

/**
 * Signs requests in with Clerk session tokens, sent by the web app as `Authorization: Bearer`.
 * Cookies are never read, so a request another site makes the browser send carries no session.
 *
 * Tokens are checked by Clerk's SDK: the RS256 signature against the instance's keys (the PEM key
 * when configured, else Clerk's JWKS, cached), expiry and not-before with 5 seconds of leeway, and
 * the `azp` origin. A session with pending tasks (`sts: pending`, for example a password reset
 * Clerk requires) counts as signed out, as it does in Clerk's own middleware.
 */
export class ClerkIdentityProvider implements IdentityProvider {
  readonly name = 'clerk';
  readonly #secretKey: string;
  readonly #jwtKey: string | null;
  readonly #authorizedParties: string[];
  readonly #apiUrl: string;
  readonly #timeoutMs: number;

  constructor(options: ClerkIdentityOptions) {
    this.#secretKey = options.secretKey;
    this.#jwtKey = options.jwtKey ?? null;
    this.#authorizedParties = [...options.authorizedParties];
    this.#apiUrl = (options.apiUrl ?? CLERK_API_URL).replace(/\/+$/, '');
    this.#timeoutMs = options.timeoutMs ?? 10_000;
  }

  async verify(headers: RequestHeaders): Promise<Verification> {
    const token = bearerToken(headers);
    if (token === undefined) return { ok: false, reason: 'missing' };
    if (token === null) return { ok: false, reason: 'invalid' };
    let claims: { sub: string; sts?: unknown };
    try {
      claims = await verifyToken(token, {
        secretKey: this.#secretKey,
        ...(this.#jwtKey === null ? {} : { jwtKey: this.#jwtKey }),
        authorizedParties: this.#authorizedParties,
        apiUrl: this.#apiUrl,
      });
    } catch (error) {
      return failure(error);
    }
    if (claims.sub === '' || claims.sts === 'pending') return { ok: false, reason: 'invalid' };
    return { ok: true, externalUserId: claims.sub };
  }

  async fetchUser(externalUserId: string): Promise<ExternalProfile | null> {
    let response: Response;
    try {
      response = await fetch(`${this.#apiUrl}/v1/users/${encodeURIComponent(externalUserId)}`, {
        headers: { Authorization: `Bearer ${this.#secretKey}`, Accept: 'application/json' },
        signal: AbortSignal.timeout(this.#timeoutMs),
      });
    } catch (error) {
      throw unavailable(`Clerk could not be reached: ${describe(error)}`, error);
    }
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 404) return null;
      throw unavailable(`Clerk answered ${response.status} when asked for a user.`);
    }
    const parsed = ClerkUserSchema.safeParse(await response.json().catch(() => undefined));
    if (!parsed.success || parsed.data.id !== externalUserId) {
      throw new ExternalService(
        'clerk',
        'clerk_bad_response',
        'Clerk sent a user Troupe could not read.',
      );
    }
    return profileOf(parsed.data);
  }

  async deleteUser(externalUserId: string): Promise<void> {
    let response: Response;
    try {
      response = await fetch(`${this.#apiUrl}/v1/users/${encodeURIComponent(externalUserId)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${this.#secretKey}`, Accept: 'application/json' },
        signal: AbortSignal.timeout(this.#timeoutMs),
      });
    } catch (error) {
      throw unavailable(`Clerk could not be reached: ${describe(error)}`, error);
    }
    await response.body?.cancel();
    // Gone already: deleted in Clerk itself, or by an earlier try.
    if (response.ok || response.status === 404) return;
    throw unavailable(`Clerk answered ${response.status} when asked to delete a user.`);
  }
}

function failure(error: unknown): Verification {
  if (error instanceof TokenVerificationError) {
    if (error.reason === TokenVerificationErrorReason.TokenExpired) {
      return { ok: false, reason: 'expired' };
    }
    if (!PROVIDER_FAILURES.has(error.reason)) return { ok: false, reason: 'invalid' };
  }
  throw unavailable(`Clerk could not check the session: ${describe(error)}`, error);
}

/** Troupe's view of a Clerk user. */
export function profileOf(user: ClerkUser): ExternalProfile {
  const primary = user.email_addresses.find(
    (address) => address.id === user.primary_email_address_id,
  );
  return {
    externalUserId: user.id,
    email: primary?.email_address ?? null,
    emailVerified: primary?.verification?.status === 'verified',
    firstName: user.first_name ?? null,
    lastName: user.last_name ?? null,
    username: user.username ?? null,
    // Without an upload Clerk still sends a generated image; the web app draws its own.
    avatarUrl: user.has_image === true && isHttpsUrl(user.image_url) ? user.image_url : null,
    updatedAt: typeof user.updated_at === 'number' ? new Date(user.updated_at) : null,
  };
}

function isHttpsUrl(value: string | null | undefined): value is string {
  return typeof value === 'string' && URL.canParse(value) && new URL(value).protocol === 'https:';
}

function unavailable(message: string, cause?: unknown): ExternalService {
  return new ExternalService('clerk', 'clerk_unavailable', message, { cause });
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
