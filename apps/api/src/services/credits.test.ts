import { beforeEach, describe, expect, it } from 'vitest';
import type { CreditView } from '../domain/credits.js';
import { Forbidden, NotFound, Validation } from '../domain/errors.js';
import { systemActor } from '../domain/events.js';
import { type IncomeKind, paymentMetadata } from '../domain/ledger.js';
import { encodeCursor } from '../domain/pagination.js';
import type { Project } from '../domain/projects.js';
import type { Actor } from '../domain/users.js';
import type { OutboxEvent } from '../repositories/outbox.js';
import { FixedClock } from '../testing/fixed-clock.js';
import { createMemoryIdentity, type MemoryIdentity, signedInAs } from '../testing/identity.js';
import { MemoryLogger } from '../testing/memory-logger.js';
import { FakePayments } from '../testing/payments.js';
import { addMember, createMemoryProjects, type MemoryProjects } from '../testing/projects.js';
import { SequentialIds } from '../testing/sequential-ids.js';

const CUT = 'https://youtu.be/nightmarket';

describe('credits (#101)', () => {
  let clock: FixedClock;
  let logger: MemoryLogger;
  let identity: MemoryIdentity;
  let memory: MemoryProjects;
  let stripe: FakePayments;
  /** Owns the project, which she started: its organizer. */
  let ada: Actor;
  /** Picked for the Editor role. */
  let grace: Actor;
  /** Invited, with no open role. */
  let linus: Actor;
  /** Picked as the Runner, and left once her part was approved. */
  let barbara: Actor;
  /** Left before doing anything. */
  let ken: Actor;
  /** Accepted, but still joining: she never agreed the terms. */
  let mary: Actor;
  /** A member who deleted their account before the project was done. */
  let dennis: Actor;
  /** Shares no project with anyone. */
  let eve: Actor;
  let project: Project;
  /** The terms' sources' keys. */
  let backing: string;
  let sales: string;

  beforeEach(async () => {
    clock = new FixedClock('2027-03-01T10:00:00.000Z');
    logger = new MemoryLogger();
    const ids = new SequentialIds();
    stripe = new FakePayments();
    identity = createMemoryIdentity({ clock, ids, logger });
    memory = createMemoryProjects(identity, { clock, ids, logger }, { payments: stripe });
    ada = await creator('ada');
    grace = await creator('grace');
    linus = await creator('linus');
    barbara = await creator('barbara');
    ken = await creator('ken');
    mary = await creator('mary');
    dennis = await creator('dennis');
    eve = await creator('eve');
    ({ project } = await memory.projects.create(ada, {
      title: 'Night Market',
      description: 'A short film shot across three channels.',
      timezone: 'America/Vancouver',
    }));
    const editor = await memory.roles.create(ada, project.id, {
      title: 'Editor',
      pay: { kind: 'share', bps: 2_000 },
    });
    const runner = await memory.roles.create(ada, project.id, {
      title: 'Runner',
      pay: { kind: 'credit' },
      videoRequired: false,
    });
    await addMember(memory, project.id, grace.userId, 'member', editor.id);
    await addMember(memory, project.id, linus.userId);
    await addMember(memory, project.id, barbara.userId, 'member', runner.id);
    await addMember(memory, project.id, ken.userId);
    const proposal = await memory.terms.propose(ada, project.id, {
      releaseDate: '2027-04-15',
      deliverables: [],
      split: [
        { userId: ada.userId, bps: 4_000 },
        { userId: grace.userId, bps: 2_000 },
        { userId: linus.userId, bps: 2_000 },
        { userId: barbara.userId, bps: 1_000 },
        { userId: ken.userId, bps: 1_000 },
      ],
      sources: [
        { label: 'Backing', kind: 'through_troupe' },
        { label: 'Sales', kind: 'through_troupe' },
      ],
    });
    for (const member of [grace, linus, barbara, ken]) {
      await memory.terms.accept(member, project.id, proposal.version);
    }
    [backing, sales] = proposal.sources.map(({ key }) => key) as [string, string];
    await memory.lifecycle.activate(ada, project.id);
    await addMember(memory, project.id, mary.userId, 'joining');
    await addMember(memory, project.id, dennis.userId);
  });

  /** Signs the development user `name` in, with the handle `name`. */
  async function creator(name: string): Promise<Actor> {
    const result = await identity.identity.authenticate(new Headers(signedInAs(name)));
    if (!result.ok) throw new Error(`could not sign ${name} in`);
    const { user } = await identity.profiles.me(result.actor);
    await identity.profiles.updateProfile(result.actor, user.version, { handle: name });
    return result.actor;
  }

  const agent = (actor: Actor): Actor => ({ ...actor, via: 'claude_code' });

  /** Barbara's part is approved, then she leaves; Ken leaves; Dennis deletes his account. */
  async function makeIt(): Promise<void> {
    const task = await memory.tasks.create(ada, project.id, {
      title: 'Run the night shoot',
      assigneeId: barbara.userId,
      requiresReview: true,
      status: 'in_progress',
    });
    const { submission } = await memory.submissions.submit(barbara, project.id, task.id, {
      links: [CUT],
    });
    await memory.reviews.review(ada, project.id, submission.id, {
      revision: 1,
      decision: 'approve',
    });
    await memory.members.leave(barbara, project.id);
    await memory.members.leave(ken, project.id);
    await identity.unitOfWork.run(() =>
      identity.users.anonymize('dev_dennis', {
        id: '00000000-0000-7000-8000-0000000000ff',
        timezone: 'UTC',
        at: clock.now(),
      }),
    );
  }

  async function ship(): Promise<Project> {
    await makeIt();
    clock.advance({ days: 30 });
    return (await memory.lifecycle.complete(ada, project.id)).project;
  }

  async function refCodeOf(actor: Actor, of = project.id): Promise<string> {
    return (await memory.membershipRepository.getIncludingEnded(of, actor.userId))!.refCode;
  }

  /** Someone pays through Troupe, through a member's link or none, and Troupe records it. */
  async function pay(kind: IncomeKind, refCode: string | null): Promise<void> {
    const payment = stripe.pay({
      amountCents: 5_000,
      feeCents: 175,
      createdAt: clock.now(),
      metadata: paymentMetadata({
        projectId: project.id,
        kind,
        sourceKey: kind === 'pledge' ? backing : sales,
        originId: null,
        refCode,
      }),
    });
    const outcome = await memory.ledger.recordPayment(payment.id);
    if (outcome.kind === 'skipped') throw new Error(`skipped: ${outcome.reason}`);
    clock.advance({ minutes: 1 });
  }

  async function mine(actor: Actor): Promise<readonly CreditView[]> {
    return (await memory.credits.mine(actor, {})).items;
  }

  function events() {
    return [...identity.store.table<OutboxEvent>('outbox_events').values()]
      .filter(({ type }) => type === 'credit.created')
      .map(({ actorId, audience, payload }) => ({ actorId, audience, payload }));
  }

  describe('when a project ships', () => {
    it('credits its owners and members, and who left after an approved part', async () => {
      const done = await ship();

      const credited: (readonly CreditView[])[] = [];
      for (const actor of [ada, grace, linus, barbara]) credited.push(await mine(actor));
      const expected = [
        { actor: ada, roleTitle: 'Organizer' },
        { actor: grace, roleTitle: 'Editor' },
        { actor: linus, roleTitle: 'Member' },
        { actor: barbara, roleTitle: 'Runner' },
      ];
      for (const [index, { actor, roleTitle }] of expected.entries()) {
        expect(credited[index]).toEqual([
          {
            credit: {
              id: expect.any(String) as string,
              userId: actor.userId,
              projectId: project.id,
              projectTitle: 'Night Market',
              roleTitle,
              releasedOn: '2027-04-15',
              refCode: await refCodeOf(actor),
              hidden: false,
              createdAt: done.completedAt,
              updatedAt: done.completedAt,
            },
            backers: 0,
            buyers: 0,
            pageUrl: null,
          },
        ]);
      }
      // Ken left with nothing approved, Mary never agreed the terms, and Dennis is gone.
      for (const actor of [ken, mary, dennis]) expect(await mine(actor)).toEqual([]);
      expect(events()).toEqual(
        expected.map(({ actor, roleTitle }, index) => ({
          actorId: ada.userId,
          audience: { kind: 'users', userIds: [actor.userId] },
          payload: {
            creditId: credited[index]?.[0]?.credit.id,
            userId: actor.userId,
            roleTitle,
            releasedOn: '2027-04-15',
            approvedPart: actor === barbara,
          },
        })),
      );
    });

    it('credits each person once, however often it is asked to', async () => {
      const done = await ship();
      const before = await mine(grace);

      const again = await memory.unitOfWork.run(() =>
        memory.creditGranter.grant(done, systemActor(ada.userId)),
      );

      expect(again).toEqual([]);
      expect(await mine(grace)).toEqual(before);
      expect(events()).toHaveLength(4);
      await expect(memory.lifecycle.complete(ada, project.id)).rejects.toMatchObject({
        code: 'project_done',
      });
    });

    it('dates it the day the project was done, in its time zone, when the terms set no release day', async () => {
      const { project: short } = await memory.projects.create(ada, {
        title: 'Tokyo Nights',
        timezone: 'Asia/Tokyo',
      });
      await addMember(memory, short.id, linus.userId);
      const proposal = await memory.terms.propose(ada, short.id, {
        deliverables: [],
        split: [
          { userId: ada.userId, bps: 5_000 },
          { userId: linus.userId, bps: 5_000 },
        ],
      });
      await memory.terms.accept(linus, short.id, proposal.version);
      await memory.lifecycle.activate(ada, short.id);
      // 8 p.m. on March 1st in UTC is 5 a.m. on March 2nd in Tokyo.
      clock.advance({ hours: 10 });

      await memory.lifecycle.complete(ada, short.id);

      expect((await mine(linus)).map(({ credit }) => credit.releasedOn)).toEqual(['2027-03-02']);
    });

    it('keeps the title the project had when it shipped', async () => {
      await ship();
      const [credit] = await mine(grace);

      expect(credit?.credit.projectTitle).toBe('Night Market');
      expect((await memory.projects.get(grace, project.id)).project.title).toBe('Night Market');
    });
  });

  describe('counts', () => {
    it("are the backers and buyers each member's link brought, as the money page counts them", async () => {
      await pay('pledge', await refCodeOf(grace));
      await pay('pledge', await refCodeOf(grace));
      await pay('sale', await refCodeOf(ada));
      await pay('sale', null);
      await ship();

      const page = await memory.money.summary(ada, project.id);
      const members = page.currencies[0]?.members ?? [];
      for (const [actor, backers, buyers] of [
        [ada, 0, 1],
        [grace, 2, 0],
        [linus, 0, 0],
      ] as const) {
        const [credit] = await mine(actor);
        expect({ backers: credit?.backers, buyers: credit?.buyers }).toEqual({ backers, buyers });
        const row = members.find(({ userId }) => userId === actor.userId);
        expect({ backers: row?.backers, buyers: row?.buyers }).toEqual({ backers, buyers });
      }
    });

    it('grow with sales after the release', async () => {
      await ship();
      expect((await mine(grace))[0]?.buyers).toBe(0);

      await pay('sale', await refCodeOf(grace));
      await pay('sale', await refCodeOf(grace));

      expect((await mine(grace))[0]?.buyers).toBe(2);
      const [shown] = (await memory.credits.ofCreator(ada, 'grace', {})).items;
      expect(shown?.buyers).toBe(2);
    });
  });

  describe('on profiles', () => {
    it("open the project's page with the member's own link, while the page is open (#194)", async () => {
      const { url } = await memory.pages.open(ada, project.id);
      await ship();

      const [credit] = await mine(grace);
      expect(credit!.pageUrl).toBe(`${url!}?ref=${await refCodeOf(grace)}`);

      await memory.pages.close(ada, project.id);
      expect((await mine(grace))[0]!.pageUrl).toBeNull();
    });

    it('go where the profile goes: to the person, and whoever shares a project with them', async () => {
      await ship();
      const [graces] = await mine(grace);

      for (const viewer of [grace, ada, linus]) {
        expect((await memory.credits.ofCreator(viewer, 'grace', {})).items).toEqual([graces]);
      }
      // Eve shares no project with Grace, and Barbara no longer does.
      for (const viewer of [eve, barbara]) {
        await expect(memory.credits.ofCreator(viewer, 'grace', {})).rejects.toMatchObject({
          code: 'creator_not_found',
        });
      }
      await expect(memory.credits.ofCreator(ada, 'nobody', {})).rejects.toBeInstanceOf(NotFound);
    });

    it('leave out a hidden credit, which only its member still sees', async () => {
      await ship();
      const [credit] = await mine(grace);
      clock.advance({ minutes: 1 });

      const hidden = await memory.credits.setHidden(grace, credit!.credit.id, true);

      expect(hidden).toEqual({
        ...credit,
        credit: { ...credit!.credit, hidden: true, updatedAt: clock.now() },
      });
      expect(await mine(grace)).toEqual([hidden]);
      for (const viewer of [grace, ada]) {
        expect((await memory.credits.ofCreator(viewer, 'grace', {})).items).toEqual([]);
      }
      expect(logger.entries).toContainEqual(
        expect.objectContaining({
          message: 'credit hidden',
          fields: { creditId: credit!.credit.id },
        }),
      );

      const shown = await memory.credits.setHidden(grace, credit!.credit.id, false);

      expect(shown.credit.hidden).toBe(false);
      expect((await memory.credits.ofCreator(ada, 'grace', {})).items).toEqual([shown]);
    });

    it('are hidden or shown only by their member, in the web app', async () => {
      await ship();
      const [credit] = await mine(grace);
      const id = credit!.credit.id;

      for (const [actor, creditId] of [
        [ada, id],
        [grace, '00000000-0000-7000-8000-0000000000aa'],
        [grace, 'not-a-credit'],
      ] as const) {
        await expect(memory.credits.setHidden(actor, creditId, true)).rejects.toMatchObject({
          code: 'credit_not_found',
        });
      }
      const error = await memory.credits.setHidden(agent(grace), id, true).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(Forbidden);
      expect(error).toMatchObject({ code: 'agent_not_allowed' });
      expect(await mine(grace)).toEqual([credit]);
    });

    it('list the latest release first, a page at a time', async () => {
      await ship();
      const { project: earlier } = await memory.projects.create(grace, {
        title: 'Rooftop Session',
        timezone: 'UTC',
      });
      await addMember(memory, earlier.id, linus.userId);
      const proposal = await memory.terms.propose(grace, earlier.id, {
        releaseDate: '2027-01-20',
        deliverables: [],
        split: [
          { userId: grace.userId, bps: 5_000 },
          { userId: linus.userId, bps: 5_000 },
        ],
      });
      await memory.terms.accept(linus, earlier.id, proposal.version);
      await memory.lifecycle.activate(grace, earlier.id);
      await memory.lifecycle.complete(grace, earlier.id);

      const first = await memory.credits.mine(grace, { limit: 1 });
      expect(first.items.map(({ credit }) => credit.projectTitle)).toEqual(['Night Market']);
      expect(first.nextCursor).not.toBeNull();
      const second = await memory.credits.ofCreator(ada, 'grace', {
        limit: 1,
        cursor: first.nextCursor,
      });
      expect(second.items.map(({ credit }) => [credit.projectTitle, credit.roleTitle])).toEqual([
        ['Rooftop Session', 'Organizer'],
      ]);
      expect(second.nextCursor).toBeNull();

      for (const cursor of [
        'garbage',
        encodeCursor(['2027-04-15']),
        encodeCursor(['April', first.items[0]!.credit.id]),
        encodeCursor(['2027-04-15', 'not-a-credit']),
        encodeCursor([20_270_415, first.items[0]!.credit.id]),
      ]) {
        const refused = await memory.credits.mine(grace, { cursor }).catch((e: unknown) => e);
        expect(refused, cursor).toBeInstanceOf(Validation);
        expect(refused).toMatchObject({ code: 'invalid_cursor' });
      }
    });
  });

  describe('a deleted account', () => {
    it('loses its credits, and nobody else does', async () => {
      await ship();
      const adas = await mine(ada);

      expect(await memory.credits.forgetUser(grace.userId)).toBe(1);

      expect(
        await memory.creditRepository.listOf(grace.userId, {
          withHidden: true,
          after: null,
          limit: 10,
        }),
      ).toEqual([]);
      expect(await mine(ada)).toEqual(adas);
      expect(logger.entries).toContainEqual(
        expect.objectContaining({
          message: 'credits deleted',
          fields: { userId: grace.userId, deleted: 1 },
        }),
      );
      expect(await memory.credits.forgetUser(grace.userId)).toBe(0);
    });
  });
});
