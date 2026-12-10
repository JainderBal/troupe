import { beforeEach, describe, expect, it } from 'vitest';
import { Conflict, NotFound, PreconditionFailed, Validation } from '../domain/errors.js';
import { decodeCursor } from '../domain/pagination.js';
import type { Membership } from '../domain/projects.js';
import type { Actor } from '../domain/users.js';
import { MemoryMembershipRepository } from '../repositories/memory/projects.js';
import { FixedClock } from '../testing/fixed-clock.js';
import { createMemoryIdentity, type MemoryIdentity, signedInAs } from '../testing/identity.js';
import { MemoryLogger } from '../testing/memory-logger.js';
import { SequentialIds } from '../testing/sequential-ids.js';

describe('ProfileService', () => {
  let clock: FixedClock;
  let logger: MemoryLogger;
  let memory: MemoryIdentity;

  beforeEach(() => {
    clock = new FixedClock('2026-02-01T10:00:00.000Z');
    logger = new MemoryLogger();
    memory = createMemoryIdentity({ clock, ids: new SequentialIds(), logger });
  });

  /** Signs the development user `name` in, creating them on first use. */
  async function signIn(name: string): Promise<Actor> {
    const result = await memory.identity.authenticate(new Headers(signedInAs(name)));
    if (!result.ok) throw new Error(`could not sign ${name} in`);
    return result.actor;
  }

  /** A signed-in creator with a handle (and a name, for search). */
  async function creator(name: string, handle: string, displayName = name): Promise<Actor> {
    const actor = await signIn(name);
    const { user } = await memory.profiles.me(actor);
    await memory.profiles.updateProfile(actor, user.version, { handle, displayName });
    return actor;
  }

  let projects = 0;
  /** Puts these people in a new project together, the first as its owner: their memberships. */
  async function share(...actors: readonly Actor[]): Promise<Membership[]> {
    projects += 1;
    const memberships = new MemoryMembershipRepository(memory.store);
    const joined: Membership[] = [];
    for (const [index, actor] of actors.entries()) {
      const membership: Membership = {
        id: `membership-${String(projects)}-${String(index)}`,
        projectId: `project-${String(projects)}`,
        userId: actor.userId,
        role: index === 0 ? 'owner' : 'member',
        roleId: null,
        refCode: `P${String(projects)}M${String(index)}`,
        showOnPage: false,
        joinedAt: clock.now(),
        leftAt: null,
      };
      await memberships.insert(membership);
      joined.push(membership);
    }
    return joined;
  }

  /** Ends the membership, as leaving the project does. */
  async function leave(membership: Membership | undefined): Promise<void> {
    if (membership === undefined) throw new Error('no such membership');
    await new MemoryMembershipRepository(memory.store).update({
      ...membership,
      leftAt: clock.now(),
    });
  }

  async function deleteUser(name: string): Promise<void> {
    await memory.unitOfWork.run(() =>
      memory.users.anonymize(`dev_${name}`, {
        id: '00000000-0000-7000-8000-0000000000ff',
        timezone: 'UTC',
        at: clock.now(),
      }),
    );
  }

  it('returns the signed-in user with their links, until the account is deleted', async () => {
    const ada = await signIn('ada');
    const own = await memory.profiles.me(ada);
    expect(own.user).toMatchObject({ id: ada.userId, handle: null, bio: null, niches: [] });
    expect(own.socialLinks).toEqual([]);

    await deleteUser('ada');
    await expect(memory.profiles.me(ada)).rejects.toMatchObject({ code: 'user_not_found' });
  });

  it('changes the profile, takes the name off Clerk, and logs only which fields changed', async () => {
    const ada = await signIn('ada');
    clock.advance({ minutes: 1 });

    const { user } = await memory.profiles.updateProfile(ada, 1, {
      displayName: 'Ada L.',
      handle: '@Ada.L',
      bio: 'Engines and short films.',
      niches: ['Math', 'short films'],
      timezone: 'europe/london',
    });

    expect(user).toMatchObject({
      displayName: 'Ada L.',
      displayNameChosen: true,
      handle: 'ada.l',
      bio: 'Engines and short films.',
      niches: ['math', 'short films'],
      timezone: 'Europe/London',
      updatedAt: clock.now(),
      version: 2,
    });
    expect((await memory.profiles.me(ada)).user).toEqual(user);
    const entry = logger.entries.find((line) => line.message === 'profile updated');
    expect(entry?.fields).toEqual({
      userId: ada.userId,
      fields: ['displayName', 'handle', 'bio', 'niches', 'timezone'],
    });
    expect(JSON.stringify(logger.entries)).not.toContain('short films');
  });

  it('leaves a name that was not changed following Clerk', async () => {
    const ada = await signIn('ada');
    const { user } = await memory.profiles.updateProfile(ada, 1, { bio: 'Hi.' });
    expect(user.displayNameChosen).toBe(false);
  });

  it('refuses a change made against an old version, changing nothing', async () => {
    const ada = await signIn('ada');
    await memory.profiles.updateProfile(ada, 1, { bio: 'First.' });

    const stale = memory.profiles.updateProfile(ada, 1, { bio: 'Second.' });
    await expect(stale).rejects.toBeInstanceOf(PreconditionFailed);
    await expect(stale).rejects.toMatchObject({ details: { currentVersion: 2 } });
    expect((await memory.profiles.me(ada)).user.bio).toBe('First.');
  });

  it('refuses a change that breaks a rule, with every field error', async () => {
    const ada = await signIn('ada');
    const invalid = memory.profiles.updateProfile(ada, 1, { handle: 'ad', timezone: 'Mars/Base' });
    await expect(invalid).rejects.toBeInstanceOf(Validation);
    await expect(invalid).rejects.toMatchObject({
      code: 'profile_invalid',
      fieldErrors: [
        expect.objectContaining({ path: 'handle', code: 'handle_invalid' }),
        expect.objectContaining({ path: 'timezone', code: 'timezone_unknown' }),
      ],
    });
    expect((await memory.profiles.me(ada)).user.version).toBe(1);
  });

  it('refuses a handle someone else holds, and frees a handle its holder gives up', async () => {
    const ada = await creator('ada', 'ada');
    const grace = await signIn('grace');

    const taken = memory.profiles.updateProfile(grace, 1, { handle: 'ADA' });
    await expect(taken).rejects.toBeInstanceOf(Conflict);
    await expect(taken).rejects.toMatchObject({ code: 'handle_taken' });

    await memory.profiles.updateProfile(ada, 2, { handle: 'ada.l' });
    const { user } = await memory.profiles.updateProfile(grace, 1, { handle: 'ada' });
    expect(user.handle).toBe('ada');
  });

  it('lets a creator send their own handle again', async () => {
    const ada = await creator('ada', 'ada');
    const { user } = await memory.profiles.updateProfile(ada, 2, { handle: 'Ada', bio: 'Hi.' });
    expect(user).toMatchObject({ handle: 'ada', bio: 'Hi.', version: 3 });
  });

  it('replaces the links as of the version last loaded', async () => {
    const ada = await signIn('ada');
    const links = [
      { platform: 'instagram', url: 'https://www.instagram.com/ada' },
      { platform: 'website', url: 'https://ada.example.com' },
    ] as const;

    const own = await memory.profiles.replaceSocialLinks(ada, 1, links);

    expect(own.user.version).toBe(2);
    expect(own.socialLinks).toEqual([
      { platform: 'instagram', url: 'https://www.instagram.com/ada' },
      { platform: 'website', url: 'https://ada.example.com/' },
    ]);
    expect((await memory.profiles.me(ada)).socialLinks).toEqual(own.socialLinks);
    await expect(memory.profiles.replaceSocialLinks(ada, 1, [])).rejects.toBeInstanceOf(
      PreconditionFailed,
    );
    await expect(
      memory.profiles.replaceSocialLinks(ada, 2, [
        { platform: 'tiktok', url: 'https://instagram.com/ada' },
      ]),
    ).rejects.toMatchObject({
      code: 'social_links_invalid',
      fieldErrors: [expect.objectContaining({ path: 'links.0.url', code: 'url_wrong_platform' })],
    });
  });

  it('says whether a handle is free, and why not', async () => {
    const ada = await creator('ada', 'ada');
    const grace = await signIn('grace');
    const check = (actor: Actor, handle: string) =>
      memory.profiles.handleAvailability(actor, handle);

    expect(await check(grace, '@Grace')).toEqual({
      handle: 'grace',
      available: true,
      reason: 'available',
      detail: null,
    });
    expect(await check(ada, 'ADA')).toMatchObject({ available: true, reason: 'yours' });
    expect(await check(grace, 'ada')).toMatchObject({ available: false, reason: 'taken' });
    expect(await check(grace, 'admin')).toMatchObject({ available: false, reason: 'reserved' });
    expect(await check(grace, 'a')).toEqual({
      handle: 'a',
      available: false,
      reason: 'invalid',
      detail: 'A handle has 3 to 30 characters.',
    });
  });

  it("shows a creator's public profile, and nothing for a deleted one", async () => {
    const ada = await creator('ada', 'ada', 'Ada Lovelace');
    await memory.profiles.replaceSocialLinks(ada, 2, [{ platform: 'x', url: 'https://x.com/ada' }]);
    const grace = await signIn('grace');
    await share(ada, grace);

    expect(await memory.profiles.creator(grace, '@ADA')).toEqual({
      id: ada.userId,
      handle: 'ada',
      displayName: 'Ada Lovelace',
      avatarUrl: null,
      bio: null,
      niches: [],
      socialLinks: [{ platform: 'x', url: 'https://x.com/ada' }],
      timezone: 'UTC',
    });
    await expect(memory.profiles.creator(grace, 'nobody')).rejects.toBeInstanceOf(NotFound);
    await expect(memory.profiles.creator(grace, '  ')).rejects.toMatchObject({
      code: 'creator_not_found',
    });

    await deleteUser('ada');
    await expect(memory.profiles.creator(grace, 'ada')).rejects.toMatchObject({
      code: 'creator_not_found',
    });
  });

  it('shows a profile only to its owner and to people who share a current project with them', async () => {
    const ada = await creator('ada', 'ada');
    const grace = await creator('grace', 'grace');
    const alan = await creator('alan', 'alan');
    const linus = await creator('linus', 'linus');
    const [, , alanIn] = await share(ada, grace, alan);
    /** Whether `viewer` gets the profile, or the same 404 as a handle nobody holds. */
    const sees = async (viewer: Actor, handle: string) => {
      try {
        await memory.profiles.creator(viewer, handle);
        return true;
      } catch (error) {
        if (error instanceof NotFound && error.code === 'creator_not_found') return false;
        throw error;
      }
    };

    // Their own, with or without a project.
    expect(await sees(ada, 'ada')).toBe(true);
    expect(await sees(linus, 'linus')).toBe(true);
    // A shared project, both ways.
    expect(await sees(grace, 'ada')).toBe(true);
    expect(await sees(ada, 'alan')).toBe(true);
    // No shared project.
    expect(await sees(linus, 'ada')).toBe(false);
    expect(await sees(ada, 'linus')).toBe(false);

    // Leaving the only shared project ends it, both ways.
    await leave(alanIn);
    expect(await sees(ada, 'alan')).toBe(false);
    expect(await sees(alan, 'ada')).toBe(false);
    expect(await sees(alan, 'alan')).toBe(true);

    // A deleted co-member is gone.
    await deleteUser('grace');
    expect(await sees(ada, 'grace')).toBe(false);
  });

  it('looks up an exact handle, showing only the handle and the name', async () => {
    await creator('ada', 'ada.l', 'Ada Lovelace');

    expect(await memory.profiles.lookupHandle(' @Ada.L ')).toEqual({
      handle: 'ada.l',
      displayName: 'Ada Lovelace',
    });
    for (const handle of ['ada', 'nobody', '  ']) {
      await expect(memory.profiles.lookupHandle(handle)).rejects.toMatchObject({
        code: 'creator_not_found',
      });
    }

    await deleteUser('ada');
    await expect(memory.profiles.lookupHandle('ada.l')).rejects.toMatchObject({
      code: 'creator_not_found',
    });
  });

  it('searches creators by handle and name, a page at a time, with public fields only', async () => {
    const ada = await creator('ada', 'ada', 'Ada Lovelace');
    await share(
      ada,
      await creator('adam', 'adam', 'Adam'),
      await creator('grace', 'grace', 'Grace Ada Hopper'),
      await signIn('ada_without_handle'),
    );

    const first = await memory.profiles.search(ada, { query: ' @ADA ', limit: 2 });
    expect(first.items.map((item) => item.handle)).toEqual(['ada', 'adam']);
    expect(Object.keys(first.items[0] ?? {}).sort()).toEqual(
      ['avatarUrl', 'displayName', 'handle', 'id', 'niches'].sort(),
    );
    expect(decodeCursor(first.nextCursor ?? '')).toEqual([1, 'adam']);

    const second = await memory.profiles.search(ada, {
      query: 'ada',
      limit: 2,
      cursor: first.nextCursor,
    });
    expect(second).toEqual({
      items: [expect.objectContaining({ handle: 'grace' })],
      nextCursor: null,
    });
  });

  it('finds only the searcher and people who share a current project with them', async () => {
    const ada = await creator('ada', 'ada');
    const grace = await creator('grace', 'grace');
    const linus = await creator('linus', 'linus');
    const [, graceIn] = await share(ada, grace);
    const handles = async (actor: Actor, query: string) =>
      (await memory.profiles.search(actor, { query })).items.map((item) => item.handle);

    expect(await handles(ada, 'grace')).toEqual(['grace']);
    expect(await handles(grace, 'ada')).toEqual(['ada']);
    expect(await handles(ada, 'linus')).toEqual([]);
    expect(await handles(linus, 'linus')).toEqual(['linus']);

    await leave(graceIn);
    expect(await handles(ada, 'grace')).toEqual([]);
    expect(await handles(grace, 'ada')).toEqual([]);
  });

  it('refuses a query that is too short or too long, and a cursor it did not hand out', async () => {
    const ada = await signIn('ada');
    await expect(memory.profiles.search(ada, { query: ' a ' })).rejects.toMatchObject({
      code: 'search_query_invalid',
    });
    await expect(memory.profiles.search(ada, { query: 'x'.repeat(51) })).rejects.toMatchObject({
      code: 'search_query_invalid',
    });
    for (const cursor of [
      'not-a-cursor',
      btoa('["ada"]'),
      Buffer.from('[5,"ada"]').toString('base64url'),
    ]) {
      await expect(memory.profiles.search(ada, { query: 'ada', cursor })).rejects.toMatchObject({
        code: 'invalid_cursor',
      });
    }
  });
});
