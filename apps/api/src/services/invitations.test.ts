import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { Conflict, Forbidden, Gone, InvalidState, NotFound, Validation } from '../domain/errors.js';
import { INVITATION_TTL_MS, MAX_MEMBERS, MAX_OPEN_INVITATIONS } from '../domain/invitations.js';
import { encodeCursor } from '../domain/pagination.js';
import type { Project } from '../domain/projects.js';
import type { Actor } from '../domain/users.js';
import type { OutboxEvent } from '../repositories/outbox.js';
import { FixedClock } from '../testing/fixed-clock.js';
import { createMemoryIdentity, type MemoryIdentity, signedInAs } from '../testing/identity.js';
import { MemoryLogger } from '../testing/memory-logger.js';
import { addMember, createMemoryProjects, type MemoryProjects } from '../testing/projects.js';
import { SequentialIds } from '../testing/sequential-ids.js';
import { TEST_WEB_ORIGIN } from '../testing/web-origin.js';
import { hashSecretToken } from './secret-tokens.js';

/** Development users sign in with this address (see DevIdentityProvider), verified. */
const devEmail = (name: string) => `${name}@dev.troupe.localhost`;

describe('InvitationService', () => {
  let clock: FixedClock;
  let identity: MemoryIdentity;
  let memory: MemoryProjects;
  /** Owns the project, with the handle `ada`. */
  let ada: Actor;
  /** Has the handle `grace`; not in the project. */
  let grace: Actor;
  /** Has no handle; not in the project. */
  let linus: Actor;
  let project: Project;

  beforeEach(async () => {
    clock = new FixedClock('2026-02-01T10:00:00.000Z');
    const logger = new MemoryLogger();
    const ids = new SequentialIds();
    identity = createMemoryIdentity({ clock, ids, logger });
    memory = createMemoryProjects(identity, { clock, ids, logger });
    [ada, grace, linus] = [await signIn('ada'), await signIn('grace'), await signIn('linus')];
    await giveHandle(ada, 'ada');
    await giveHandle(grace, 'grace');
    ({ project } = await memory.projects.create(ada, { title: 'Spring launch' }));
  });

  async function signIn(name: string): Promise<Actor> {
    const result = await identity.identity.authenticate(new Headers(signedInAs(name)));
    if (!result.ok) throw new Error(`could not sign ${name} in`);
    return result.actor;
  }

  async function giveHandle(actor: Actor, handle: string): Promise<void> {
    const user = await identity.users.get(actor.userId);
    await identity.profiles.updateProfile(actor, user!.version, { handle });
  }

  /** Another account with this address, verified or not, signed in on the web. */
  async function accountWith(email: string, emailVerified: boolean): Promise<Actor> {
    const id = randomUUID();
    await identity.users.provision({
      id,
      clerkUserId: `user_${id}`,
      email,
      emailVerified,
      displayName: 'Someone',
      avatarUrl: null,
      timezone: 'UTC',
      clerkUpdatedAt: null,
      createdAt: clock.now(),
    });
    return { userId: id, via: 'web' };
  }

  function events() {
    return [...identity.store.table<OutboxEvent>('outbox_events').values()]
      .filter(
        ({ type }) =>
          type.startsWith('invitation.') || ['member.joining', 'member.joined'].includes(type),
      )
      .map(({ type, audience, payload }) => ({ type, audience, payload }));
  }

  /** The emails queued so far, oldest first. */
  async function mails() {
    return (await memory.mail.email.mailbox()).toReversed();
  }

  /** The token in the link of the newest email. */
  async function lastToken(): Promise<string> {
    const [newest] = await memory.mail.email.mailbox();
    const token = /#token=([\w-]+)/.exec(newest?.text ?? '')?.[1];
    if (token === undefined) throw new Error('the newest email has no link with a token');
    return token;
  }

  async function members(): Promise<string[]> {
    const listed = await memory.members.list(ada, project.id);
    return listed.map(({ user, membership }) => `${user.displayName}:${membership.role}`);
  }

  async function markDone(): Promise<void> {
    const current = await memory.projectRepository.get(project.id);
    await memory.projectRepository.update({ ...current!, status: 'done' });
  }

  describe('create', () => {
    it("sends an owner's invitation by handle at once; its creator hears through notifications", async () => {
      const view = await memory.invitations.create(ada, project.id, { handle: '@Grace' });

      expect(view.invitation).toMatchObject({
        projectId: project.id,
        inviteeUserId: grace.userId,
        inviteeEmail: null,
        invitedBy: ada.userId,
        approvedBy: ada.userId,
        status: 'pending',
        tokenHash: null,
        expiresAt: new Date(clock.now().getTime() + INVITATION_TTL_MS),
        respondedAt: null,
      });
      expect(view.invitee?.id).toBe(grace.userId);
      expect(view.sender?.id).toBe(ada.userId);
      expect(view.suggester).toBeNull();
      expect(view.project).toEqual({ id: project.id, title: 'Spring launch' });

      expect(events()).toEqual([
        {
          type: 'invitation.sent',
          audience: { kind: 'owners' },
          payload: { invitationId: view.invitation.id, status: 'pending' },
        },
      ]);
      expect(
        (await memory.invitations.listMine(grace)).map(({ invitation }) => invitation.id),
      ).toEqual([view.invitation.id]);
      // Not emailed here: the invitee's notifications (#25) email them, if they keep that on.
      expect(await mails()).toEqual([]);

      await memory.relayEvents();
      const [mail, ...rest] = await mails();
      expect(rest).toEqual([]);
      expect(mail).toMatchObject({
        template: 'invitation',
        to: devEmail('grace'),
        subject: 'ada invited you to Spring launch on Troupe',
      });
      // Invitations by handle wait in the app; there is no token to carry.
      expect(mail?.text).toContain(`\n${TEST_WEB_ORIGIN}/invitations\n`);
      expect(mail?.text).toContain('It is open until 2026-02-15.');
    });

    it('sends an invitation by email with a link whose token only the email holds', async () => {
      const view = await memory.invitations.create(ada, project.id, {
        email: ' Newcomer@Example.com ',
      });

      expect(view.invitation.inviteeEmail).toBe('newcomer@example.com');
      expect(view.invitee).toBeNull();
      const [mail] = await mails();
      expect(mail?.to).toBe('newcomer@example.com');
      const token = await lastToken();
      expect(mail?.text).toContain(`${TEST_WEB_ORIGIN}/invitations/claim#token=${token}`);
      expect(view.invitation.tokenHash).toBe(hashSecretToken(token));
      expect(token).toHaveLength(43);
    });

    it("makes a member's invitation a suggestion, for the owners to approve", async () => {
      await addMember(memory, project.id, linus.userId);

      const view = await memory.invitations.create(linus, project.id, { handle: 'grace' });

      expect(view.invitation).toMatchObject({
        status: 'suggested',
        invitedBy: linus.userId,
        approvedBy: null,
        tokenHash: null,
      });
      expect(view.sender).toBeNull();
      expect(view.suggester?.id).toBe(linus.userId);
      expect(await mails()).toEqual([]);
      expect(events()).toEqual([
        {
          type: 'invitation.suggested',
          audience: { kind: 'owners' },
          payload: { invitationId: view.invitation.id, status: 'suggested' },
        },
      ]);
      // Not the invitee's to answer yet.
      expect(await memory.invitations.listMine(grace)).toEqual([]);
      await expect(memory.invitations.accept(grace, view.invitation.id)).rejects.toThrow(NotFound);
    });

    it.each([
      ['yourself by handle', { handle: 'ada' }, 'invite_self'],
      ['yourself by address', { email: 'ADA@dev.troupe.localhost' }, 'invite_self'],
    ])('refuses to invite %s', async (_name, input, code) => {
      await expect(memory.invitations.create(ada, project.id, input)).rejects.toMatchObject({
        code,
      });
    });

    it('refuses someone already in the project, or already invited', async () => {
      await addMember(memory, project.id, grace.userId);
      await expect(
        memory.invitations.create(ada, project.id, { handle: 'grace' }),
      ).rejects.toMatchObject({ code: 'already_member' });

      await memory.invitations.create(ada, project.id, { email: 'newcomer@example.com' });
      const again = memory.invitations.create(ada, project.id, { email: 'NEWCOMER@example.com' });
      await expect(again).rejects.toThrow(Conflict);
      await expect(
        memory.invitations.create(ada, project.id, { email: 'newcomer@example.com' }),
      ).rejects.toMatchObject({ code: 'invitation_exists' });
    });

    it('refuses an unknown handle, input that names nobody, and callers outside the project', async () => {
      await expect(
        memory.invitations.create(ada, project.id, { handle: 'nobody_here' }),
      ).rejects.toMatchObject({ code: 'creator_not_found' });
      await expect(memory.invitations.create(ada, project.id, {})).rejects.toThrow(Validation);
      await expect(
        memory.invitations.create(ada, project.id, { email: 'not an address' }),
      ).rejects.toMatchObject({ code: 'invitation_invalid' });
      await expect(
        memory.invitations.create(linus, project.id, { handle: 'grace' }),
      ).rejects.toMatchObject({ code: 'project_not_found' });
      await expect(
        memory.invitations.create({ ...ada, via: 'claude_code' }, project.id, { handle: 'grace' }),
      ).rejects.toMatchObject({ code: 'agent_not_allowed' });
    });

    it(`keeps a project to ${MAX_OPEN_INVITATIONS} open invitations and ${MAX_MEMBERS} members`, async () => {
      for (let index = 0; index < MAX_OPEN_INVITATIONS; index += 1) {
        await memory.invitations.create(ada, project.id, { email: `creator${index}@example.com` });
      }
      await expect(
        memory.invitations.create(ada, project.id, { email: 'one-more@example.com' }),
      ).rejects.toMatchObject({ code: 'too_many_invitations' });

      const full = (await memory.projects.create(ada, { title: 'Full house' })).project;
      for (let index = 1; index < MAX_MEMBERS; index += 1) {
        await addMember(memory, full.id, randomUUID());
      }
      await expect(
        memory.invitations.create(ada, full.id, { handle: 'grace' }),
      ).rejects.toMatchObject({ code: 'project_full' });
    });

    it('changes nothing in a done project', async () => {
      await markDone();
      await expect(
        memory.invitations.create(ada, project.id, { handle: 'grace' }),
      ).rejects.toMatchObject({ code: 'project_done' });
    });
  });

  describe('approve', () => {
    async function suggestion(): Promise<string> {
      await addMember(memory, project.id, linus.userId);
      const view = await memory.invitations.create(linus, project.id, {
        email: 'newcomer@example.com',
      });
      return view.invitation.id;
    }

    it("sends a member's suggestion, open for two weeks from the approval", async () => {
      const id = await suggestion();
      clock.advance({ days: 3 });

      const view = await memory.invitations.approve(ada, project.id, id);

      expect(view.invitation).toMatchObject({
        status: 'pending',
        invitedBy: linus.userId,
        approvedBy: ada.userId,
        expiresAt: new Date(clock.now().getTime() + INVITATION_TTL_MS),
      });
      expect(view.sender?.id).toBe(ada.userId);
      expect(view.suggester?.id).toBe(linus.userId);
      const [mail] = await mails();
      expect(mail).toMatchObject({
        to: 'newcomer@example.com',
        subject: 'ada invited you to Spring launch on Troupe',
      });
      expect(view.invitation.tokenHash).toBe(hashSecretToken(await lastToken()));
      expect(events().map(({ type }) => type)).toEqual(['invitation.suggested', 'invitation.sent']);
    });

    it('is for owners only, and only for a suggestion still open', async () => {
      const id = await suggestion();
      await expect(memory.invitations.approve(linus, project.id, id)).rejects.toMatchObject({
        code: 'not_allowed',
      });
      await memory.invitations.approve(ada, project.id, id);
      await expect(memory.invitations.approve(ada, project.id, id)).rejects.toMatchObject({
        code: 'invitation_pending',
      });

      const lapsed = (
        await memory.invitations.create(linus, project.id, { email: 'late@example.com' })
      ).invitation.id;
      clock.advance({ ms: INVITATION_TTL_MS });
      await expect(memory.invitations.approve(ada, project.id, lapsed)).rejects.toThrow(Gone);
    });

    it('refuses a suggestion for someone who joined in the meantime', async () => {
      await addMember(memory, project.id, linus.userId);
      const { invitation } = await memory.invitations.create(linus, project.id, {
        handle: 'grace',
      });
      await addMember(memory, project.id, grace.userId);

      await expect(
        memory.invitations.approve(ada, project.id, invitation.id),
      ).rejects.toMatchObject({ code: 'already_member' });
    });

    it("finds only the project's own invitations", async () => {
      const id = await suggestion();
      const other = (await memory.projects.create(ada, { title: 'Other' })).project;
      await expect(memory.invitations.approve(ada, other.id, id)).rejects.toMatchObject({
        code: 'invitation_not_found',
      });
      await expect(memory.invitations.approve(ada, project.id, 'not-an-id')).rejects.toThrow(
        NotFound,
      );
    });
  });

  describe('revoke and resend', () => {
    it('withdraws an open invitation, after which its link no longer works', async () => {
      const { invitation } = await memory.invitations.create(ada, project.id, {
        email: 'newcomer@example.com',
      });
      const token = await lastToken();

      const view = await memory.invitations.revoke(ada, project.id, invitation.id);

      expect(view.invitation.status).toBe('revoked');
      await expect(memory.invitations.preview(token)).rejects.toMatchObject({
        code: 'invitation_revoked',
      });
      await expect(memory.invitations.revoke(ada, project.id, invitation.id)).rejects.toThrow(
        InvalidState,
      );
      expect(events().at(-1)).toEqual({
        type: 'invitation.revoked',
        audience: { kind: 'owners' },
        payload: { invitationId: invitation.id, status: 'revoked' },
      });
      // A withdrawn invitation does not stop a new one.
      await memory.invitations.create(ada, project.id, { email: 'newcomer@example.com' });
    });

    it('sends again with a new link and a new expiry; the old link stops working', async () => {
      const { invitation } = await memory.invitations.create(ada, project.id, {
        email: 'newcomer@example.com',
      });
      const first = await lastToken();
      clock.advance({ days: 5 });

      const view = await memory.invitations.resend(ada, project.id, invitation.id);

      const second = await lastToken();
      expect(second).not.toBe(first);
      expect(view.invitation.expiresAt).toEqual(
        new Date(clock.now().getTime() + INVITATION_TTL_MS),
      );
      expect(await mails()).toHaveLength(2);
      await expect(memory.invitations.preview(first)).rejects.toThrow(NotFound);
      expect((await memory.invitations.preview(second)).projectTitle).toBe('Spring launch');
    });

    it('reopens an expired invitation, within the limit of open ones', async () => {
      const { invitation } = await memory.invitations.create(ada, project.id, {
        handle: 'grace',
      });
      clock.advance({ ms: INVITATION_TTL_MS });
      expect(await memory.invitations.expireDue()).toBe(1);

      const view = await memory.invitations.resend(ada, project.id, invitation.id);

      expect(view.invitation.status).toBe('pending');
      await memory.invitations.accept(grace, invitation.id);
      expect(await members()).toEqual(['ada:owner', 'grace:joining']);
    });

    it('refuses to resend a suggestion or an answered invitation, and members may not', async () => {
      await addMember(memory, project.id, linus.userId);
      const suggested = await memory.invitations.create(linus, project.id, { handle: 'grace' });
      await expect(
        memory.invitations.resend(ada, project.id, suggested.invitation.id),
      ).rejects.toMatchObject({ code: 'invitation_suggested' });
      await expect(
        memory.invitations.resend(linus, project.id, suggested.invitation.id),
      ).rejects.toThrow(Forbidden);
      await expect(
        memory.invitations.revoke(linus, project.id, suggested.invitation.id),
      ).rejects.toThrow(Forbidden);
    });
  });

  describe('accept and decline', () => {
    it('joins the project as someone joining, once (#94)', async () => {
      const { invitation } = await memory.invitations.create(ada, project.id, {
        handle: 'grace',
      });
      clock.advance({ hours: 1 });

      const view = await memory.invitations.accept(grace, invitation.id);

      expect(view.invitation).toMatchObject({ status: 'accepted', respondedAt: clock.now() });
      // They see the plan and the work once terms that name them are agreed.
      expect(await members()).toEqual(['ada:owner', 'grace:joining']);
      const membership = await memory.membershipRepository.get(project.id, grace.userId);
      expect(events().slice(-2)).toEqual([
        {
          type: 'invitation.accepted',
          audience: { kind: 'members' },
          payload: { invitationId: invitation.id, status: 'accepted' },
        },
        {
          type: 'member.joining',
          audience: { kind: 'everyone' },
          payload: {
            membershipId: membership!.id,
            userId: grace.userId,
            invitationId: invitation.id,
          },
        },
      ]);
      expect(await memory.invitations.listMine(grace)).toEqual([]);
      await expect(memory.invitations.accept(grace, invitation.id)).rejects.toMatchObject({
        code: 'invitation_accepted',
      });
    });

    it('is only for the invitee, on the web', async () => {
      const { invitation } = await memory.invitations.create(ada, project.id, {
        handle: 'grace',
      });
      await expect(memory.invitations.accept(linus, invitation.id)).rejects.toMatchObject({
        code: 'invitation_not_found',
      });
      await expect(memory.invitations.decline(ada, invitation.id)).rejects.toThrow(NotFound);
      await expect(
        memory.invitations.accept({ ...grace, via: 'claude_code' }, invitation.id),
      ).rejects.toMatchObject({ code: 'agent_not_allowed' });
    });

    it('brings back someone who left on their old membership, with their referral code', async () => {
      const before = await addMember(memory, project.id, grace.userId);
      // Whether the page shows them (#92) is chosen again on coming back.
      await memory.members.showOnPage(grace, project.id, true);
      await memory.members.leave(grace, project.id);
      const { invitation } = await memory.invitations.create(ada, project.id, {
        handle: 'grace',
      });

      await memory.invitations.accept(grace, invitation.id);

      expect(await memory.membershipRepository.get(project.id, grace.userId)).toEqual({
        ...before,
        role: 'joining',
        showOnPage: false,
        joinedAt: clock.now(),
        leftAt: null,
      });
    });

    it('refuses a lapsed invitation as gone, and a full or done project', async () => {
      const lapsed = await memory.invitations.create(ada, project.id, { handle: 'grace' });
      clock.advance({ ms: INVITATION_TTL_MS });
      const error = await memory.invitations
        .accept(grace, lapsed.invitation.id)
        .catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(Gone);
      expect(error).toMatchObject({ code: 'invitation_expired' });

      await memory.invitations.expireDue();
      const fresh = await memory.invitations.create(ada, project.id, { handle: 'grace' });
      for (let index = 1; index < MAX_MEMBERS; index += 1) {
        await addMember(memory, project.id, randomUUID());
      }
      await expect(memory.invitations.accept(grace, fresh.invitation.id)).rejects.toMatchObject({
        code: 'project_full',
      });
    });

    it('refuses to join a done project', async () => {
      const { invitation } = await memory.invitations.create(ada, project.id, {
        handle: 'grace',
      });
      await markDone();
      await expect(memory.invitations.accept(grace, invitation.id)).rejects.toMatchObject({
        code: 'project_done',
      });
    });

    it('turns an invitation down, after which the owners may invite again', async () => {
      const { invitation } = await memory.invitations.create(ada, project.id, {
        handle: 'grace',
      });

      const view = await memory.invitations.decline(grace, invitation.id);

      expect(view.invitation).toMatchObject({ status: 'declined', respondedAt: clock.now() });
      expect(events().at(-1)).toEqual({
        type: 'invitation.declined',
        audience: { kind: 'owners' },
        payload: { invitationId: invitation.id, status: 'declined' },
      });
      await expect(memory.invitations.accept(grace, invitation.id)).rejects.toMatchObject({
        code: 'invitation_declined',
      });
      await memory.invitations.create(ada, project.id, { handle: 'grace' });
    });
  });

  describe('email links: preview and claim', () => {
    async function inviteLinus(): Promise<{ id: string; token: string }> {
      const { invitation } = await memory.invitations.create(ada, project.id, {
        email: devEmail('linus'),
      });
      return { id: invitation.id, token: await lastToken() };
    }

    it('shows what a link is for without ids, and the address only as a hint', async () => {
      const { token } = await inviteLinus();

      expect(await memory.invitations.preview(token)).toEqual({
        projectTitle: 'Spring launch',
        inviterName: 'ada',
        emailHint: 'l…@dev.troupe.localhost',
        expiresAt: new Date(clock.now().getTime() + INVITATION_TTL_MS),
      });
      await expect(memory.invitations.preview('x'.repeat(43))).rejects.toMatchObject({
        code: 'invitation_not_found',
      });
    });

    it('attaches the invitation to the user with that verified address, who then answers it', async () => {
      const { id, token } = await inviteLinus();

      const claimed = await memory.invitations.claim(linus, token);
      expect(claimed.invitation).toMatchObject({ id, inviteeUserId: linus.userId });
      expect(claimed.invitee?.id).toBe(linus.userId);
      // Claiming again changes nothing.
      expect((await memory.invitations.claim(linus, token)).invitation).toEqual(claimed.invitation);
      expect(
        (await memory.invitations.listMine(linus)).map(({ invitation }) => invitation.id),
      ).toEqual([id]);

      await memory.invitations.accept(linus, id);
      expect(await members()).toEqual(['ada:owner', 'linus:joining']);
    });

    it('refuses a user whose address differs or is not verified, and a second claimant', async () => {
      const { token } = await inviteLinus();

      await expect(memory.invitations.claim(grace, token)).rejects.toMatchObject({
        code: 'email_mismatch',
      });
      const unverified = await accountWith(devEmail('linus'), false);
      await expect(memory.invitations.claim(unverified, token)).rejects.toMatchObject({
        code: 'email_unverified',
      });

      await memory.invitations.claim(linus, token);
      // Another account with the same verified address cannot take it over.
      const twin = await accountWith(devEmail('linus'), true);
      await expect(memory.invitations.claim(twin, token)).rejects.toMatchObject({
        code: 'invitation_claimed',
      });
    });

    it('refuses an expired link as gone', async () => {
      const { token } = await inviteLinus();
      clock.advance({ ms: INVITATION_TTL_MS });
      await expect(memory.invitations.preview(token)).rejects.toThrow(Gone);
      await expect(memory.invitations.claim(linus, token)).rejects.toThrow(Gone);
    });
  });

  describe('lists', () => {
    it("lists a project's invitations to its members, newest first, by status, a page at a time", async () => {
      await addMember(memory, project.id, linus.userId);
      const first = await memory.invitations.create(ada, project.id, { email: 'a@example.com' });
      const second = await memory.invitations.create(linus, project.id, {
        email: 'b@example.com',
      });
      const third = await memory.invitations.create(ada, project.id, { handle: 'grace' });

      const page = await memory.invitations.listForProject(linus, project.id, { limit: 2 });
      expect(page.items.map(({ invitation }) => invitation.id)).toEqual([
        third.invitation.id,
        second.invitation.id,
      ]);
      const next = await memory.invitations.listForProject(linus, project.id, {
        limit: 2,
        cursor: page.nextCursor,
      });
      // Lists show no link: only an owner who just sent an invitation, with email off, gets one.
      expect(next).toEqual({ items: [{ ...first, link: undefined }], nextCursor: null });
      expect(next.items[0]).not.toHaveProperty('link');
      const suggested = await memory.invitations.listForProject(ada, project.id, {
        status: 'suggested',
      });
      expect(suggested.items).toEqual([{ ...second, link: undefined }]);

      await expect(memory.invitations.listForProject(grace, project.id)).rejects.toThrow(NotFound);
      await expect(
        memory.invitations.listForProject(ada, project.id, { cursor: encodeCursor([1]) }),
      ).rejects.toMatchObject({ code: 'invalid_cursor' });
    });

    it("leaves lapsed invitations out of the invitee's list before the sweep runs", async () => {
      await memory.invitations.create(ada, project.id, { handle: 'grace' });
      clock.advance({ ms: INVITATION_TTL_MS });
      expect(await memory.invitations.listMine(grace)).toEqual([]);
    });
  });

  describe('expireDue', () => {
    it('closes open invitations past their expiry and tells the owners', async () => {
      await addMember(memory, project.id, linus.userId);
      const sent = await memory.invitations.create(ada, project.id, { handle: 'grace' });
      const suggested = await memory.invitations.create(linus, project.id, {
        email: 'newcomer@example.com',
      });
      clock.advance({ days: 1 });
      const later = await memory.invitations.create(ada, project.id, { email: 'x@example.com' });
      clock.advance({ ms: INVITATION_TTL_MS - 1 });

      expect(await memory.invitations.expireDue()).toBe(2);
      expect(await memory.invitations.expireDue()).toBe(0);

      const statuses = await memory.invitations.listForProject(ada, project.id);
      expect(statuses.items.map(({ invitation }) => [invitation.id, invitation.status])).toEqual([
        [later.invitation.id, 'pending'],
        [suggested.invitation.id, 'expired'],
        [sent.invitation.id, 'expired'],
      ]);
      expect(events().filter(({ type }) => type === 'invitation.expired')).toEqual([
        {
          type: 'invitation.expired',
          audience: { kind: 'owners' },
          payload: { invitationId: sent.invitation.id },
        },
        {
          type: 'invitation.expired',
          audience: { kind: 'owners' },
          payload: { invitationId: suggested.invitation.id },
        },
      ]);
      await expect(memory.invitations.accept(grace, sent.invitation.id)).rejects.toThrow(Gone);
    });
  });
});
