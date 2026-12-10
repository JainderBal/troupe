import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  type Notification,
  type NotificationDataByType,
  NOTIFICATION_TYPES,
  type NotificationType,
} from '../../src/domain/notifications.js';
import type { Project } from '../../src/domain/projects.js';
import type { InboxQuery, NotificationRepository } from '../../src/repositories/notifications.js';
import type { ProjectRepository } from '../../src/repositories/projects.js';
import type { UserRepository } from '../../src/repositories/users.js';

export interface NotificationHarness {
  readonly notifications: NotificationRepository;
  /** For the projects and people that notifications point at. */
  readonly projects: ProjectRepository;
  readonly users: UserRepository;
}

/** The contract every notification store passes. `create` returns an empty store for each test. */
export function notificationContract(
  name: string,
  create: () => Promise<NotificationHarness>,
): void {
  describe(`NotificationRepository contract (${name})`, () => {
    let notifications: NotificationRepository;
    let projects: ProjectRepository;
    let users: UserRepository;
    const at = new Date('2026-03-01T09:00:00.000Z');
    const minutes = (count: number) => new Date(at.getTime() + count * 60_000);
    let sequence = 0;

    beforeEach(async () => {
      ({ notifications, projects, users } = await create());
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

    async function project(createdBy: string, title = 'Spring launch'): Promise<string> {
      const created: Project = {
        id: nextId(),
        title,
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
        createdBy,
        createdAt: at,
        updatedAt: at,
        version: 1,
      };
      await projects.insert(created);
      return created.id;
    }

    function notification(
      userId: string,
      actorId: string,
      projectId: string | null,
      overrides: Partial<Pick<Notification, 'eventId' | 'createdAt' | 'readAt'>> = {},
    ): Notification {
      return {
        id: nextId(),
        userId,
        eventId: randomUUID(),
        type: 'mentioned',
        data: {
          channelId: randomUUID(),
          messageId: randomUUID(),
          channelKind: 'project',
          taskId: null,
        },
        projectId,
        actorId,
        via: 'claude_code',
        createdAt: at,
        readAt: null,
        ...overrides,
      };
    }

    async function insert(...rows: Notification[]): Promise<void> {
      for (const row of rows) expect(await notifications.insert(row)).toBe(true);
    }

    const inbox = (overrides: Partial<InboxQuery> = {}): InboxQuery => ({
      unreadOnly: false,
      before: null,
      limit: 10,
      ...overrides,
    });

    const ids = (rows: readonly Notification[]) => rows.map(({ id }) => id);

    it('stores a notification as it was given, for its person only', async () => {
      const [ada, grace] = [await user(), await user()];
      const projectId = await project(ada);
      const row: Notification = {
        ...notification(grace, ada, projectId),
        type: 'task_assigned',
        data: { taskId: randomUUID(), title: 'Edit the trailer', itemId: null, itemText: null },
      };
      await insert(row);

      expect(await notifications.get(grace, row.id)).toEqual(row);
      expect(await notifications.get(ada, row.id)).toBeNull();
      expect(await notifications.get(grace, randomUUID())).toBeNull();
      // About no project, such as one day an account's own news.
      const free = notification(grace, ada, null);
      await insert(free);
      expect(await notifications.get(grace, free.id)).toEqual(free);
    });

    it('keeps one notification per person per event, so a redelivered event adds none', async () => {
      const [ada, grace, linus] = [await user(), await user(), await user()];
      const projectId = await project(ada);
      const first = notification(grace, ada, projectId);
      await insert(first);

      expect(await notifications.insert({ ...first, id: nextId() })).toBe(false);
      // The same event tells someone else.
      expect(await notifications.insert({ ...first, id: nextId(), userId: linus })).toBe(true);
      expect(ids(await notifications.list(grace, inbox()))).toEqual([first.id]);
    });

    it('lists newest first, ties by id, only unread ones if asked, in pages', async () => {
      const [ada, grace] = [await user(), await user()];
      const projectId = await project(ada);
      const oldest = notification(grace, ada, projectId, { createdAt: minutes(1) });
      const read = notification(grace, ada, projectId, {
        createdAt: minutes(2),
        readAt: minutes(3),
      });
      const tied = notification(grace, ada, projectId, { createdAt: minutes(4) });
      const tiedLater = notification(grace, ada, projectId, { createdAt: minutes(4) });
      await insert(oldest, read, tiedLater, tied, notification(ada, grace, projectId));

      expect(ids(await notifications.list(grace, inbox()))).toEqual([
        tiedLater.id,
        tied.id,
        read.id,
        oldest.id,
      ]);
      expect(ids(await notifications.list(grace, inbox({ unreadOnly: true })))).toEqual([
        tiedLater.id,
        tied.id,
        oldest.id,
      ]);
      // A page is `limit + 1` long, so the caller can tell another follows.
      expect(ids(await notifications.list(grace, inbox({ limit: 1 })))).toEqual([
        tiedLater.id,
        tied.id,
      ]);
      expect(ids(await notifications.list(grace, inbox({ before: tiedLater, limit: 1 })))).toEqual([
        tied.id,
        read.id,
      ]);
      expect(
        ids(await notifications.list(grace, inbox({ before: tied, unreadOnly: true }))),
      ).toEqual([oldest.id]);
      expect(await notifications.countUnread(grace)).toBe(3);
      expect(await notifications.countUnread(randomUUID())).toBe(0);
    });

    it('marks one read once, keeping when it was first read', async () => {
      const [ada, grace] = [await user(), await user()];
      const projectId = await project(ada);
      const row = notification(grace, ada, projectId);
      await insert(row);

      expect(await notifications.markRead(grace, row.id, minutes(5))).toBe(true);
      expect(await notifications.markRead(grace, row.id, minutes(9))).toBe(true);
      expect((await notifications.get(grace, row.id))?.readAt).toEqual(minutes(5));
      // Someone else's, or none at all.
      expect(await notifications.markRead(ada, row.id, minutes(9))).toBe(false);
      expect(await notifications.markRead(grace, randomUUID(), minutes(9))).toBe(false);
      expect(await notifications.countUnread(grace)).toBe(0);
    });

    it('marks every unread one read, or those up to one, the read ones keeping their time', async () => {
      const [ada, grace] = [await user(), await user()];
      const projectId = await project(ada);
      const older = notification(grace, ada, projectId, { createdAt: minutes(1) });
      const seen = notification(grace, ada, projectId, { createdAt: minutes(2) });
      const readBefore = notification(grace, ada, projectId, {
        createdAt: minutes(2),
        readAt: minutes(2),
      });
      const newer = notification(grace, ada, projectId, { createdAt: minutes(3) });
      const others = notification(ada, grace, projectId, { createdAt: minutes(1) });
      await insert(older, seen, readBefore, newer, others);

      // `readBefore` has a higher id at the same time as `seen`, so it is past it.
      expect(await notifications.markAllRead(grace, seen, minutes(10))).toBe(2);
      const unread = await notifications.list(grace, inbox({ unreadOnly: true }));
      expect(ids(unread)).toEqual([newer.id]);
      expect((await notifications.get(grace, readBefore.id))?.readAt).toEqual(minutes(2));

      expect(await notifications.markAllRead(grace, null, minutes(11))).toBe(1);
      expect((await notifications.get(grace, newer.id))?.readAt).toEqual(minutes(11));
      expect(await notifications.markAllRead(grace, null, minutes(12))).toBe(0);
      expect(await notifications.countUnread(ada)).toBe(1);
    });

    it("forgets a member's notifications about one project, and all of a person's", async () => {
      const [ada, grace] = [await user(), await user()];
      const [left, stayed] = [await project(ada), await project(ada)];
      const aboutLeft = notification(grace, ada, left);
      const aboutStayed = notification(grace, ada, stayed);
      const adas = notification(ada, grace, left);
      await insert(aboutLeft, aboutStayed, adas);
      await notifications.savePreferences(
        grace,
        [{ type: 'mentioned', inApp: false, email: false }],
        at,
      );

      expect(await notifications.deleteForMember(left, grace)).toBe(1);
      expect(ids(await notifications.list(grace, inbox()))).toEqual([aboutStayed.id]);
      expect(ids(await notifications.list(ada, inbox()))).toEqual([adas.id]);

      expect(await notifications.deleteForUser(grace)).toBe(1);
      expect(await notifications.list(grace, inbox())).toEqual([]);
      expect(await notifications.preferences(grace)).toEqual([]);
      expect(ids(await notifications.list(ada, inbox()))).toEqual([adas.id]);
    });

    it('purges what happened before a time, read or not, and goes with its project', async () => {
      const [ada, grace] = [await user(), await user()];
      const [kept, doomed] = [await project(ada), await project(ada, 'Doomed')];
      const old = notification(grace, ada, kept, { createdAt: minutes(1), readAt: minutes(1) });
      const oldUnread = notification(grace, ada, kept, { createdAt: minutes(2) });
      const fresh = notification(grace, ada, kept, { createdAt: minutes(3) });
      await insert(
        old,
        oldUnread,
        fresh,
        notification(grace, ada, doomed, { createdAt: minutes(4) }),
      );

      expect(await notifications.purgeBefore(minutes(3))).toBe(2);
      await projects.delete(doomed);
      expect(ids(await notifications.list(grace, inbox()))).toEqual([fresh.id]);
    });

    it('keeps every type, and a choice for each', async () => {
      const [ada, grace] = [await user(), await user()];
      const projectId = await project(ada);
      const samples: { readonly [T in NotificationType]: NotificationDataByType[T] } = {
        invitation_received: { invitationId: randomUUID() },
        invitation_suggested: { invitationId: randomUUID() },
        mentioned: {
          channelId: randomUUID(),
          messageId: randomUUID(),
          channelKind: 'lane',
          taskId: null,
        },
        task_assigned: { taskId: randomUUID(), title: 'Cut', itemId: null, itemText: null },
        terms_waiting: { proposalId: randomUUID(), version: 2 },
        application_received: {
          applicationId: randomUUID(),
          roleId: randomUUID(),
          roleTitle: 'Editor',
        },
        application_declined: {
          applicationId: randomUUID(),
          roleId: randomUUID(),
          roleTitle: null,
        },
        release_day: { releaseDate: '2027-03-12' },
        application_accepted: {
          applicationId: randomUUID(),
          roleId: randomUUID(),
          roleTitle: 'Runner',
        },
        submission_approved: {
          submissionId: randomUUID(),
          taskId: randomUUID(),
          title: 'Cut the trailer',
          revision: 2,
        },
        changes_requested: {
          submissionId: randomUUID(),
          taskId: randomUUID(),
          title: 'Cut the trailer',
          revision: 1,
        },
        reconciliation_mismatch: { reconciliationId: randomUUID(), mismatches: 2 },
        payout_account_needed: { agreementVersion: 1 },
        campaign_ended: { campaignId: randomUUID(), outcome: 'funded' },
        cancel_requested: { requestId: randomUUID() },
        project_cancelled: { campaignId: randomUUID(), by: 'ship_by_rule' },
        ship_by_warning: { shipBy: '2027-06-09', cancelOn: '2027-06-16' },
        contribution_requested: {
          costId: randomUUID(),
          contributionId: randomUUID(),
          purpose: 'Studio rental',
          amountCents: 10_000,
          currency: 'usd',
          payBy: '2027-03-12',
        },
        contribution_reminder: {
          costId: randomUUID(),
          contributionId: randomUUID(),
          purpose: 'Studio rental',
          amountCents: 10_000,
          currency: 'cad',
          payBy: '2027-03-12',
        },
        cost_release_held: {
          costId: randomUUID(),
          purpose: 'Studio rental',
          amountCents: 20_000,
          currency: 'usd',
          holdUntil: '2027-03-19',
        },
        cost_receipt_overdue: { costId: randomUUID(), purpose: 'Studio rental', buyerId: ada },
        payout_proposed: {
          payoutId: randomUUID(),
          number: 1,
          statementVersion: 2,
          heldCents: 90_000,
          currency: 'usd',
        },
        payout_held: {
          payoutId: randomUUID(),
          transferId: randomUUID(),
          amountCents: 45_000,
          currency: 'usd',
        },
        settle_up_due: { sourceKey: 'adsense', label: 'AdSense', month: '2027-03' },
      };
      for (const type of NOTIFICATION_TYPES) {
        const row = { ...notification(grace, ada, projectId), type, data: samples[type] };
        await insert(row as Notification);
        expect(await notifications.get(grace, row.id)).toEqual(row);
      }

      const every = NOTIFICATION_TYPES.map((type) => ({ type, inApp: false, email: true }));
      await notifications.savePreferences(grace, every, at);
      expect(await notifications.preferences(grace)).toHaveLength(NOTIFICATION_TYPES.length);
    });

    it("saves a person's choice per type, changing only the types given", async () => {
      const [ada, grace] = [await user(), await user()];
      expect(await notifications.preferences(ada)).toEqual([]);

      await notifications.savePreferences(
        ada,
        [
          { type: 'mentioned', inApp: true, email: false },
          { type: 'terms_waiting', inApp: false, email: true },
        ],
        at,
      );
      await notifications.savePreferences(
        ada,
        [{ type: 'mentioned', inApp: false, email: false }],
        minutes(1),
      );
      await notifications.savePreferences(ada, [], minutes(2));

      const byType = (rows: Awaited<ReturnType<NotificationRepository['preferences']>>) =>
        [...rows].sort((a, b) => a.type.localeCompare(b.type));
      expect(byType(await notifications.preferences(ada))).toEqual([
        { type: 'mentioned', inApp: false, email: false },
        { type: 'terms_waiting', inApp: false, email: true },
      ]);
      expect(await notifications.preferences(grace)).toEqual([]);
    });
  });
}
