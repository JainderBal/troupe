import {
  DEV_USER_HEADER,
  type ExternalProfile,
  type IdentityProvider,
  type RequestHeaders,
  type Verification,
} from '../ports/identity.js';

const DEV_USER = /^[a-z0-9][a-z0-9_.-]{0,63}$/;
const PREFIX = 'dev_';

/**
 * Development sign-in: `X-Dev-User: ada` signs the request in as the development user `ada`,
 * created on first use with the verified address `ada@dev.troupe.localhost`. No password and no
 * token, so configuration refuses it in production.
 */
export class DevIdentityProvider implements IdentityProvider {
  readonly name = 'dev';

  verify(headers: RequestHeaders): Promise<Verification> {
    const value = headers.get(DEV_USER_HEADER)?.trim();
    if (!value) return Promise.resolve({ ok: false, reason: 'missing' });
    if (!DEV_USER.test(value)) return Promise.resolve({ ok: false, reason: 'invalid' });
    return Promise.resolve({ ok: true, externalUserId: `${PREFIX}${value}` });
  }

  /** Development users live only in Troupe: deleting one there is all there is to do. */
  deleteUser(): Promise<void> {
    return Promise.resolve();
  }

  fetchUser(externalUserId: string): Promise<ExternalProfile | null> {
    const name = externalUserId.slice(PREFIX.length);
    if (!externalUserId.startsWith(PREFIX) || !DEV_USER.test(name)) return Promise.resolve(null);
    return Promise.resolve({
      externalUserId,
      email: `${name}@dev.troupe.localhost`,
      emailVerified: true,
      firstName: null,
      lastName: null,
      username: name,
      avatarUrl: null,
      updatedAt: null,
    });
  }
}
