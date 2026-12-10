import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { declinedRequest, withApproval, withdrawnRequest } from '../domain/cancel-requests.js';
import type { Channel, Message } from '../domain/chat.js';
import { Forbidden, NotFound, Validation } from '../domain/errors.js';
import type { DomainEvent } from '../domain/events.js';
import { NOTIFICATION_TYPES } from '../domain/notifications.js';
import type { Project } from '../domain/projects.js';
import type { SplitLine } from '../domain/terms.js';
import type { Actor } from '../domain/users.js';
import type { OutboxEvent } from '../repositories/outbox.js';
import { openCancelRequest } from '../testing/cancel-requests.js';
import { FixedClock } from '../testing/fixed-clock.js';
import { createMemoryIdentity, type MemoryIdentity, signedInAs } from '../testing/identity.js';
import { MemoryLogger } from '../testing/memory-logger.js';
import { addMember, createMemoryProjects, type MemoryProjects } from '../testing/projects.js';
import { SequentialIds } from '../testing/sequential-ids.js';
import { TEST_WEB_ORIGIN } from '../testing/web-origin.js';

const devEmail = (name: string) => `${name}@dev.troupe.localhost`;

describe('NotificationService', () => {
  let clock: FixedClock;
  let logger: MemoryLogger;
  let identity: MemoryIdentity;
  let memory: MemoryProjects;
  /** Owns the project. */
  let ada: Actor;
  /** Members. */
  let grace: Actor;
  let linus: Actor;
  /** Not in the project. */
  let margaret: Actor;
  let project: Project;
  let general: Channel;

  beforeEach(async () => {
    clock = new FixedClock('2026-02-01T10:00:00.000Z');
    logger = new MemoryLogger();
    const ids = new SequentialIds();
    identity = createMemoryIdentity({ clock, ids, logger });
    memory = createMemoryProjects(identity, { clock, ids, logger });
    [ada, grace, linus, margaret] = [
      await signIn('ada'),
      await signIn('grace'),
      await signIn('linus'),
      await signIn('margaret'),
    ];
    for (const [actor, handle] of [
      [ada, 'ada'],
      [grace, 'grace'],
      [linus, 'linus'],
      [margaret, 'margaret'],
    ] as const) {
      const user = await identity.users.get(actor.userId);
      await identity.profiles.updateProfile(actor, user!.version, { handle });
    }
    ({ project } = await memory.projects.create(ada, { title: 'Spring launch' }));
    await addMember(memory, project.id, grace.userId);
    await addMember(memory, project.id, linus.userId);
    const [channel] = await memory.chat.channels(ada, project.id);
    general = channel!.channel;
    // What setting up the project told anyone is not what these tests are about.
    await memory.relayEvents();
    await memory.mail.email.clearMailbox();
  });

  async function signIn(name: string): Promise<Actor> {
    const result = await identity.identity.authenticate(new Headers(signedInAs(name)));
    if (!result.ok) throw new Error(`could not sign ${name} in`);
    return result.actor;
  }

  const agent = (actor: Actor): Actor => ({ ...actor, via: 'claude_code' });

  async function post(actor: Actor, body: string, channel = general): Promise<Message> {
    clock.advance({ minutes: 1 });
    return (await memory.chat.post(actor, project.id, channel.id, { body })).message;
  }

  /** The type and data of each of the actor's notifications, newest first. */
  async function inbox(actor: Actor) {
    const page = await memory.notifications.list(actor, { limit: 100 });
    return page.items.map(({ notification: { type, data } }) => ({ type, data }));
  }

  /** The emails queued so far, oldest first. */
  async function mails() {
    return (await memory.mail.email.mailbox())
      .toReversed()
      .map(({ template, to, subject, text }) => ({ template, to, subject, text }));
  }

  function outbox(type: string) {
    return [...identity.store.table<OutboxEvent>('outbox_events').values()].filter(
      (event) => event.type === type,
    );
  }

  function split(...shares: [Actor, number][]): SplitLine[] {
    return shares.map(([actor, bps]) => ({ userId: actor.userId, kind: 'share' as const, bps }));
  }

  describe('deliver', () => {
    it('tells the members a message mentions, never its author, and each once', async () => {
      const message = await post(ada, '@grace @linus @ada **Cut 2** is up');
      await memory.relayEvents();

      const mention = {
        type: 'mentioned',
        data: {
          channelId: general.id,
          messageId: message.id,
          channelKind: 'project',
          taskId: null,
        },
      };
      expect(await inbox(grace)).toEqual([mention]);
      expect(await inbox(linus)).toEqual([mention]);
      expect(await inbox(ada)).toEqual([]);
      const [{ notification, actor, project: about } = {} as never] = (
        await memory.notifications.list(grace)
      ).items;
      expect(notification).toMatchObject({
        userId: grace.userId,
        projectId: project.id,
        actorId: ada.userId,
        via: 'web',
        createdAt: message.createdAt,
        readAt: null,
      });
      expect(actor?.id).toBe(ada.userId);
      expect(about).toEqual({ id: project.id, title: 'Spring launch' });

      // Each notification reaches its own person's stream only, outside any project.
      const created = outbox('notification.created');
      expect(created.map(({ audience }) => audience)).toEqual([
        { kind: 'users', userIds: [grace.userId] },
        { kind: 'users', userIds: [linus.userId] },
      ]);
      expect(created[0]).toMatchObject({
        projectId: null,
        payload: {
          notificationId: notification.id,
          notificationType: 'mentioned',
          projectId: project.id,
        },
      });

      const emails = await mails();
      expect(emails.map(({ to, subject }) => ({ to, subject }))).toEqual([
        { to: devEmail('grace'), subject: 'ada mentioned you in Spring launch' },
        { to: devEmail('linus'), subject: 'ada mentioned you in Spring launch' },
      ]);
      expect(emails[0]?.template).toBe('mention');
      expect(emails[0]?.text).toContain(`\n${TEST_WEB_ORIGIN}/notifications\n`);
      expect(emails[0]?.text).toContain(`${TEST_WEB_ORIGIN}/settings/notifications`);
      // The message's words stay in the channel.
      expect(emails[0]?.text).not.toContain('Cut 2');

      // The same event again, as a redelivery would bring it: nobody hears twice.
      const [posted] = outbox('message.posted');
      expect(await memory.notifications.deliver(posted!)).toEqual({
        notified: 0,
        emailed: 0,
        forgotten: 0,
      });
      expect(await inbox(grace)).toEqual([mention]);
      expect(await mails()).toHaveLength(2);
      expect(logger.find('notifications delivered')?.fields).toMatchObject({
        eventType: 'message.posted',
        notified: 2,
        emailed: 2,
      });
    });

    it('tells only those an edit newly mentions, and nobody about their own Claude Code', async () => {
      const message = await post(ada, 'Cut 2 is up, @grace');
      await memory.relayEvents();
      clock.advance({ minutes: 1 });
      await memory.chat.edit(ada, project.id, general.id, message.id, 1, {
        body: 'Cut 2 is up, @grace and @linus',
      });
      await memory.relayEvents();
      // Grace's own Claude Code mentions her: she did it herself. (Its chat tools come with #29.)
      const byHerAgent: DomainEvent = {
        id: randomUUID(),
        type: 'message.posted',
        projectId: project.id,
        actorId: grace.userId,
        via: 'claude_code',
        audience: { kind: 'members' },
        payload: {
          channelId: general.id,
          kind: 'project',
          taskId: null,
          messageId: randomUUID(),
          authorId: grace.userId,
          mentions: [grace.userId],
          assetIds: [],
        },
        occurredAt: clock.now(),
      };
      expect(await memory.notifications.deliver(byHerAgent)).toMatchObject({ notified: 0 });

      expect(await inbox(grace)).toHaveLength(1);
      expect(await inbox(linus)).toEqual([
        {
          type: 'mentioned',
          data: {
            channelId: general.id,
            messageId: message.id,
            channelKind: 'project',
            taskId: null,
          },
        },
      ]);
    });

    it('tells whoever is given a task or a checklist item, unless they gave it to themselves', async () => {
      const trailer = await memory.tasks.create(ada, project.id, {
        title: 'Edit the trailer',
        assigneeId: grace.userId,
      });
      await memory.tasks.create(grace, project.id, {
        title: 'Pick the music',
        assigneeId: grace.userId,
      });
      clock.advance({ minutes: 1 });
      const renamed = await memory.tasks.update(ada, project.id, trailer.id, trailer.version, {
        title: 'Edit the teaser',
      });
      await memory.tasks.update(ada, project.id, trailer.id, renamed.version, {
        assigneeId: linus.userId,
      });
      const venue = await memory.tasks.create(ada, project.id, {
        title: 'Book the venue',
        kind: 'ops',
      });
      const item = await memory.ops.addItem(ada, project.id, venue.id, {
        text: 'Call the caterer',
        assigneeId: linus.userId,
      });
      await memory.relayEvents();

      expect(await inbox(grace)).toEqual([
        {
          type: 'task_assigned',
          data: { taskId: trailer.id, title: 'Edit the trailer', itemId: null, itemText: null },
        },
      ]);
      expect(await inbox(linus)).toEqual([
        {
          type: 'task_assigned',
          data: {
            taskId: venue.id,
            title: 'Book the venue',
            itemId: item.id,
            itemText: 'Call the caterer',
          },
        },
        {
          type: 'task_assigned',
          data: { taskId: trailer.id, title: 'Edit the teaser', itemId: null, itemText: null },
        },
      ]);
      const [first] = await mails();
      expect(first).toMatchObject({
        template: 'assignment',
        to: devEmail('grace'),
        subject: 'ada gave you a task in Spring launch',
      });
      expect(first?.text).toContain('ada gave you the task "Edit the trailer"');
      expect((await mails()).at(-1)).toMatchObject({
        subject: 'ada gave you a checklist item in Spring launch',
      });
    });

    it('tells the members yet to accept proposed terms, while the proposal is open', async () => {
      const terms = {
        startDate: '2026-04-01',
        endDate: '2026-04-30',
        deliverables: [{ userId: grace.userId, description: 'Edit the launch film' }],
        split: split([ada, 4_000], [grace, 4_000], [linus, 2_000]),
      };
      await memory.terms.propose(grace, project.id, terms);
      // Answered with a counter-offer before anyone was told: only the open one tells. Linus
      // accepts it before he is told, so he is not.
      clock.advance({ minutes: 1 });
      await memory.terms.propose(ada, project.id, { ...terms, basedOnVersion: 1 });
      await memory.terms.accept(linus, project.id, 2);
      await memory.relayEvents();

      expect(await inbox(grace)).toEqual([
        {
          type: 'terms_waiting',
          data: { proposalId: expect.any(String) as string, version: 2 },
        },
      ]);
      expect(await inbox(linus)).toEqual([]);
      expect(await inbox(ada)).toEqual([]);
      const [mail, ...others] = await mails();
      expect(others).toEqual([]);
      expect(mail).toMatchObject({
        template: 'terms-waiting',
        to: devEmail('grace'),
        subject: 'Terms for Spring launch are waiting for you',
      });
      expect(mail?.text).toContain('ada proposed terms for "Spring launch" on Troupe (version 2)');
    });

    it('asks those yet to approve about a request to cancel the project, while it is open (#99)', async () => {
      const asked = async () => {
        const request = await openCancelRequest(memory, project.id, ada.userId);
        await memory.unitOfWork.run(() =>
          memory.events.record({
            type: 'project.cancel_requested',
            projectId: project.id,
            actor: ada,
            audience: { kind: 'members' },
            payload: { requestId: request.id },
          }),
        );
        return request;
      };
      // Grace approved before anyone was told: only Linus is asked.
      const request = await asked();
      await memory.unitOfWork.run(() =>
        memory.cancelRequestRepository.update(withApproval(request, grace.userId, clock.now())!),
      );
      await memory.relayEvents();

      expect(await inbox(linus)).toEqual([
        { type: 'cancel_requested', data: { requestId: request.id } },
      ]);
      expect(await inbox(grace)).toEqual([]);
      expect(await inbox(ada)).toEqual([]);
      const [mail, ...others] = await mails();
      expect(others).toEqual([]);
      expect(mail).toMatchObject({
        template: 'cancel-requested',
        to: devEmail('linus'),
        subject: 'ada asked to cancel Spring launch',
      });

      // A request that ended before anyone was told asks nobody.
      await memory.unitOfWork.run(() =>
        memory.cancelRequestRepository.update(withdrawnRequest(request, clock.now())),
      );
      clock.advance({ minutes: 1 });
      await asked();
      await memory.unitOfWork.run(async () => {
        const open = (await memory.cancelRequestRepository.open(project.id))!;
        await memory.cancelRequestRepository.update(
          declinedRequest(open, linus.userId, clock.now()),
        );
      });
      await memory.relayEvents();
      expect(await inbox(linus)).toHaveLength(1);
      expect(await inbox(grace)).toEqual([]);
    });

    it('tells the creator invited by handle, and nobody of an invitation by address', async () => {
      const sent = await memory.invitations.create(ada, project.id, { handle: 'margaret' });
      await memory.invitations.create(ada, project.id, { email: 'newcomer@example.com' });
      await memory.relayEvents();

      expect(await inbox(margaret)).toEqual([
        { type: 'invitation_received', data: { invitationId: sent.invitation.id } },
      ]);
      const [notification] = (await memory.notifications.list(margaret)).items;
      // Not a member yet, so the project is named as the invitation names it.
      expect(notification?.project).toEqual({ id: project.id, title: 'Spring launch' });
      expect((await mails()).map(({ template, to }) => ({ template, to }))).toEqual([
        // The address invitation's own email, with its link.
        { template: 'invitation', to: 'newcomer@example.com' },
        { template: 'invitation', to: devEmail('margaret') },
      ]);
    });

    it('tells nobody of an invitation withdrawn before it was delivered', async () => {
      const sent = await memory.invitations.create(ada, project.id, { handle: 'margaret' });
      await memory.invitations.revoke(ada, project.id, sent.invitation.id);
      await memory.relayEvents();

      expect(await inbox(margaret)).toEqual([]);
      expect(await mails()).toEqual([]);
    });

    it("tells the owners of a member's suggestion while it waits, then the invitee once sent", async () => {
      const suggested = await memory.invitations.create(grace, project.id, { handle: 'margaret' });
      await memory.relayEvents();

      const suggestion = {
        type: 'invitation_suggested',
        data: { invitationId: suggested.invitation.id },
      };
      expect(await inbox(ada)).toEqual([suggestion]);
      expect(await inbox(grace)).toEqual([]);
      expect(await inbox(margaret)).toEqual([]);
      const [mail] = await mails();
      expect(mail).toMatchObject({
        template: 'invitation-suggested',
        to: devEmail('ada'),
        subject: 'grace suggested inviting someone to Spring launch',
      });
      expect(mail?.text).toContain('grace suggested inviting margaret to "Spring launch"');

      await memory.invitations.approve(ada, project.id, suggested.invitation.id);
      // Approved before its notice arrived: the owners are not told of a suggestion now sent.
      const another = await memory.invitations.create(linus, project.id, {
        email: 'x@example.com',
      });
      await memory.invitations.approve(ada, project.id, another.invitation.id);
      await memory.relayEvents();

      expect(await inbox(ada)).toEqual([suggestion]);
      expect(await inbox(margaret)).toEqual([
        { type: 'invitation_received', data: { invitationId: suggested.invitation.id } },
      ]);
    });

    describe('applications', () => {
      let token: string;
      let editorId: string;

      beforeEach(async () => {
        const current = await memory.projectRepository.get(project.id);
        await memory.projectRepository.update({ ...current!, description: 'A launch.' });
        const { url } = await memory.pages.open(ada, project.id);
        token = (url ?? '').slice(`${TEST_WEB_ORIGIN}/p/`.length);
        editorId = (
          await memory.roles.create(ada, project.id, {
            title: 'Editor',
            pay: { kind: 'credit' },
            videoRequired: false,
          })
        ).id;
        await memory.relayEvents();
      });

      it('tells the owners of an application, and the applicant once it is declined', async () => {
        const { application } = await memory.applications.apply(margaret, token, {
          roleId: editorId,
        });
        await memory.relayEvents();

        const data = { applicationId: application.id, roleId: editorId, roleTitle: 'Editor' };
        expect(await inbox(ada)).toEqual([{ type: 'application_received', data }]);
        expect(await inbox(grace)).toEqual([]);
        expect(await inbox(margaret)).toEqual([]);
        const [received] = await mails();
        expect(received).toMatchObject({
          template: 'application-received',
          to: devEmail('ada'),
          subject: 'margaret applied to Spring launch',
        });
        expect(received?.text).toContain('margaret applied for Editor in "Spring launch"');

        await memory.mail.email.clearMailbox();
        await memory.applications.decline(ada, project.id, application.id, {
          message: 'We went another way.',
        });
        await memory.relayEvents();

        expect(await inbox(margaret)).toEqual([{ type: 'application_declined', data }]);
        // Each side sees no more of the other than it may: the applicant by name, and no owner.
        const [toOwner] = (await memory.notifications.list(ada, { limit: 1 })).items;
        expect(toOwner?.actor).toMatchObject({
          id: margaret.userId,
          displayName: 'margaret',
          handle: null,
          avatarUrl: null,
        });
        const [toApplicant] = (await memory.notifications.list(margaret, { limit: 1 })).items;
        expect(toApplicant).toMatchObject({ actor: null, project: { title: 'Spring launch' } });
        const [declined] = await mails();
        expect(declined).toMatchObject({
          template: 'application-declined',
          to: devEmail('margaret'),
          subject: 'Your application to Spring launch',
        });
        expect(declined?.text).toContain(
          `"Spring launch" didn't pick you for Editor this time. They left you a message.`,
        );
        // The message is read in the app, as a message's words always are.
        expect(declined?.text).not.toContain('another way');
      });

      it('tells nobody of an application closed before it was delivered', async () => {
        const { application } = await memory.applications.apply(margaret, token, {
          roleId: editorId,
        });
        await memory.applications.withdraw(margaret, application.id);
        await memory.relayEvents();

        expect(await inbox(ada)).toEqual([]);
        expect(await mails()).toEqual([]);
      });

      it('tells the applicant they were accepted, and by whom, while they are in it (#94)', async () => {
        const { application } = await memory.applications.apply(margaret, token, {
          roleId: editorId,
        });
        await memory.relayEvents();
        await memory.mail.email.clearMailbox();

        await memory.applications.accept(ada, project.id, application.id);
        await memory.relayEvents();

        const data = { applicationId: application.id, roleId: editorId, roleTitle: 'Editor' };
        expect(await inbox(margaret)).toEqual([{ type: 'application_accepted', data }]);
        // They are in the project now, where they see who is.
        const [toApplicant] = (await memory.notifications.list(margaret, { limit: 1 })).items;
        expect(toApplicant?.actor).toMatchObject({ id: ada.userId, displayName: 'ada' });
        const [accepted] = await mails();
        expect(accepted).toMatchObject({
          template: 'application-accepted',
          to: devEmail('margaret'),
          subject: 'Your application to Spring launch was accepted',
        });
        expect(accepted?.text).toContain('ada picked you for Editor in "Spring launch" on Troupe.');
      });

      it('tells nobody accepted who left before it was delivered', async () => {
        const { application } = await memory.applications.apply(margaret, token, {
          roleId: editorId,
        });
        await memory.relayEvents();
        await memory.mail.email.clearMailbox();

        await memory.applications.accept(ada, project.id, application.id);
        await memory.members.leave(margaret, project.id);
        await memory.relayEvents();

        expect(await inbox(margaret)).toEqual([]);
        expect(await mails()).toEqual([]);
      });
    });

    it("reminds a settled-up source's receiver from Troupe, linking to the project's settle-ups (#100)", async () => {
      const reminded: DomainEvent = {
        id: randomUUID(),
        type: 'settle_up.reminded',
        projectId: project.id,
        actorId: grace.userId,
        via: 'system',
        audience: { kind: 'users', userIds: [grace.userId] },
        payload: { sourceKey: 'adsense', label: 'AdSense', month: '2027-02', userId: grace.userId },
        occurredAt: clock.now(),
      };
      expect(await memory.notifications.deliver(reminded)).toEqual({
        notified: 1,
        emailed: 1,
        forgotten: 0,
      });

      expect(await inbox(grace)).toEqual([
        {
          type: 'settle_up_due',
          data: { sourceKey: 'adsense', label: 'AdSense', month: '2027-02' },
        },
      ]);
      const [{ actor } = {} as never] = (await memory.notifications.list(grace)).items;
      expect(actor).toBeNull();
      const [email] = await mails();
      expect(email).toMatchObject({
        to: devEmail('grace'),
        subject: 'What did AdSense bring in during February 2027?',
        template: 'settle-up-due',
      });
      expect(email?.text).toContain(`\n${TEST_WEB_ORIGIN}/projects/${project.id}/settle-ups\n`);
      expect(await inbox(ada)).toEqual([]);
    });

    it('leaves out members who left before it was delivered, and people outside the project', async () => {
      await post(ada, '@grace @linus @margaret Cut 2 is up');
      await memory.members.leave(linus, project.id);
      await memory.relayEvents();

      expect(await inbox(grace)).toHaveLength(1);
      expect(await inbox(linus)).toEqual([]);
      expect(await inbox(margaret)).toEqual([]);
    });

    it('forgets what a member who left was told, and all of a deleted account', async () => {
      await post(ada, '@grace @linus Cut 2 is up');
      await memory.relayEvents();
      await memory.notifications.updatePreferences(grace, [
        { type: 'mentioned', inApp: true, email: false },
      ]);

      await memory.members.leave(linus, project.id);
      await memory.relayEvents();
      expect(await inbox(linus)).toEqual([]);
      expect(await inbox(grace)).toHaveLength(1);

      const deleted: DomainEvent = {
        id: randomUUID(),
        type: 'user.deleted',
        projectId: null,
        actorId: grace.userId,
        via: 'system',
        audience: { kind: 'users', userIds: [grace.userId] },
        payload: { userId: grace.userId },
        occurredAt: clock.now(),
      };
      expect(await memory.notifications.deliver(deleted)).toEqual({
        notified: 0,
        emailed: 0,
        forgotten: 1,
      });
      expect(await inbox(grace)).toEqual([]);
      expect((await memory.notifications.preferences(grace)).every(({ email }) => email)).toBe(
        true,
      );
    });

    it("follows each person's choice: in the app, by email, both or neither", async () => {
      await memory.notifications.updatePreferences(grace, [
        { type: 'mentioned', inApp: false, email: true },
      ]);
      await memory.notifications.updatePreferences(linus, [
        { type: 'mentioned', inApp: true, email: false },
      ]);
      await post(ada, '@grace @linus Cut 2 is up');
      await memory.relayEvents();

      expect(await inbox(grace)).toEqual([]);
      expect(await inbox(linus)).toHaveLength(1);
      expect((await mails()).map(({ to }) => to)).toEqual([devEmail('grace')]);

      // Neither: nothing at all. Other types keep theirs.
      await memory.notifications.updatePreferences(grace, [
        { type: 'mentioned', inApp: false, email: false },
      ]);
      await post(ada, '@grace Cut 3 is up');
      await memory.tasks.create(ada, project.id, { title: 'Grade', assigneeId: grace.userId });
      await memory.relayEvents();
      expect((await inbox(grace)).map(({ type }) => type)).toEqual(['task_assigned']);
      expect((await mails()).map(({ to }) => to)).toEqual([devEmail('grace'), devEmail('grace')]);
    });

    it('emails a verified address only, and tells no deleted account', async () => {
      const unverified = randomUUID();
      await identity.users.provision({
        id: unverified,
        clerkUserId: `user_${unverified}`,
        email: 'unverified@example.com',
        emailVerified: false,
        displayName: 'Unverified',
        avatarUrl: null,
        timezone: 'UTC',
        clerkUpdatedAt: null,
        createdAt: clock.now(),
      });
      await addMember(memory, project.id, unverified);
      await memory.tasks.create(ada, project.id, { title: 'Grade', assigneeId: unverified });
      await memory.relayEvents();

      expect(await inbox({ userId: unverified, via: 'web' })).toHaveLength(1);
      expect(await mails()).toEqual([]);
    });
  });

  describe('inbox', () => {
    async function threeMentions(): Promise<string[]> {
      for (const body of ['@grace One', '@grace Two', '@grace Three']) await post(ada, body);
      await memory.relayEvents();
      return (await memory.notifications.list(grace)).items.map(
        ({ notification }) => notification.id,
      );
    }

    it('lists newest first a page at a time, unread ones alone if asked', async () => {
      const [three, two, one] = await threeMentions();

      const first = await memory.notifications.list(grace, { limit: 2 });
      expect(first.items.map(({ notification }) => notification.id)).toEqual([three, two]);
      const rest = await memory.notifications.list(grace, { limit: 2, cursor: first.nextCursor });
      expect(rest.items.map(({ notification }) => notification.id)).toEqual([one]);
      expect(rest.nextCursor).toBeNull();

      await memory.notifications.markRead(grace, two!);
      const unread = await memory.notifications.list(grace, { unreadOnly: true });
      expect(unread.items.map(({ notification }) => notification.id)).toEqual([three, one]);
      await expect(memory.notifications.list(grace, { cursor: 'nonsense' })).rejects.toMatchObject({
        code: 'invalid_cursor',
      });
    });

    it('shows the project by its title now, and who did it', async () => {
      await threeMentions();
      const current = await memory.projectRepository.get(project.id);
      await memory.projectRepository.update({ ...current!, title: 'Summer launch' });

      const [view] = (await memory.notifications.list(grace)).items;
      expect(view?.project).toEqual({ id: project.id, title: 'Summer launch' });
      expect(view?.actor?.displayName).toBe('ada');
    });

    it('counts and marks read, one, all, or all up to the newest seen', async () => {
      const [three, two, one] = await threeMentions();
      expect(await memory.notifications.unreadCount(grace)).toBe(3);

      clock.advance({ minutes: 1 });
      await memory.notifications.markRead(grace, one!);
      const readAt = clock.now();
      clock.advance({ minutes: 1 });
      await memory.notifications.markRead(grace, one!);
      const [, , oldest] = (await memory.notifications.list(grace)).items;
      expect(oldest?.notification.readAt).toEqual(readAt);
      expect(await memory.notifications.unreadCount(grace)).toBe(2);

      // Up to the newest seen: a newer one stays unread.
      expect(await memory.notifications.markAllRead(grace, { notificationId: two! })).toBe(1);
      expect(await memory.notifications.unreadCount(grace)).toBe(1);
      expect(await memory.notifications.markAllRead(grace)).toBe(1);
      expect(await memory.notifications.unreadCount(grace)).toBe(0);
      expect(three).toBeDefined();
    });

    it("answers someone else's notification, or none, as not found", async () => {
      const [three] = await threeMentions();
      for (const id of [three!, randomUUID(), 'nope']) {
        await expect(memory.notifications.markRead(linus, id)).rejects.toThrow(NotFound);
        await expect(
          memory.notifications.markAllRead(linus, { notificationId: id }),
        ).rejects.toMatchObject({ code: 'notification_not_found' });
      }
      expect(await memory.notifications.unreadCount(grace)).toBe(1 + 2);
    });

    it("is the person's own, never their Claude Code's", async () => {
      const [three] = await threeMentions();
      const calls = [
        () => memory.notifications.list(agent(grace)),
        () => memory.notifications.unreadCount(agent(grace)),
        () => memory.notifications.markRead(agent(grace), three!),
        () => memory.notifications.markAllRead(agent(grace)),
        () => memory.notifications.preferences(agent(grace)),
        () =>
          memory.notifications.updatePreferences(agent(grace), [
            { type: 'mentioned', inApp: false, email: false },
          ]),
      ];
      for (const call of calls) {
        await expect(call()).rejects.toThrow(Forbidden);
        await expect(call()).rejects.toMatchObject({ code: 'agent_not_allowed' });
      }
    });
  });

  describe('preferences', () => {
    it('shows every type, and changes only the types given', async () => {
      expect(await memory.notifications.preferences(grace)).toEqual(
        NOTIFICATION_TYPES.map((type) => ({ type, inApp: true, email: true })),
      );

      const changed = await memory.notifications.updatePreferences(grace, [
        { type: 'mentioned', inApp: true, email: false },
        { type: 'terms_waiting', inApp: false, email: true },
      ]);
      expect(changed.filter(({ inApp, email }) => !inApp || !email)).toEqual([
        { type: 'mentioned', inApp: true, email: false },
        { type: 'terms_waiting', inApp: false, email: true },
      ]);
      await memory.notifications.updatePreferences(grace, [
        { type: 'mentioned', inApp: true, email: true },
      ]);
      expect(
        (await memory.notifications.preferences(grace)).filter(
          ({ inApp, email }) => !inApp || !email,
        ),
      ).toEqual([{ type: 'terms_waiting', inApp: false, email: true }]);
      // Linus's are his own.
      expect((await memory.notifications.preferences(linus)).every(({ email }) => email)).toBe(
        true,
      );
      expect(
        logger.entries
          .filter(({ message }) => message === 'notification preferences changed')
          .map(({ fields }) => fields),
      ).toEqual([{ types: ['mentioned', 'terms_waiting'] }, { types: ['mentioned'] }]);
    });

    it('refuses no type, an unknown one, or one twice', async () => {
      for (const items of [
        [],
        [{ type: 'digest', inApp: true, email: true }],
        [
          { type: 'mentioned', inApp: true, email: true },
          { type: 'mentioned', inApp: true, email: false },
        ],
      ]) {
        await expect(memory.notifications.updatePreferences(grace, items)).rejects.toThrow(
          Validation,
        );
      }
      expect((await memory.notifications.preferences(grace)).every(({ email }) => email)).toBe(
        true,
      );
    });
  });
});
