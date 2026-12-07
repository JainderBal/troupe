import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import type { ClerkProfileChange, NewUser, UserRepository } from '../../src/repositories/users.js';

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
        clerkUpdatedAt: null,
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

    describe('changes from Clerk', () => {
      const later = new Date('2026-02-02T10:00:00.000Z');
      const day = (n: number) => new Date(Date.UTC(2026, 0, n));
      const create = (when = at) => ({ id: randomUUID(), timezone: 'UTC', at: when });

      function change(overrides: Partial<ClerkProfileChange> = {}): ClerkProfileChange {
        return {
          clerkUserId: 'user_sync',
          email: 'sync@example.com',
          emailVerified: true,
          displayName: 'Sync',
          avatarUrl: null,
          clerkUpdatedAt: day(1),
          ...overrides,
        };
      }

      it('creates an unknown user from the change', async () => {
        const { id } = create();
        expect(await users.applyClerkChange(change(), { id, timezone: 'Europe/Paris', at })).toBe(
          'created',
        );
        expect(await users.getByClerkUserId('user_sync')).toEqual({
          id,
          clerkUserId: 'user_sync',
          email: 'sync@example.com',
          emailVerified: true,
          displayName: 'Sync',
          handle: null,
          avatarUrl: null,
          timezone: 'Europe/Paris',
          deletedAt: null,
          clerkUpdatedAt: day(1),
          createdAt: at,
          updatedAt: at,
          version: 1,
        });
      });

      it('applies only a change newer than the last one applied', async () => {
        await users.applyClerkChange(change(), create());
        const newer = change({ displayName: 'Newer', avatarUrl: 'https://img.example.com/s.png' });

        expect(
          await users.applyClerkChange({ ...newer, clerkUpdatedAt: day(3) }, create(later)),
        ).toBe('updated');
        expect(
          await users.applyClerkChange(
            change({ displayName: 'Same', clerkUpdatedAt: day(3) }),
            create(),
          ),
        ).toBe('ignored');
        expect(
          await users.applyClerkChange(
            change({ displayName: 'Old', clerkUpdatedAt: day(2) }),
            create(),
          ),
        ).toBe('ignored');

        expect(await users.getByClerkUserId('user_sync')).toMatchObject({
          displayName: 'Newer',
          avatarUrl: 'https://img.example.com/s.png',
          clerkUpdatedAt: day(3),
          createdAt: at,
          updatedAt: later,
          version: 2,
        });
      });

      it('updates a user provisioned without a Clerk time', async () => {
        const user = await users.provision(newUser());
        const outcome = await users.applyClerkChange(
          change({ clerkUserId: user.clerkUserId, displayName: 'Synced' }),
          create(later),
        );
        expect(outcome).toBe('updated');
        expect(await users.get(user.id)).toMatchObject({ displayName: 'Synced', version: 2 });
      });

      it('ends with the newest of concurrent changes', async () => {
        const days = [3, 1, 5, 2, 4];
        await Promise.all(
          days.map((n) =>
            users.applyClerkChange(
              change({ displayName: `v${n}`, clerkUpdatedAt: day(n) }),
              create(),
            ),
          ),
        );
        expect(await users.getByClerkUserId('user_sync')).toMatchObject({
          displayName: 'v5',
          clerkUpdatedAt: day(5),
        });
      });

      it('anonymizes a user once, keeping the id, and never changes them again', async () => {
        const user = await users.provision(
          newUser({ avatarUrl: 'https://img.example.com/ada.png' }),
        );

        const result = await users.anonymize(user.clerkUserId, create(later));

        const anonymized = {
          ...user,
          email: null,
          emailVerified: false,
          displayName: 'Deleted user',
          handle: null,
          avatarUrl: null,
          deletedAt: later,
          updatedAt: later,
          version: 2,
        };
        expect(result).toEqual({ outcome: 'anonymized', user: anonymized });
        expect(await users.get(user.id)).toEqual(anonymized);
        expect(await users.anonymize(user.clerkUserId, create())).toEqual({
          outcome: 'already_deleted',
        });
        const revival = change({ clerkUserId: user.clerkUserId, clerkUpdatedAt: day(30) });
        expect(await users.applyClerkChange(revival, create())).toBe('ignored');
        expect(await users.get(user.id)).toEqual(anonymized);
      });

      it('stores a placeholder for an unknown user, which no later change brings to life', async () => {
        const placeholder = create();
        expect(await users.anonymize('user_unknown', placeholder)).toEqual({
          outcome: 'placeholder',
        });
        expect(await users.get(placeholder.id)).toEqual({
          id: placeholder.id,
          clerkUserId: 'user_unknown',
          email: null,
          emailVerified: false,
          displayName: 'Deleted user',
          handle: null,
          avatarUrl: null,
          timezone: 'UTC',
          deletedAt: at,
          clerkUpdatedAt: null,
          createdAt: at,
          updatedAt: at,
          version: 1,
        });
        expect(
          await users.applyClerkChange(change({ clerkUserId: 'user_unknown' }), create()),
        ).toBe('ignored');
      });
    });

    it('keeps an unverified email marked as unverified', async () => {
      const user = await users.provision(newUser({ emailVerified: false }));
      expect(user.emailVerified).toBe(false);
      const withoutEmail = await users.provision(newUser({ email: null, emailVerified: false }));
      expect(withoutEmail.email).toBeNull();
    });
  });
}
