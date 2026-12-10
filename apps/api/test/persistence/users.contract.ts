import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { Conflict } from '../../src/domain/errors.js';
import type { Membership } from '../../src/domain/projects.js';
import type { User } from '../../src/domain/users.js';
import type { MembershipRepository, ProjectRepository } from '../../src/repositories/projects.js';
import { UnitOfWorkRequiredError, type UnitOfWork } from '../../src/repositories/unit-of-work.js';
import type { ClerkProfileChange, NewUser, UserRepository } from '../../src/repositories/users.js';

export interface UserHarness {
  readonly users: UserRepository;
  /** For the projects people share, which search keeps to (#89). */
  readonly projects: ProjectRepository;
  readonly memberships: MembershipRepository;
  readonly uow: UnitOfWork;
}

/** The contract every user store passes. `create` returns an empty store for each test. */
export function userContract(name: string, create: () => Promise<UserHarness>): void {
  describe(`UserRepository contract (${name})`, () => {
    let users: UserRepository;
    let projects: ProjectRepository;
    let memberships: MembershipRepository;
    let uow: UnitOfWork;
    const at = new Date('2026-02-01T10:00:00.000Z');

    beforeEach(async () => {
      ({ users, projects, memberships, uow } = await create());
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
        displayNameChosen: false,
        handle: null,
        bio: null,
        niches: [],
        deletedAt: null,
        updatedAt: at,
        version: 1,
      });
      expect(await users.get(user.id)).toEqual(stored);
      expect(await users.getByClerkUserId(user.clerkUserId)).toEqual(stored);
      expect(await users.get(randomUUID())).toBeNull();
      expect(await users.getByClerkUserId('user_unknown')).toBeNull();
    });

    it('finds many users by id at once, leaving out unknown ids', async () => {
      const ada = await users.provision(newUser());
      const grace = await users.provision(newUser({ displayName: 'Grace Hopper' }));

      const found = await users.getMany([grace.id, randomUUID(), ada.id, grace.id]);

      expect(found.map(({ id }) => id).sort()).toEqual([ada.id, grace.id].sort());
      expect(found.find(({ id }) => id === grace.id)).toEqual(grace);
      expect(await users.getMany([])).toEqual([]);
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
          displayNameChosen: false,
          handle: null,
          avatarUrl: null,
          bio: null,
          niches: [],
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
          displayNameChosen: false,
          handle: null,
          avatarUrl: null,
          bio: null,
          niches: [],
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

    describe('profiles', () => {
      const later = new Date('2026-02-02T10:00:00.000Z');

      /** Changes the user's profile as the profile service does: lock, change, save. */
      function saveProfile(userId: string, changes: Partial<User>): Promise<User> {
        return uow.run(async () => {
          const user = await users.getForUpdate(userId);
          if (!user) throw new Error(`no user ${userId}`);
          const saved: User = { ...user, ...changes, updatedAt: later, version: user.version + 1 };
          await users.saveProfile(saved);
          return saved;
        });
      }

      async function creator(handle: string, displayName = handle): Promise<User> {
        const user = await users.provision(newUser({ displayName }));
        return saveProfile(user.id, { handle });
      }

      let projectCount = 0;
      /** A project with these people in it, the first as its owner: their memberships, in order. */
      async function project(...people: readonly User[]): Promise<Membership[]> {
        projectCount += 1;
        const [owner] = people;
        if (owner === undefined) throw new Error('a project needs an owner');
        const projectId = randomUUID();
        await projects.insert({
          id: projectId,
          title: `Project ${String(projectCount)}`,
          description: null,
          pitchVideoUrl: null,
          plan: null,
          pageStatus: 'draft',
          pageToken: null,
          pageOpenedAt: null,
          pageClosedAt: null,
          timezone: 'UTC',
          status: 'forming',
          activatedAt: null,
          completedAt: null,
          cancelledAt: null,
          createdBy: owner.id,
          createdAt: at,
          updatedAt: at,
          version: 1,
        });
        const joined: Membership[] = [];
        for (const [index, person] of people.entries()) {
          const membership: Membership = {
            id: randomUUID(),
            projectId,
            userId: person.id,
            role: index === 0 ? 'owner' : 'member',
            roleId: null,
            refCode: `P${String(projectCount)}M${String(index)}`,
            showOnPage: false,
            joinedAt: at,
            leftAt: null,
          };
          await memberships.insert(membership);
          joined.push(membership);
        }
        return joined;
      }

      async function leave(membership: Membership | undefined): Promise<void> {
        if (membership === undefined) throw new Error('no such membership');
        await memberships.update({ ...membership, leftAt: later });
      }

      /** The handles `viewer` finds for `query`, on one page. */
      async function found(viewer: User, query: string): Promise<(string | null)[]> {
        return (await users.searchCreators(viewer.id, query, null, 10)).map(
          ({ user }) => user.handle,
        );
      }

      it('saves a profile and finds the user by handle, whatever its case', async () => {
        const user = await users.provision(newUser());
        const saved = await saveProfile(user.id, {
          displayName: 'Ada L.',
          displayNameChosen: true,
          handle: 'ada.l',
          bio: 'Math, engines and\nshort films.',
          niches: ['math', 'film making'],
          timezone: 'Europe/London',
        });

        expect(saved.version).toBe(2);
        expect(await users.get(user.id)).toEqual(saved);
        expect(await users.getByHandle('ada.l')).toEqual(saved);
        expect(await users.getByHandle('ADA.L')).toEqual(saved);
        expect(await users.getByHandle('ada')).toBeNull();
      });

      it('refuses a handle someone else holds, in any case, and changes nothing', async () => {
        await creator('ada');
        const grace = await creator('grace');

        for (const handle of ['ada', 'ADA']) {
          const attempt = saveProfile(grace.id, { handle, bio: 'Taken?' });
          await expect(attempt).rejects.toBeInstanceOf(Conflict);
          await expect(attempt).rejects.toMatchObject({ code: 'handle_taken' });
        }
        expect(await users.get(grace.id)).toEqual(grace);
      });

      it('releases a handle when its holder takes another', async () => {
        const ada = await creator('ada');
        await saveProfile(ada.id, { handle: 'ada.codes' });
        const someone = await creator('ada');
        expect((await users.getByHandle('ada'))?.id).toBe(someone.id);
      });

      it('replaces social links, keeping their order', async () => {
        const ada = await users.provision(newUser());
        const grace = await users.provision(newUser());
        const links = [
          { platform: 'website', url: 'https://ada.example.com/' },
          { platform: 'instagram', url: 'https://instagram.com/ada' },
        ] as const;
        await uow.run(() => users.replaceSocialLinks(ada.id, links));
        await uow.run(() =>
          users.replaceSocialLinks(grace.id, [{ platform: 'x', url: 'https://x.com/grace' }]),
        );
        expect(await users.socialLinks(ada.id)).toEqual(links);

        await uow.run(() => users.replaceSocialLinks(ada.id, [links[1]]));
        expect(await users.socialLinks(ada.id)).toEqual([links[1]]);
        await uow.run(() => users.replaceSocialLinks(ada.id, []));
        expect(await users.socialLinks(ada.id)).toEqual([]);
        expect(await users.socialLinks(grace.id)).toEqual([
          { platform: 'x', url: 'https://x.com/grace' },
        ]);
      });

      it('locks and replaces only inside a unit', async () => {
        const user = await users.provision(newUser());
        await expect(users.getForUpdate(user.id)).rejects.toBeInstanceOf(UnitOfWorkRequiredError);
        await expect(users.replaceSocialLinks(user.id, [])).rejects.toBeInstanceOf(
          UnitOfWorkRequiredError,
        );
      });

      it('keeps a display name the creator chose when Clerk changes the user', async () => {
        const user = await users.provision(newUser({ displayName: 'Ada Lovelace' }));
        await saveProfile(user.id, { displayName: 'Ada L.', displayNameChosen: true });
        const change: ClerkProfileChange = {
          clerkUserId: user.clerkUserId,
          email: 'ada@new.example.com',
          emailVerified: true,
          displayName: 'Augusta Ada King',
          avatarUrl: null,
          clerkUpdatedAt: new Date('2026-03-01T00:00:00.000Z'),
        };
        const create = { id: randomUUID(), timezone: 'UTC', at: later };
        expect(await users.applyClerkChange(change, create)).toBe('updated');
        expect(await users.get(user.id)).toMatchObject({
          displayName: 'Ada L.',
          email: 'ada@new.example.com',
        });
      });

      it('clears the profile and the links of an anonymized user', async () => {
        const user = await users.provision(newUser());
        await saveProfile(user.id, { handle: 'ada', bio: 'Hello', niches: ['math'] });
        await uow.run(() =>
          users.replaceSocialLinks(user.id, [{ platform: 'x', url: 'https://x.com/ada' }]),
        );

        await uow.run(() => users.anonymize(user.clerkUserId, { ...create(), at: later }));

        expect(await users.get(user.id)).toMatchObject({ handle: null, bio: null, niches: [] });
        expect(await users.socialLinks(user.id)).toEqual([]);
        expect(await users.getByHandle('ada')).toBeNull();

        function create() {
          return { id: randomUUID(), timezone: 'UTC', at };
        }
      });

      it('finds creators by handle and name: exact, then prefix, then anywhere', async () => {
        const ada = await creator('ada', 'Ada Lovelace');
        await project(
          ada,
          await creator('adam', 'Adam'),
          await creator('ada.codes', 'Codes'),
          await creator('the_ada', 'Fan'),
          await creator('grace', 'Grace Ada Hopper'),
          await creator('linus', 'Linus'),
          await users.provision(newUser({ displayName: 'Ada Without A Handle' })),
        );

        const matches = await users.searchCreators(ada.id, 'ada', null, 10);
        expect(matches.map(({ user, rank }) => [user.handle, rank])).toEqual([
          ['ada', 0],
          ['ada.codes', 1],
          ['adam', 1],
          ['grace', 2],
          ['the_ada', 2],
        ]);

        const first = await users.searchCreators(ada.id, 'ada', null, 2);
        expect(first.map(({ user }) => user.handle)).toEqual(['ada', 'ada.codes', 'adam']);
        const second = await users.searchCreators(
          ada.id,
          'ada',
          { rank: 1, handle: 'ada.codes' },
          2,
        );
        expect(second.map(({ user }) => user.handle)).toEqual(['adam', 'grace', 'the_ada']);
        const last = await users.searchCreators(ada.id, 'ada', { rank: 2, handle: 'grace' }, 2);
        expect(last.map(({ user }) => user.handle)).toEqual(['the_ada']);

        expect(await found(ada, 'hopper')).toEqual(['grace']);
      });

      it('matches wildcard characters in a query only as themselves', async () => {
        const ada = await creator('ada');
        await project(ada, await creator('na_ada'));
        expect(await found(ada, 'a_a')).toEqual(['na_ada']);
        expect(await found(ada, '%')).toEqual([]);
      });

      it('leaves deleted users out of search', async () => {
        const [grace, ada] = [await creator('grace'), await creator('ada')];
        await project(grace, ada);
        await uow.run(() =>
          users.anonymize(ada.clerkUserId, { id: randomUUID(), timezone: 'UTC', at: later }),
        );
        expect(await found(grace, 'ada')).toEqual([]);
        expect(await found(grace, 'deleted')).toEqual([]);
      });

      it('finds only the viewer and people who share a current project with them', async () => {
        const ada = await creator('ada');
        const grace = await creator('grace');
        const alan = await creator('alan');
        const katherine = await creator('katherine');
        const linus = await creator('linus');
        const hedy = await creator('hedy');
        // Grace and Alan share a project with Ada, until Alan leaves it.
        const [, , alanIn] = await project(ada, grace, alan);
        // Ada and Hedy also share a second project.
        await project(hedy, ada);
        // Ada left the only project she shared with Katherine.
        const [, adaIn] = await project(katherine, ada);
        // Linus shares nothing with anyone.
        await project(linus);

        await leave(alanIn);
        await leave(adaIn);

        for (const [handle, visible] of [
          ['ada', true],
          ['grace', true],
          ['hedy', true],
          ['alan', false],
          ['katherine', false],
          ['linus', false],
        ] as const) {
          expect(await found(ada, handle), handle).toEqual(visible ? [handle] : []);
        }
        expect(await found(grace, 'ada')).toEqual(['ada']);
        expect(await found(alan, 'grace')).toEqual([]);
        expect(await found(linus, 'linus')).toEqual(['linus']);
        expect(await found(linus, 'ada')).toEqual([]);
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
