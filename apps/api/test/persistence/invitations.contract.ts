import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { Conflict, NotFound } from '../../src/domain/errors.js';
import type { Invitation } from '../../src/domain/invitations.js';
import type { Project } from '../../src/domain/projects.js';
import type { InvitationRepository } from '../../src/repositories/invitations.js';
import type { MembershipRepository, ProjectRepository } from '../../src/repositories/projects.js';
import { UnitOfWorkRequiredError, type UnitOfWork } from '../../src/repositories/unit-of-work.js';
import type { UserRepository } from '../../src/repositories/users.js';

export interface InvitationHarness {
  readonly invitations: InvitationRepository;
  readonly projects: ProjectRepository;
  readonly memberships: MembershipRepository;
  /** For the users that invitations point at. */
  readonly users: UserRepository;
  readonly uow: UnitOfWork;
}

/** The contract every invitation store passes. `create` returns an empty store for each test. */
export function invitationContract(name: string, create: () => Promise<InvitationHarness>): void {
  describe(`InvitationRepository contract (${name})`, () => {
    let invitations: InvitationRepository;
    let projects: ProjectRepository;
    let memberships: MembershipRepository;
    let users: UserRepository;
    let uow: UnitOfWork;
    const at = new Date('2026-03-01T09:00:00.000Z');
    const expiry = new Date('2026-03-15T09:00:00.000Z');
    let sequence = 0;
    let codes = 0;

    beforeEach(async () => {
      ({ invitations, projects, memberships, users, uow } = await create());
    });

    /** Time-ordered ids, like production's UUIDv7 ones. */
    function nextId(): string {
      sequence += 1;
      return `00000000-0000-7000-8000-${sequence.toString(16).padStart(12, '0')}`;
    }

    async function user(): Promise<string> {
      const id = randomUUID();
      await users.provision({
        id,
        clerkUserId: `user_${id}`,
        email: null,
        emailVerified: false,
        displayName: 'Creator',
        avatarUrl: null,
        timezone: 'UTC',
        clerkUpdatedAt: null,
        createdAt: at,
      });
      return id;
    }

    async function project(ownerId: string): Promise<Project> {
      const created: Project = {
        id: nextId(),
        title: 'Spring launch',
        description: null,
        pitchVideoUrl: null,
        plan: null,
        pageStatus: 'draft',
        pageToken: null,
        pageOpenedAt: null,
        pageClosedAt: null,
        timezone: 'Europe/London',
        status: 'forming',
        activatedAt: null,
        completedAt: null,
        cancelledAt: null,
        createdBy: ownerId,
        createdAt: at,
        updatedAt: at,
        version: 1,
      };
      await projects.insert(created);
      codes += 1;
      await memberships.insert({
        id: randomUUID(),
        projectId: created.id,
        userId: ownerId,
        role: 'owner',
        roleId: null,
        refCode: `INV${String(codes).padStart(5, '2')}`,
        showOnPage: false,
        joinedAt: at,
        leftAt: null,
      });
      return created;
    }

    /** An owner and their project. */
    async function setup(): Promise<{ projectId: string; ownerId: string }> {
      const ownerId = await user();
      return { projectId: (await project(ownerId)).id, ownerId };
    }

    /** A pending invitation from the owner; pass an invitee (a user id or an address). */
    function invitation(
      projectId: string,
      ownerId: string,
      overrides: Partial<Invitation>,
    ): Invitation {
      return {
        id: nextId(),
        projectId,
        inviteeUserId: null,
        inviteeEmail: null,
        invitedBy: ownerId,
        approvedBy: ownerId,
        status: 'pending',
        tokenHash: null,
        expiresAt: expiry,
        createdAt: at,
        updatedAt: at,
        respondedAt: null,
        ...overrides,
      };
    }

    async function expectExists(promise: Promise<unknown>): Promise<void> {
      const error = await promise.then(
        () => null,
        (caught: unknown) => caught,
      );
      expect(error).toBeInstanceOf(Conflict);
      expect((error as Conflict).code).toBe('invitation_exists');
    }

    it('stores an invitation and finds it by id and by the hash of its token', async () => {
      const { projectId, ownerId } = await setup();
      const sent = invitation(projectId, ownerId, {
        inviteeEmail: 'grace@example.com',
        tokenHash: 'a'.repeat(64),
      });

      await invitations.insert(sent);

      expect(await invitations.get(sent.id)).toEqual(sent);
      expect(await invitations.getByTokenHash('a'.repeat(64))).toEqual(sent);
      expect(await invitations.get(randomUUID())).toBeNull();
      expect(await invitations.getByTokenHash('b'.repeat(64))).toBeNull();
    });

    it('keeps one open invitation per person and project, by user and by address', async () => {
      const { projectId, ownerId } = await setup();
      const other = await project(ownerId);
      const grace = await user();
      await invitations.insert(invitation(projectId, ownerId, { inviteeUserId: grace }));
      await invitations.insert(
        invitation(projectId, ownerId, { inviteeEmail: 'linus@example.com' }),
      );

      await expectExists(
        invitations.insert(
          invitation(projectId, ownerId, {
            inviteeUserId: grace,
            status: 'suggested',
            approvedBy: null,
          }),
        ),
      );
      await expectExists(
        invitations.insert(invitation(projectId, ownerId, { inviteeEmail: 'linus@example.com' })),
      );

      // Closed invitations, and other projects, do not count.
      await invitations.insert(
        invitation(projectId, ownerId, { inviteeUserId: grace, status: 'declined' }),
      );
      await invitations.insert(invitation(other.id, ownerId, { inviteeUserId: grace }));
      await invitations.insert(
        invitation(other.id, ownerId, { inviteeEmail: 'linus@example.com' }),
      );
      expect(await invitations.countOpen(projectId)).toBe(2);
      expect(await invitations.countOpen(other.id)).toBe(2);
    });

    it('saves a change, and refuses an invitation that does not exist', async () => {
      const { projectId, ownerId } = await setup();
      const grace = await user();
      const sent = invitation(projectId, ownerId, { inviteeEmail: 'grace@example.com' });
      await invitations.insert(sent);
      const answered: Invitation = {
        ...sent,
        inviteeUserId: grace,
        status: 'accepted',
        tokenHash: 'c'.repeat(64),
        respondedAt: expiry,
        updatedAt: expiry,
      };

      await invitations.update(answered);

      expect(await invitations.get(sent.id)).toEqual(answered);
      await expect(invitations.update({ ...answered, id: randomUUID() })).rejects.toThrow(NotFound);
    });

    it('refuses a claim that would give someone a second open invitation', async () => {
      const { projectId, ownerId } = await setup();
      const grace = await user();
      await invitations.insert(invitation(projectId, ownerId, { inviteeUserId: grace }));
      const byEmail = invitation(projectId, ownerId, { inviteeEmail: 'grace@example.com' });
      await invitations.insert(byEmail);

      await expectExists(invitations.update({ ...byEmail, inviteeUserId: grace }));

      expect(await invitations.get(byEmail.id)).toEqual(byEmail);
    });

    it('counts and finds only open invitations: suggested or pending', async () => {
      const { projectId, ownerId } = await setup();
      const grace = await user();
      const suggested = invitation(projectId, ownerId, {
        inviteeUserId: grace,
        status: 'suggested',
        approvedBy: null,
      });
      const pending = invitation(projectId, ownerId, { inviteeEmail: 'linus@example.com' });
      await invitations.insert(suggested);
      await invitations.insert(pending);
      await invitations.insert(
        invitation(projectId, ownerId, { inviteeEmail: 'ada@example.com', status: 'revoked' }),
      );
      await invitations.insert(
        invitation(projectId, ownerId, { inviteeEmail: 'alan@example.com', status: 'expired' }),
      );

      expect(await invitations.countOpen(projectId)).toBe(2);
      expect(await invitations.countOpen(randomUUID())).toBe(0);
      expect(await invitations.findOpen(projectId, { userId: grace })).toEqual(suggested);
      expect(await invitations.findOpen(projectId, { email: 'linus@example.com' })).toEqual(
        pending,
      );
      expect(await invitations.findOpen(projectId, { email: 'ada@example.com' })).toBeNull();
      expect(await invitations.findOpen(randomUUID(), { userId: grace })).toBeNull();
    });

    it("lists a project's invitations newest first, by status, a page at a time", async () => {
      const { projectId, ownerId } = await setup();
      const rows: Invitation[] = [];
      for (const [index, status] of (
        ['pending', 'declined', 'pending', 'revoked'] as const
      ).entries()) {
        const row = invitation(projectId, ownerId, {
          inviteeEmail: `creator${index}@example.com`,
          status,
        });
        await invitations.insert(row);
        rows.push(row);
      }
      const elsewhere = await project(ownerId);
      await invitations.insert(
        invitation(elsewhere.id, ownerId, { inviteeEmail: 'elsewhere@example.com' }),
      );
      const newest = rows.toReversed();

      const all = { status: null, after: null, limit: 2 };
      expect(await invitations.listForProject(projectId, all)).toEqual(newest.slice(0, 3));
      expect(await invitations.listForProject(projectId, { ...all, after: newest[1]!.id })).toEqual(
        newest.slice(2),
      );
      expect(
        await invitations.listForProject(projectId, { ...all, status: 'pending', limit: 10 }),
      ).toEqual([rows[2], rows[0]]);
    });

    it('lists the pending invitations addressed to a user, newest first, in every project', async () => {
      const { projectId, ownerId } = await setup();
      const grace = await user();
      const first = invitation(projectId, ownerId, { inviteeUserId: grace });
      await invitations.insert(first);
      const second = invitation((await project(ownerId)).id, ownerId, { inviteeUserId: grace });
      await invitations.insert(second);
      const suggestedProject = await project(ownerId);
      await invitations.insert(
        invitation(suggestedProject.id, ownerId, {
          inviteeUserId: grace,
          status: 'suggested',
          approvedBy: null,
        }),
      );
      await invitations.insert(
        invitation((await project(ownerId)).id, ownerId, {
          inviteeUserId: grace,
          status: 'declined',
        }),
      );
      await invitations.insert(invitation(projectId, ownerId, { inviteeUserId: await user() }));

      expect(await invitations.listPendingForUser(grace)).toEqual([second, first]);
      expect(await invitations.listPendingForUser(randomUUID())).toEqual([]);
    });

    it('expires open invitations past their expiry, soonest first, a batch at a time', async () => {
      const { projectId, ownerId } = await setup();
      const now = new Date('2026-03-20T09:00:00.000Z');
      const soonest = invitation(projectId, ownerId, {
        inviteeEmail: 'a@example.com',
        expiresAt: new Date('2026-03-10T09:00:00.000Z'),
      });
      const exactlyNow = invitation(projectId, ownerId, {
        inviteeEmail: 'b@example.com',
        status: 'suggested',
        approvedBy: null,
        expiresAt: now,
      });
      const between = invitation(projectId, ownerId, {
        inviteeEmail: 'c@example.com',
        expiresAt: new Date('2026-03-15T09:00:00.000Z'),
      });
      const notYet = invitation(projectId, ownerId, {
        inviteeEmail: 'd@example.com',
        expiresAt: new Date('2026-03-20T09:00:00.001Z'),
      });
      const closed = invitation(projectId, ownerId, {
        inviteeEmail: 'e@example.com',
        status: 'declined',
        expiresAt: new Date('2026-03-01T09:00:00.000Z'),
      });
      for (const row of [exactlyNow, between, soonest, notYet, closed]) {
        await invitations.insert(row);
      }
      const expired = (row: Invitation): Invitation => ({
        ...row,
        status: 'expired',
        updatedAt: now,
      });

      await expect(invitations.expireDue(now, 10)).rejects.toThrow(UnitOfWorkRequiredError);
      expect(await uow.run(() => invitations.expireDue(now, 2))).toEqual(
        [soonest, between].map(expired),
      );
      expect(await uow.run(() => invitations.expireDue(now, 2))).toEqual([expired(exactlyNow)]);
      expect(await uow.run(() => invitations.expireDue(now, 2))).toEqual([]);

      expect(await invitations.get(soonest.id)).toEqual(expired(soonest));
      expect(await invitations.get(notYet.id)).toEqual(notYet);
      expect(await invitations.get(closed.id)).toEqual(closed);
      expect(await invitations.countOpen(projectId)).toBe(1);
    });

    it('goes with its project when the project is deleted', async () => {
      const { projectId, ownerId } = await setup();
      const kept = await project(ownerId);
      const gone = invitation(projectId, ownerId, { inviteeEmail: 'grace@example.com' });
      const stays = invitation(kept.id, ownerId, { inviteeEmail: 'grace@example.com' });
      await invitations.insert(gone);
      await invitations.insert(stays);

      await projects.delete(projectId);

      expect(await invitations.get(gone.id)).toBeNull();
      expect(await invitations.get(stays.id)).toEqual(stays);
    });

    it('lists and deletes the invitations to an address, in any case, newest first (#58)', async () => {
      const { projectId, ownerId } = await setup();
      const other = await project(ownerId);
      const first = invitation(projectId, ownerId, {
        inviteeEmail: 'Grace@Example.com',
        status: 'declined',
      });
      const second = invitation(other.id, ownerId, { inviteeEmail: 'grace@example.com' });
      const someoneElse = invitation(projectId, ownerId, { inviteeEmail: 'linus@example.com' });
      const byAccount = invitation(projectId, ownerId, { inviteeUserId: await user() });
      for (const row of [first, second, someoneElse, byAccount]) await invitations.insert(row);

      expect(await invitations.listForEmail('grace@example.com')).toEqual([second, first]);
      expect(await invitations.listForEmail('nobody@example.com')).toEqual([]);

      expect(await invitations.deleteForEmail('grace@example.com')).toBe(2);
      expect(await invitations.listForEmail('grace@example.com')).toEqual([]);
      expect(await invitations.get(someoneElse.id)).toEqual(someoneElse);
      expect(await invitations.get(byAccount.id)).toEqual(byAccount);
      expect(await invitations.deleteForEmail('grace@example.com')).toBe(0);
    });

    it('deletes invitations closed before a time, by their last change, never open ones (#58)', async () => {
      const { projectId, ownerId } = await setup();
      const cutoff = new Date('2026-06-01T09:00:00.000Z');
      const before = new Date(cutoff.getTime() - 1);
      const declined = invitation(projectId, ownerId, {
        inviteeEmail: 'a@example.com',
        status: 'declined',
        updatedAt: before,
      });
      const revoked = invitation(projectId, ownerId, {
        inviteeEmail: 'b@example.com',
        status: 'revoked',
        updatedAt: before,
      });
      const expired = invitation(projectId, ownerId, {
        inviteeEmail: 'c@example.com',
        status: 'expired',
        updatedAt: before,
      });
      const closedAtCutoff = invitation(projectId, ownerId, {
        inviteeEmail: 'd@example.com',
        status: 'declined',
        updatedAt: cutoff,
      });
      const pending = invitation(projectId, ownerId, { inviteeEmail: 'e@example.com' });
      const suggested = invitation(projectId, ownerId, {
        inviteeEmail: 'f@example.com',
        status: 'suggested',
        approvedBy: null,
      });
      for (const row of [declined, revoked, expired, closedAtCutoff, pending, suggested]) {
        await invitations.insert(row);
      }

      expect(await invitations.purgeClosedBefore(cutoff)).toBe(3);
      for (const gone of [declined, revoked, expired]) {
        expect(await invitations.get(gone.id)).toBeNull();
      }
      for (const kept of [closedAtCutoff, pending, suggested]) {
        expect(await invitations.get(kept.id)).toEqual(kept);
      }
      expect(await invitations.purgeClosedBefore(cutoff)).toBe(0);
    });
  });
}
