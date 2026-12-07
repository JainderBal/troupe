import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import type { NewUser, UserRepository } from '../../src/repositories/users.js';

/** The contract every user store passes. `create` returns an empty repository for each test. */
export function userContract(name: string, create: () => Promise<UserRepository>): void {
  describe(`UserRepository contract (${name})`, () => {
    let users: UserRepository;
    const at = new Date('2026-02-01T10:00:00.000Z');

    beforeEach(async () => {
      users = await create();
    });

    function newUser(overrides: Partial<NewUser> = {}): NewUser {
      return {
        id: randomUUID(),
        clerkUserId: `user_${randomUUID()}`,
        email: 'ada@example.com',
        emailVerified: true,
        displayName: 'Ada Lovelace',
        avatarUrl: null,
        timezone: 'UTC',
        createdAt: at,
        ...overrides,
      };
    }

    it('provisions a user and finds it by id and by Clerk id', async () => {
      const user = newUser({ avatarUrl: 'https://img.example.com/ada.png' });
      const stored = await users.provision(user);
      expect(stored).toEqual({
        ...user,
        handle: null,
        deletedAt: null,
        updatedAt: at,
        version: 1,
      });
      expect(await users.get(user.id)).toEqual(stored);
      expect(await users.getByClerkUserId(user.clerkUserId)).toEqual(stored);
      expect(await users.get(randomUUID())).toBeNull();
      expect(await users.getByClerkUserId('user_unknown')).toBeNull();
    });

    it('returns the existing user when the same Clerk id is provisioned again', async () => {
      const first = await users.provision(newUser());
      const again = await users.provision(
        newUser({ clerkUserId: first.clerkUserId, displayName: 'Someone else' }),
      );
      expect(again).toEqual(first);
    });

    it('creates one user when two first requests race', async () => {
      const clerkUserId = `user_${randomUUID()}`;
      const results = await Promise.all(
        Array.from({ length: 5 }, () => users.provision(newUser({ clerkUserId }))),
      );
      expect(new Set(results.map((user) => user.id)).size).toBe(1);
    });

    it('keeps an unverified email marked as unverified', async () => {
      const user = await users.provision(newUser({ emailVerified: false }));
      expect(user.emailVerified).toBe(false);
      const withoutEmail = await users.provision(newUser({ email: null, emailVerified: false }));
      expect(withoutEmail.email).toBeNull();
    });
  });
}
