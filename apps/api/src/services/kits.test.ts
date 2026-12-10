import { beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_KIT_TEXTS, type KitTemplateInput, MAX_KIT_TEXT_LENGTH } from '../domain/kits.js';
import type { Membership, Project } from '../domain/projects.js';
import type { Actor } from '../domain/users.js';
import type { OutboxEvent } from '../repositories/outbox.js';
import type { Visitor } from '../services/public-pages.js';
import { FixedClock } from '../testing/fixed-clock.js';
import { createMemoryIdentity, type MemoryIdentity, signedInAs } from '../testing/identity.js';
import { MemoryLogger } from '../testing/memory-logger.js';
import {
  campaignInput,
  launchCampaign,
  pledgeWithCard,
  readyToBack,
} from '../testing/campaigns.js';
import { addMember, createMemoryProjects, type MemoryProjects } from '../testing/projects.js';
import { SequentialIds } from '../testing/sequential-ids.js';
import { TEST_WEB_ORIGIN } from '../testing/web-origin.js';

const POST = 'https://www.youtube.com/watch?v=nightmarket';

describe('KitService', () => {
  let clock: FixedClock;
  let identity: MemoryIdentity;
  let memory: MemoryProjects;
  /** Owns the film. */
  let ada: Actor;
  /** On the film's team. */
  let grace: Actor;
  /** Joins the film where a test needs someone joining. */
  let linus: Actor;
  /** Has nothing to do with it. */
  let alan: Actor;
  let film: Project;
  let token: string;
  let adaMembership: Membership;
  let graceMembership: Membership;

  beforeEach(async () => {
    clock = new FixedClock('2026-12-01T15:00:00.000Z');
    const logger = new MemoryLogger();
    const ids = new SequentialIds();
    identity = createMemoryIdentity({ clock, ids, logger });
    memory = createMemoryProjects(identity, { clock, ids, logger });
    [ada, grace, linus, alan] = [
      await signIn('ada'),
      await signIn('grace'),
      await signIn('linus'),
      await signIn('alan'),
    ];
    ({ project: film } = await memory.projects.create(ada, {
      title: 'Night Market',
      description: 'A short film shot across two channels.',
      timezone: 'America/Toronto',
    }));
    const owner = await memory.membershipRepository.get(film.id, ada.userId);
    if (owner === null) throw new Error('ada owns the film');
    adaMembership = owner;
    graceMembership = await addMember(memory, film.id, grace.userId);
    const { url } = await memory.pages.open(ada, film.id);
    token = (url ?? '').slice(`${TEST_WEB_ORIGIN}/p/`.length);
  });

  async function signIn(name: string): Promise<Actor> {
    const result = await identity.identity.authenticate(new Headers(signedInAs(name)));
    if (!result.ok) throw new Error(`could not sign ${name} in`);
    return result.actor;
  }

  const agent = (actor: Actor): Actor => ({ ...actor, via: 'claude_code' });

  const linkOf = (membership: Membership) =>
    `${TEST_WEB_ORIGIN}/p/${token}?ref=${membership.refCode}`;

  /** Ada and Grace agree terms that release on `releaseDate`. */
  async function agreeRelease(releaseDate: string): Promise<void> {
    const proposal = await memory.terms.propose(ada, film.id, {
      notes: 'The film.',
      deliverables: [{ userId: grace.userId, description: 'Cut the film' }],
      split: [
        { userId: ada.userId, bps: 5_000 },
        { userId: grace.userId, bps: 5_000 },
      ],
      releaseDate,
    });
    await memory.terms.accept(grace, film.id, proposal.version);
  }

  function events(prefix: string) {
    return [...identity.store.table<OutboxEvent>('outbox_events').values()]
      .filter(({ type }) => type.startsWith(prefix))
      .map(({ type, actorId, via, audience, payload }) => ({
        type,
        actorId,
        via,
        audience,
        payload,
      }));
  }

  const template = (input: Partial<KitTemplateInput>): KitTemplateInput => ({
    autoDmKeyword: null,
    dmText: null,
    pitchCaption: null,
    releaseCaption: null,
    ...input,
  });

  describe('get', () => {
    it("gives every member their own link, joining members too, in the template's texts", async () => {
      const linusMembership = await addMember(memory, film.id, linus.userId, 'joining');
      const link = linkOf(adaMembership);

      expect(await memory.kits.get(ada, film.id)).toEqual({
        template: {
          projectId: film.id,
          autoDmKeyword: null,
          ...DEFAULT_KIT_TEXTS,
          updatedBy: null,
          updatedAt: null,
          version: 1,
        },
        kit: {
          autoDmKeyword: null,
          link,
          pageStatus: 'open',
          texts: {
            dmText: {
              text: DEFAULT_KIT_TEXTS.dmText.replace('{link}', link),
              written: DEFAULT_KIT_TEXTS.dmText,
              own: false,
            },
            pitchCaption: {
              text: DEFAULT_KIT_TEXTS.pitchCaption.replace('{link}', link),
              written: DEFAULT_KIT_TEXTS.pitchCaption,
              own: false,
            },
            releaseCaption: {
              text: DEFAULT_KIT_TEXTS.releaseCaption.replace('{link}', link),
              written: DEFAULT_KIT_TEXTS.releaseCaption,
              own: false,
            },
          },
          membershipId: adaMembership.id,
          refCode: adaMembership.refCode,
          releasePostUrl: null,
          releasePostedAt: null,
          via: null,
          updatedAt: null,
        },
        counts: { visits: 0, applications: 0, backers: 0 },
        releaseDate: null,
      });
      const forGrace = await memory.kits.get(agent(grace), film.id);
      expect(forGrace.kit.link).toBe(linkOf(graceMembership));
      expect(forGrace.kit.texts.dmText.text).toContain(linkOf(graceMembership));
      expect(forGrace.kit.texts.dmText.text).not.toContain(link);
      expect((await memory.kits.get(linus, film.id)).kit.link).toBe(linkOf(linusMembership));
      await expect(memory.kits.get(alan, film.id)).rejects.toMatchObject({
        code: 'project_not_found',
      });
    });

    it('has no link before the page first opens, and leaves {link} to fill in', async () => {
      const { project: draft } = await memory.projects.create(ada, { title: 'Spring' });

      const { kit } = await memory.kits.get(ada, draft.id);

      expect(kit.link).toBeNull();
      expect(kit.pageStatus).toBe('draft');
      expect(kit.texts.dmText.text).toBe(DEFAULT_KIT_TEXTS.dmText);
    });

    it("counts the visits and applications each member's own link brought", async () => {
      const runnerId = (
        await memory.roles.create(ada, film.id, {
          title: 'Runner',
          pay: { kind: 'credit' },
          videoRequired: false,
        })
      ).id;
      const visitor = (address: string, ref: string | null): Visitor => ({
        address,
        userAgent: 'Mozilla/5.0',
        ref,
        userId: null,
      });
      await memory.publicPages.view(token, visitor('203.0.113.1', graceMembership.refCode));
      await memory.publicPages.view(token, visitor('203.0.113.2', graceMembership.refCode));
      await memory.publicPages.view(token, visitor('203.0.113.3', adaMembership.refCode));
      await memory.publicPages.view(token, visitor('203.0.113.4', null));
      clock.advance({ days: 1 });
      await memory.publicPages.view(token, visitor('203.0.113.1', graceMembership.refCode));
      await memory.applications.apply(alan, token, {
        roleId: runnerId,
        ref: graceMembership.refCode,
      });
      await memory.applications.apply(linus, token, { roleId: runnerId });

      expect((await memory.kits.get(grace, film.id)).counts).toEqual({
        visits: 3,
        applications: 1,
        backers: 0,
      });
      expect((await memory.kits.get(ada, film.id)).counts).toEqual({
        visits: 1,
        applications: 0,
        backers: 0,
      });
    });

    it("counts the active pledges each member's own link brought to the campaign (#97)", async () => {
      await readyToBack(memory, film, ada, grace);
      await launchCampaign(memory, ada, film.id, campaignInput(clock.now()));
      const backer = (email: string, ref: string | null) =>
        pledgeWithCard(memory, memory.payments!, token, { email, amountCents: 500, ref });
      await backer('one@example.com', graceMembership.refCode);
      const { token: cancelled } = await backer('two@example.com', graceMembership.refCode);
      await backer('three@example.com', adaMembership.refCode);
      await backer('four@example.com', null);
      await memory.pledges.cancel(cancelled);
      // A pledge whose Checkout is still open counts for nothing yet.
      await memory.pledges.open(token, {
        email: 'five@example.com',
        amountCents: 500,
        ref: graceMembership.refCode,
      });

      expect((await memory.kits.get(grace, film.id)).counts.backers).toBe(1);
      expect((await memory.kits.get(ada, film.id)).counts.backers).toBe(1);
    });
  });

  describe('setTemplate', () => {
    it('lets owners replace the template as of its version, for every member', async () => {
      clock.advance({ minutes: 5 });

      const replaced = await memory.kits.setTemplate(
        ada,
        film.id,
        template({ autoDmKeyword: ' NIGHT ', dmText: 'Here it is: {link}', releaseCaption: ' ' }),
        1,
      );

      expect(replaced).toEqual({
        projectId: film.id,
        autoDmKeyword: 'NIGHT',
        dmText: 'Here it is: {link}',
        pitchCaption: DEFAULT_KIT_TEXTS.pitchCaption,
        releaseCaption: DEFAULT_KIT_TEXTS.releaseCaption,
        updatedBy: ada.userId,
        updatedAt: clock.now(),
        version: 2,
      });
      const { kit } = await memory.kits.get(grace, film.id);
      expect(kit.autoDmKeyword).toBe('NIGHT');
      expect(kit.texts.dmText).toEqual({
        text: `Here it is: ${kit.link}`,
        written: 'Here it is: {link}',
        own: false,
      });
      // The same template again changes nothing.
      expect(
        await memory.kits.setTemplate(
          ada,
          film.id,
          template({ autoDmKeyword: 'NIGHT', dmText: 'Here it is: {link}' }),
          2,
        ),
      ).toEqual(replaced);
      expect(events('kit.')).toEqual([
        {
          type: 'kit.template_updated',
          actorId: ada.userId,
          via: 'web',
          audience: { kind: 'everyone' },
          payload: { version: 2, fields: ['autoDmKeyword', 'dmText'] },
        },
      ]);
    });

    it('refuses an old version, anyone but an owner, an agent, and a template that is not valid', async () => {
      await memory.kits.setTemplate(ada, film.id, template({ dmText: 'DM: {link}' }), 1);

      await expect(memory.kits.setTemplate(ada, film.id, template({}), 1)).rejects.toMatchObject({
        kind: 'precondition_failed',
        code: 'stale_version',
      });
      await expect(memory.kits.setTemplate(grace, film.id, template({}), 2)).rejects.toMatchObject({
        code: 'not_allowed',
      });
      await expect(
        memory.kits.setTemplate(agent(ada), film.id, template({}), 2),
      ).rejects.toMatchObject({ code: 'agent_not_allowed' });
      await expect(memory.kits.setTemplate(alan, film.id, template({}), 2)).rejects.toMatchObject({
        code: 'project_not_found',
      });
      await expect(
        memory.kits.setTemplate(
          ada,
          film.id,
          template({
            autoDmKeyword: 'night market',
            pitchCaption: 'x'.repeat(MAX_KIT_TEXT_LENGTH + 1),
          }),
          2,
        ),
      ).rejects.toMatchObject({
        kind: 'validation',
        code: 'kit_invalid',
        fieldErrors: [
          expect.objectContaining({ path: 'autoDmKeyword', code: 'keyword_invalid' }),
          expect.objectContaining({ path: 'pitchCaption', code: 'text_too_long' }),
        ],
      });
      expect((await memory.kits.get(ada, film.id)).template.version).toBe(2);
    });
  });

  describe('updateMine', () => {
    it('lets each member rewrite their own texts, through their own Claude Code too', async () => {
      clock.advance({ minutes: 5 });

      const mine = await memory.kits.updateMine(agent(grace), film.id, {
        pitchCaption: '  Come make it with us: {link}  ',
      });

      const link = linkOf(graceMembership);
      expect(mine.kit).toMatchObject({
        texts: {
          dmText: { text: DEFAULT_KIT_TEXTS.dmText.replace('{link}', link), own: false },
          pitchCaption: {
            text: `Come make it with us: ${link}`,
            written: 'Come make it with us: {link}',
            own: true,
          },
          releaseCaption: {
            text: DEFAULT_KIT_TEXTS.releaseCaption.replace('{link}', link),
            own: false,
          },
        },
        via: 'claude_code',
        updatedAt: clock.now(),
      });
      // The template's changes reach the texts she kept, not the one she wrote.
      await memory.kits.setTemplate(
        ada,
        film.id,
        template({ dmText: 'DM: {link}', pitchCaption: 'Pitch: {link}' }),
        1,
      );
      const { kit } = await memory.kits.get(grace, film.id);
      expect(kit.texts.dmText).toEqual({ text: `DM: ${link}`, written: 'DM: {link}', own: false });
      expect(kit.texts.pitchCaption).toMatchObject({ written: 'Come make it with us: {link}' });
      // Nobody else's kit changed.
      expect((await memory.kits.get(ada, film.id)).kit.texts.pitchCaption).toEqual({
        text: `Pitch: ${linkOf(adaMembership)}`,
        written: 'Pitch: {link}',
        own: false,
      });
    });

    it("goes back to the template's text for one cleared, and changes nothing for the same", async () => {
      await memory.kits.updateMine(grace, film.id, { dmText: 'Hi! {link}', pitchCaption: 'P' });
      const before = await memory.kits.get(grace, film.id);
      clock.advance({ minutes: 5 });

      expect(await memory.kits.updateMine(agent(grace), film.id, { dmText: 'Hi! {link}' })).toEqual(
        before,
      );
      const reset = await memory.kits.updateMine(grace, film.id, {
        dmText: null,
        pitchCaption: '',
      });

      expect(reset.kit.texts.dmText).toEqual({
        text: DEFAULT_KIT_TEXTS.dmText.replace('{link}', linkOf(graceMembership)),
        written: DEFAULT_KIT_TEXTS.dmText,
        own: false,
      });
      expect(reset.kit.texts.pitchCaption.own).toBe(false);
      expect(reset.kit.updatedAt).toEqual(clock.now());
    });

    it('lets a joining member keep their own texts, and refuses a text too long or an outsider', async () => {
      await addMember(memory, film.id, linus.userId, 'joining');

      const joining = await memory.kits.updateMine(linus, film.id, { dmText: 'Hello: {link}' });

      expect(joining.kit.texts.dmText.own).toBe(true);
      await expect(
        memory.kits.updateMine(grace, film.id, {
          releaseCaption: 'x'.repeat(MAX_KIT_TEXT_LENGTH + 1),
        }),
      ).rejects.toMatchObject({
        code: 'kit_invalid',
        fieldErrors: [expect.objectContaining({ path: 'releaseCaption', code: 'text_too_long' })],
      });
      await expect(
        memory.kits.updateMine(alan, film.id, { dmText: 'Hello: {link}' }),
      ).rejects.toMatchObject({ code: 'project_not_found' });
    });
  });

  describe('release posts', () => {
    it('marks a part posted at its https link, and shows everyone who has posted', async () => {
      await agreeRelease('2026-12-12');
      const linusMembership = await addMember(memory, film.id, linus.userId, 'joining');
      clock.advance({ hours: 1 });

      const posted = await memory.kits.markReleasePosted(agent(grace), film.id, ` ${POST} `);

      expect(posted.kit).toMatchObject({
        releasePostUrl: POST,
        releasePostedAt: clock.now(),
        via: 'claude_code',
      });
      expect(posted.releaseDate).toBe('2026-12-12');
      clock.advance({ minutes: 1 });
      // The same link again keeps when it was posted.
      const again = await memory.kits.markReleasePosted(grace, film.id, POST);
      expect(again.kit.releasePostedAt).toEqual(posted.kit.releasePostedAt);
      const board = await memory.kits.releaseBoard(linus, film.id);
      expect(board.releaseDate).toBe('2026-12-12');
      expect(
        board.members.map(({ membership, user, releasePostUrl, releasePostedAt }) => ({
          membershipId: membership.id,
          userId: user.id,
          releasePostUrl,
          releasePostedAt,
        })),
      ).toEqual([
        {
          membershipId: adaMembership.id,
          userId: ada.userId,
          releasePostUrl: null,
          releasePostedAt: null,
        },
        {
          membershipId: graceMembership.id,
          userId: grace.userId,
          releasePostUrl: POST,
          releasePostedAt: posted.kit.releasePostedAt,
        },
        {
          membershipId: linusMembership.id,
          userId: linus.userId,
          releasePostUrl: null,
          releasePostedAt: null,
        },
      ]);
      expect(events('release.')).toEqual([
        {
          type: 'release.posted',
          actorId: grace.userId,
          via: 'claude_code',
          audience: { kind: 'everyone' },
          payload: { membershipId: graceMembership.id, userId: grace.userId },
        },
      ]);
    });

    it('moves the link when posted again elsewhere', async () => {
      await memory.kits.markReleasePosted(grace, film.id, POST);
      clock.advance({ minutes: 1 });

      const moved = await memory.kits.markReleasePosted(grace, film.id, 'https://example.com/p/1');

      expect(moved.kit).toMatchObject({
        releasePostUrl: 'https://example.com/p/1',
        releasePostedAt: clock.now(),
      });
      expect(events('release.posted')).toHaveLength(2);
    });

    it.each(['http://example.com/post', 'example.com/post', 'https://user:pw@example.com/post'])(
      'refuses %s, which is not an https link',
      async (url) => {
        await expect(memory.kits.markReleasePosted(grace, film.id, url)).rejects.toMatchObject({
          kind: 'validation',
          code: 'release_post_invalid',
          fieldErrors: [expect.objectContaining({ path: 'url' })],
        });
        expect((await memory.kits.get(grace, film.id)).kit.releasePostUrl).toBeNull();
      },
    );

    it('keeps who posted for everyone to read once the project is done, and changes nothing then', async () => {
      await agreeRelease('2026-12-12');
      await memory.kits.markReleasePosted(grace, film.id, POST);
      await memory.lifecycle.activate(ada, film.id);
      await memory.lifecycle.complete(ada, film.id);

      expect((await memory.kits.releaseBoard(ada, film.id)).members[1]?.releasePostUrl).toBe(POST);
      expect((await memory.kits.get(grace, film.id)).kit.releasePostUrl).toBe(POST);
      await expect(memory.kits.markReleasePosted(ada, film.id, POST)).rejects.toMatchObject({
        code: 'project_done',
      });
      await expect(memory.kits.updateMine(grace, film.id, { dmText: 'Hi' })).rejects.toMatchObject({
        code: 'project_done',
      });
      await expect(memory.kits.setTemplate(ada, film.id, template({}), 1)).rejects.toMatchObject({
        code: 'project_done',
      });
    });
  });

  describe('sweepReleaseReminders', () => {
    it("reminds each member who works on it and hasn't posted, once, from 9:00 there on the day", async () => {
      await agreeRelease('2026-12-12');
      // Not working on it yet, so not reminded.
      await addMember(memory, film.id, linus.userId, 'joining');
      await memory.kits.markReleasePosted(grace, film.id, POST);
      await memory.relayEvents();
      await memory.mail.email.clearMailbox();

      // 8:59 in Toronto on the day, then 9:00, then 23:59.
      clock.set('2026-12-12T13:59:00.000Z');
      expect(await memory.kits.sweepReleaseReminders()).toBe(0);
      clock.set('2026-12-12T14:00:00.000Z');
      expect(await memory.kits.sweepReleaseReminders()).toBe(1);
      clock.set('2026-12-13T04:59:00.000Z');
      expect(await memory.kits.sweepReleaseReminders()).toBe(0);

      expect(events('release.reminded')).toEqual([
        {
          type: 'release.reminded',
          actorId: ada.userId,
          via: 'system',
          audience: { kind: 'users', userIds: [ada.userId] },
          payload: {
            membershipId: adaMembership.id,
            userId: ada.userId,
            releaseDate: '2026-12-12',
          },
        },
      ]);
      await memory.relayEvents();
      const { items } = await memory.notifications.list(ada, { limit: 100 });
      expect(
        items
          .filter(({ notification }) => notification.type === 'release_day')
          .map(({ notification: { type, data, projectId }, actor }) => ({
            type,
            data,
            projectId,
            actor,
          })),
      ).toEqual([
        {
          type: 'release_day',
          data: { releaseDate: '2026-12-12' },
          projectId: film.id,
          actor: null,
        },
      ]);
      const mails = await memory.mail.email.mailbox();
      expect(mails.map(({ template: name, to, subject }) => ({ name, to, subject }))).toEqual([
        {
          name: 'release-day',
          to: 'ada@dev.troupe.localhost',
          subject: "It's release day for Night Market",
        },
      ]);
      expect(mails[0]?.text).toContain(
        'Today, 2026-12-12, everyone in "Night Market" posts their own part.',
      );
    });

    it('reminds a project ahead of UTC on its own day, and follows the agreement in force', async () => {
      const { project: spring } = await memory.projects.create(ada, {
        title: 'Spring',
        timezone: 'Pacific/Kiritimati',
      });
      await addMember(memory, spring.id, grace.userId);
      const proposal = await memory.terms.propose(ada, spring.id, {
        notes: 'Spring.',
        deliverables: [],
        split: [
          { userId: ada.userId, bps: 5_000 },
          { userId: grace.userId, bps: 5_000 },
        ],
        releaseDate: '2026-12-12',
      });
      await memory.terms.accept(grace, spring.id, proposal.version);
      // The film moves its release a week later.
      await agreeRelease('2026-12-12');
      await agreeRelease('2026-12-19');

      // 8:59 on the 12th at UTC+14, then 9:00.
      clock.set('2026-12-11T18:59:00.000Z');
      expect(await memory.kits.sweepReleaseReminders()).toBe(0);
      clock.set('2026-12-11T19:00:00.000Z');
      expect(await memory.kits.sweepReleaseReminders()).toBe(2);
      // 9:00 in Toronto on the 12th: the film releases on the 19th now.
      clock.set('2026-12-12T14:00:00.000Z');
      expect(await memory.kits.sweepReleaseReminders()).toBe(0);
      clock.set('2026-12-19T14:00:00.000Z');
      expect(await memory.kits.sweepReleaseReminders()).toBe(2);

      expect(
        events('release.reminded').map(({ payload }) => [
          payload.membershipId,
          payload.releaseDate,
        ]),
      ).toEqual([
        [(await memory.membershipRepository.get(spring.id, ada.userId))?.id, '2026-12-12'],
        [(await memory.membershipRepository.get(spring.id, grace.userId))?.id, '2026-12-12'],
        [adaMembership.id, '2026-12-19'],
        [graceMembership.id, '2026-12-19'],
      ]);
    });

    it('leaves alone a project that is done, and one with no release date', async () => {
      await agreeRelease('2026-12-12');
      await memory.lifecycle.activate(ada, film.id);
      await memory.lifecycle.complete(ada, film.id);
      const { project: spring } = await memory.projects.create(ada, {
        title: 'Spring',
        timezone: 'America/Toronto',
      });
      await addMember(memory, spring.id, grace.userId);

      clock.set('2026-12-12T14:00:00.000Z');

      expect(await memory.kits.sweepReleaseReminders()).toBe(0);
      expect(events('release.reminded')).toEqual([]);
    });
  });
});
