import { beforeEach, describe, expect, it } from 'vitest';
import { NotFound } from '../domain/errors.js';
import type { Membership, Project } from '../domain/projects.js';
import type { Actor } from '../domain/users.js';
import { FixedClock } from '../testing/fixed-clock.js';
import { createMemoryIdentity, type MemoryIdentity, signedInAs } from '../testing/identity.js';
import { MemoryLogger } from '../testing/memory-logger.js';
import { campaignInput, pledgeWithCard, readyToBack } from '../testing/campaigns.js';
import { addMember, createMemoryProjects, type MemoryProjects } from '../testing/projects.js';
import { SequentialIds } from '../testing/sequential-ids.js';
import { TEST_WEB_ORIGIN } from '../testing/web-origin.js';
import type { Visitor } from './public-pages.js';

describe('PublicPageService', () => {
  let clock: FixedClock;
  let identity: MemoryIdentity;
  let memory: MemoryProjects;
  let ada: Actor;
  let grace: Actor;
  let linus: Actor;
  let film: Project;
  let token: string;

  beforeEach(async () => {
    clock = new FixedClock('2026-12-01T10:00:00.000Z');
    const logger = new MemoryLogger();
    const ids = new SequentialIds();
    identity = createMemoryIdentity({ clock, ids, logger });
    memory = createMemoryProjects(identity, { clock, ids, logger });
    [ada, grace, linus] = [await signIn('ada'), await signIn('grace'), await signIn('linus')];
    film = await project(ada, 'UTC', grace, linus);
    token = await open(film);
  });

  /** Signs the development user `name` in, creating them on first use. */
  async function signIn(name: string): Promise<Actor> {
    const result = await identity.identity.authenticate(new Headers(signedInAs(name)));
    if (!result.ok) throw new Error(`could not sign ${name} in`);
    return result.actor;
  }

  async function project(owner: Actor, timezone: string, ...members: Actor[]): Promise<Project> {
    const { project: created } = await memory.projects.create(owner, {
      title: 'Night Market',
      description: 'A short film shot across two channels.',
      pitchVideoUrl: 'https://www.youtube.com/watch?v=pitch',
      plan: 'The whole plan: scenes, dates and who shoots what.',
      timezone,
    });
    for (const member of members) await addMember(memory, created.id, member.userId);
    return created;
  }

  /** Opens the project's page as its owner, and gives its token. */
  async function open(opened: Project): Promise<string> {
    const { url } = await memory.pages.open(ada, opened.id);
    return tokenOf(url);
  }

  function tokenOf(url: string | null): string {
    return (url ?? '').slice(`${TEST_WEB_ORIGIN}/p/`.length);
  }

  async function membership(projectId: string, actor: Actor): Promise<Membership> {
    const found = await memory.membershipRepository.get(projectId, actor.userId);
    if (found === null) throw new Error('not a member');
    return found;
  }

  function visitor(overrides: Partial<Visitor> = {}): Visitor {
    return {
      address: '203.0.113.7',
      userAgent: 'Mozilla/5.0 (Macintosh)',
      ref: null,
      userId: null,
      ...overrides,
    };
  }

  async function visits(projectId = film.id) {
    return (await memory.pages.visits(ada, projectId)).items;
  }

  const minutes = (n: number) => {
    clock.advance({ ms: n * 60_000 });
  };

  it('serves an open page: the pitch, its owners, the members who chose it and open roles', async () => {
    await memory.members.showOnPage(grace, film.id, true);
    const editor = await memory.roles.create(ada, film.id, {
      title: 'Editor',
      pay: { kind: 'share', bps: 1_000 },
      questions: ['What have you cut before?'],
    });
    const closed = await memory.roles.create(ada, film.id, {
      title: 'Colourist',
      pay: { kind: 'credit' },
    });
    await memory.roles.close(ada, film.id, closed.id);

    const page = await memory.publicPages.view(token, visitor());

    expect(page).toEqual({
      title: 'Night Market',
      description: 'A short film shot across two channels.',
      pitchVideoUrl: 'https://www.youtube.com/watch?v=pitch',
      owners: [{ displayName: 'ada', avatarUrl: null }],
      members: [{ displayName: 'grace', avatarUrl: null }],
      roles: [
        {
          id: editor.id,
          title: 'Editor',
          description: null,
          pay: { kind: 'share', bps: 1_000 },
          slots: 1,
          slotsLeft: 1,
          adultsOnly: true,
          inPerson: false,
          location: null,
          questions: ['What have you cut before?'],
          videoRequired: true,
        },
      ],
      campaign: null,
      offers: [],
    });
  });

  it("shows a live campaign's goal, progress and rewards, and nothing of a draft (#97)", async () => {
    const backed = await project(ada, 'UTC', grace);
    const backedToken = await readyToBack(memory, backed, ada, grace);
    await memory.campaigns.save(ada, backed.id, campaignInput(clock.now()), null);
    expect((await memory.publicPages.view(backedToken, visitor())).campaign).toBeNull();

    const { campaign } = await memory.campaigns.launch(ada, backed.id, 1);
    const [credits] = campaign.rewards;
    await pledgeWithCard(memory, memory.payments!, backedToken, {
      email: 'one@example.com',
      amountCents: 3_000,
      rewardId: credits!.id,
    });
    // Its Checkout still open, it holds a place and counts for nothing yet.
    await memory.pledges.open(backedToken, {
      email: 'two@example.com',
      amountCents: 2_500,
      rewardId: credits!.id,
    });

    expect((await memory.publicPages.view(backedToken, visitor())).campaign).toEqual({
      status: 'live',
      goalCents: 100_000,
      currency: 'usd',
      pledgedCents: 3_000,
      backers: 1,
      collectedCents: 0,
      deadline: campaign.deadline,
      pledgesCloseAt: new Date(campaign.deadline.getTime() - 60 * 60_000),
      rewards: [
        {
          id: credits!.id,
          title: 'Your name in the credits',
          description: null,
          minimumCents: 2_500,
          limit: 2,
          left: 0,
        },
      ],
    });
  });

  it('answers a draft, a closed page, a rotated link and an unknown token with one 404', async () => {
    const draft = await project(ada, 'UTC');
    const notFound = { code: 'page_not_found' };

    await expect(memory.publicPages.view('x'.repeat(22), visitor())).rejects.toMatchObject(
      notFound,
    );
    await expect(memory.publicPages.view('short', visitor())).rejects.toBeInstanceOf(NotFound);
    expect((await memory.pages.get(ada, draft.id)).url).toBeNull();

    await memory.pages.close(ada, film.id);
    await expect(memory.publicPages.view(token, visitor())).rejects.toMatchObject(notFound);
    await memory.pages.open(ada, film.id);
    await expect(memory.publicPages.view(token, visitor())).resolves.toMatchObject({
      title: 'Night Market',
    });

    const rotated = tokenOf((await memory.pages.rotate(ada, film.id)).url);
    await expect(memory.publicPages.view(token, visitor())).rejects.toMatchObject(notFound);
    await expect(memory.publicPages.view(rotated, visitor())).resolves.toMatchObject({
      title: 'Night Market',
    });
  });

  it('counts a visitor once an hour, credited to the member whose link they came with', async () => {
    const graceCode = (await membership(film.id, grace)).refCode;
    const view = (overrides: Partial<Visitor> = {}) =>
      memory.publicPages.view(token, visitor(overrides));

    await view({ ref: graceCode });
    minutes(30);
    await view({ ref: graceCode });
    await view({ ref: graceCode.toLowerCase(), userAgent: 'Firefox' });
    minutes(30);
    await view({ ref: graceCode });

    expect(await visits()).toEqual([
      { day: '2026-12-01', memberId: (await membership(film.id, grace)).id, visits: 3 },
    ]);
  });

  it("counts visits with no ref, a bad one, or one nobody in the project holds as nobody's", async () => {
    const elsewhere = await project(linus, 'UTC', grace);
    const outsider = (await membership(elsewhere.id, grace)).refCode;
    const leaver = (await membership(film.id, linus)).refCode;
    await memory.members.leave(linus, film.id);

    const refs = [null, 'not-a-code', '', outsider, leaver];
    for (const [n, ref] of refs.entries()) {
      await memory.publicPages.view(token, visitor({ ref, address: `203.0.113.${String(n)}` }));
    }

    expect(await visits()).toEqual([{ day: '2026-12-01', memberId: null, visits: 5 }]);
  });

  it("doesn't count the project's own members looking at their page", async () => {
    await memory.publicPages.view(token, visitor({ userId: ada.userId }));
    await memory.publicPages.view(token, visitor({ userId: grace.userId }));
    expect(await visits()).toEqual([]);

    await memory.publicPages.view(token, visitor({ userId: (await signIn('alan')).userId }));
    expect(await visits()).toEqual([{ day: '2026-12-01', memberId: null, visits: 1 }]);
  });

  it("counts each visit on the day it is in the project's time zone", async () => {
    clock.set('2026-12-02T03:00:00.000Z');
    const toronto = await project(ada, 'America/Toronto');
    const opened = await open(toronto);

    await memory.publicPages.view(opened, visitor());

    expect(await visits(toronto.id)).toEqual([{ day: '2026-12-01', memberId: null, visits: 1 }]);
    expect(await memory.pages.visits(ada, toronto.id)).toMatchObject({
      from: '2026-09-03',
      to: '2026-12-01',
    });
  });

  it('makes visitor keys with a new salt each day (UTC), the same one all day', async () => {
    clock.set('2026-12-01T23:50:00.000Z');
    await memory.publicPages.view(token, visitor());
    // Twenty minutes later it is another day, with another salt, so another key.
    minutes(20);
    await memory.publicPages.view(token, visitor());
    minutes(5);
    await memory.publicPages.view(token, visitor());

    expect(await visits()).toEqual([
      { day: '2026-12-02', memberId: null, visits: 1 },
      { day: '2026-12-01', memberId: null, visits: 1 },
    ]);
    const salts = [
      await memory.pageVisitRepository.salt('2026-12-01', 'unused'),
      await memory.pageVisitRepository.salt('2026-12-02', 'unused'),
    ];
    expect(salts[0]).not.toBe('unused');
    expect(salts[1]).not.toBe('unused');
    expect(salts[0]).not.toBe(salts[1]);
  });
});
