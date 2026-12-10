import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Agreement } from '../../src/domain/agreements.js';
import type { Project, ProjectStatus } from '../../src/domain/projects.js';
import type { SettleUp } from '../../src/domain/settle-ups.js';
import type { RevenueSource, TermsProposal } from '../../src/domain/terms.js';
import type { AgreementRepository } from '../../src/repositories/agreements.js';
import type { ProjectRepository } from '../../src/repositories/projects.js';
import type { SettleUpQuery, SettleUpRepository } from '../../src/repositories/settle-ups.js';
import type { TermsRepository } from '../../src/repositories/terms.js';
import { type UnitOfWork, UnitOfWorkRequiredError } from '../../src/repositories/unit-of-work.js';
import type { UserRepository } from '../../src/repositories/users.js';
import { defaultMoneyTerms } from '../../src/testing/terms.js';

export interface SettleUpHarness {
  readonly settleUps: SettleUpRepository;
  readonly unitOfWork: UnitOfWork;
  /** For the projects settle-ups belong to, the people who declare them, and their terms. */
  readonly projects: ProjectRepository;
  readonly users: UserRepository;
  readonly terms: TermsRepository;
  readonly agreements: AgreementRepository;
}

/** Ids that sort as their numbers do. */
function id(n: number): string {
  return `00000000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;
}

/** The contract every store of settle-ups (#100) passes, each test on an empty one. */
export function settleUpContract(name: string, create: () => Promise<SettleUpHarness>): void {
  describe(`settle-up repository contract (${name})`, () => {
    let harness: SettleUpHarness;
    let grace: string;
    let projectId: string;
    const at = new Date('2027-03-02T10:00:00.000Z');
    const minutes = (n: number) => new Date(at.getTime() + n * 60_000);
    let sequence = 0x300;
    const nextId = () => id((sequence += 1));

    const run = <T>(work: () => Promise<T>) => harness.unitOfWork.run(work);

    async function user(): Promise<string> {
      const userId = randomUUID();
      await harness.users.provision({
        id: userId,
        clerkUserId: `user_${userId}`,
        email: null,
        emailVerified: false,
        displayName: 'Grace',
        avatarUrl: null,
        timezone: 'UTC',
        clerkUpdatedAt: null,
        createdAt: at,
      });
      return userId;
    }

    async function project(
      status: ProjectStatus = 'done',
      timezone = 'Europe/Paris',
    ): Promise<string> {
      const created: Project = {
        id: nextId(),
        title: 'Night Market',
        description: 'A short film.',
        pitchVideoUrl: null,
        plan: null,
        pageStatus: 'draft',
        pageToken: null,
        pageOpenedAt: null,
        pageClosedAt: null,
        timezone,
        status,
        activatedAt: status === 'forming' ? null : at,
        completedAt: status === 'done' ? at : null,
        cancelledAt: status === 'cancelled' ? at : null,
        createdBy: grace,
        createdAt: at,
        updatedAt: at,
        version: 1,
      };
      await run(() => harness.projects.insert(created));
      return created.id;
    }

    /** An agreement of the project at the next version, made from an accepted proposal. */
    async function agree(
      ofProject: string,
      version: number,
      sources: readonly RevenueSource[],
    ): Promise<void> {
      const proposal: TermsProposal = {
        id: nextId(),
        projectId: ofProject,
        version,
        parentVersion: version === 1 ? null : version - 1,
        proposedBy: grace,
        status: 'accepted',
        startDate: '2027-01-01',
        endDate: null,
        notes: 'One film.',
        deliverables: [],
        split: [],
        ...defaultMoneyTerms(grace),
        acceptances: [],
        createdAt: at,
        closedAt: at,
      };
      const agreement: Agreement = {
        id: nextId(),
        projectId: ofProject,
        version,
        proposalId: proposal.id,
        proposalVersion: version,
        effectiveFrom: minutes(version),
        startDate: '2027-01-01',
        endDate: null,
        notes: 'One film.',
        deliverables: [],
        split: [{ userId: grace, kind: 'share', bps: 10_000 }],
        ...defaultMoneyTerms(grace),
        releaseDate: '2027-02-01',
        sources,
        acceptedBy: [{ userId: grace, acceptedAt: minutes(version) }],
      };
      await run(async () => {
        await harness.terms.insert(proposal);
        await harness.agreements.insert(agreement);
      });
    }

    const settledUp = (key = 'adsense'): RevenueSource => ({
      key,
      label: 'AdSense on the shared upload',
      kind: 'settled_up',
      receiverId: grace,
    });
    const throughTroupe: RevenueSource = {
      key: 'sales',
      label: 'Course sales',
      kind: 'through_troupe',
      receiverId: null,
    };

    function declared(changes: Partial<SettleUp> = {}): SettleUp {
      const declaredAt = changes.declaredAt ?? at;
      return {
        id: nextId(),
        projectId,
        sourceKey: 'adsense',
        month: '2027-02',
        amountCents: 41_250,
        currency: 'eur',
        links: ['https://example.com/report', 'https://example.com/contract'],
        assetIds: [randomUUID()],
        note: 'February, after the fee.',
        status: 'declared',
        declaredBy: grace,
        declaredAt,
        payAttempts: 0,
        checkoutSessionId: null,
        checkoutExpiresAt: null,
        paymentIntentId: null,
        paidAt: null,
        cancelledAt: null,
        updatedAt: declaredAt,
        ...changes,
      };
    }

    const paid = (changes: Partial<SettleUp> = {}) =>
      declared({ status: 'paid', paymentIntentId: 'pi_test_a', paidAt: at, ...changes });
    const cancelled = (changes: Partial<SettleUp> = {}) =>
      declared({ status: 'cancelled', cancelledAt: at, ...changes });

    const page = (changes: Partial<SettleUpQuery> = {}): SettleUpQuery => ({
      sourceKey: null,
      status: null,
      before: null,
      limit: 50,
      ...changes,
    });
    const ids = (rows: readonly SettleUp[]) => rows.map((row) => row.id);

    beforeEach(async () => {
      harness = await create();
      grace = await user();
      projectId = await project();
    });

    it('lists what a person declared, oldest first, and no one else (#58)', async () => {
      const ada = await user();
      const first = cancelled({
        month: '2027-01',
        declaredAt: minutes(1),
        cancelledAt: minutes(1),
      });
      const second = declared({ month: '2027-02', declaredAt: minutes(2) });
      const adas = declared({ month: '2027-03', declaredBy: ada });
      await run(async () => {
        for (const row of [second, first, adas]) await harness.settleUps.insert(row);
      });

      expect(await harness.settleUps.declaredBy(grace)).toEqual([first, second]);
      expect(await harness.settleUps.declaredBy(ada)).toEqual([adas]);
      expect(await harness.settleUps.declaredBy(nextId())).toEqual([]);
    });

    it('keeps a settle-up and reads it back by id, locked in a unit too', async () => {
      const settleUp = declared();
      await run(() => harness.settleUps.insert(settleUp));
      expect(await harness.settleUps.get(settleUp.id)).toEqual(settleUp);
      expect(await run(() => harness.settleUps.get(settleUp.id, { forUpdate: true }))).toEqual(
        settleUp,
      );
      expect(await harness.settleUps.get(nextId())).toBeNull();

      const bare = paid({
        month: '2027-01',
        amountCents: 0,
        links: [],
        assetIds: [],
        note: null,
        paymentIntentId: null,
      });
      await run(() => harness.settleUps.insert(bare));
      expect(await harness.settleUps.get(bare.id)).toEqual(bare);
    });

    it("lists a project's newest first, by source and status, a page at a time", async () => {
      const first = paid({ month: '2027-01', declaredAt: minutes(1) });
      const deal = declared({ sourceKey: 'deal', declaredAt: minutes(2) });
      const dropped = cancelled({ declaredAt: minutes(3) });
      const open = declared({ declaredAt: minutes(4) });
      // Declared at the same moment as `open`, with a later id: it comes first.
      const sameMoment = paid({ month: '2027-03', declaredAt: minutes(4) });
      const elsewhere = declared({ projectId: await project() });
      for (const row of [deal, sameMoment, first, elsewhere, open, dropped]) {
        await run(() => harness.settleUps.insert(row));
      }
      const { settleUps } = harness;
      expect(ids(await settleUps.list(projectId, page()))).toEqual(
        ids([sameMoment, open, dropped, deal, first]),
      );
      expect(ids(await settleUps.list(projectId, page({ sourceKey: 'adsense' })))).toEqual(
        ids([sameMoment, open, dropped, first]),
      );
      expect(ids(await settleUps.list(projectId, page({ status: 'paid' })))).toEqual(
        ids([sameMoment, first]),
      );
      // Up to one more than the limit, so the caller knows of a next page.
      expect(ids(await settleUps.list(projectId, page({ limit: 1 })))).toEqual(
        ids([sameMoment, open]),
      );
      const after = { createdAt: open.declaredAt, id: open.id };
      expect(ids(await settleUps.list(projectId, page({ before: after })))).toEqual(
        ids([dropped, deal, first]),
      );
      expect(await settleUps.list(nextId(), page())).toEqual([]);
    });

    it("reads a project's every settle-up oldest first, and a source's month", async () => {
      const january = paid({ month: '2027-01', declaredAt: minutes(1) });
      const dropped = cancelled({ declaredAt: minutes(2) });
      const open = declared({ declaredAt: minutes(3) });
      const deal = declared({ sourceKey: 'deal', declaredAt: minutes(4) });
      for (const row of [open, deal, january, dropped]) {
        await run(() => harness.settleUps.insert(row));
      }
      expect(ids(await harness.settleUps.ofProject(projectId))).toEqual(
        ids([january, dropped, open, deal]),
      );
      expect(ids(await harness.settleUps.ofMonth(projectId, 'adsense', '2027-02'))).toEqual(
        ids([dropped, open]),
      );
      expect(await harness.settleUps.ofMonth(projectId, 'adsense', '2027-04')).toEqual([]);
      expect(await harness.settleUps.ofProject(nextId())).toEqual([]);
    });

    it('changes settle-ups and reminders only in a unit of work', async () => {
      const settleUp = declared();
      await expect(harness.settleUps.insert(settleUp)).rejects.toBeInstanceOf(
        UnitOfWorkRequiredError,
      );
      await run(() => harness.settleUps.insert(settleUp));
      await expect(
        harness.settleUps.update({ ...settleUp, status: 'cancelled', cancelledAt: minutes(1) }),
      ).rejects.toBeInstanceOf(UnitOfWorkRequiredError);
      expect(await harness.settleUps.get(settleUp.id)).toEqual(settleUp);
      await expect(
        harness.settleUps.remind({
          projectId,
          sourceKey: 'adsense',
          month: '2027-02',
          userId: grace,
          remindedAt: at,
        }),
      ).rejects.toBeInstanceOf(UnitOfWorkRequiredError);
    });

    it('saves what became of a settle-up, never what was declared', async () => {
      const settleUp = declared();
      await run(() => harness.settleUps.insert(settleUp));
      const opened: SettleUp = {
        ...settleUp,
        payAttempts: 1,
        checkoutSessionId: 'cs_test_a',
        checkoutExpiresAt: minutes(60),
        updatedAt: minutes(1),
      };
      await run(() => harness.settleUps.update(opened));
      expect(await harness.settleUps.get(settleUp.id)).toEqual(opened);

      const settled: SettleUp = {
        ...opened,
        status: 'paid',
        paymentIntentId: 'pi_test_a',
        paidAt: minutes(2),
        updatedAt: minutes(2),
      };
      await run(() =>
        harness.settleUps.update({
          ...settled,
          amountCents: 1,
          links: [],
          note: 'Not saved this way',
          declaredAt: minutes(5),
        }),
      );
      expect(await harness.settleUps.get(settleUp.id)).toEqual(settled);
      await expect(run(() => harness.settleUps.update(declared()))).rejects.toThrow();
    });

    it("keeps one declaration of a source's month waiting to be paid in", async () => {
      const first = declared();
      await run(() => harness.settleUps.insert(first));
      await expect(run(() => harness.settleUps.insert(declared()))).rejects.toThrow();
      // Another month, another source, or another project are apart.
      for (const other of [
        declared({ month: '2027-01' }),
        declared({ sourceKey: 'deal' }),
        declared({ projectId: await project() }),
      ]) {
        await run(() => harness.settleUps.insert(other));
      }
      // Once it is cancelled, the month takes another; a paid one never stands in the way.
      await run(() =>
        harness.settleUps.update({ ...first, status: 'cancelled', cancelledAt: minutes(1) }),
      );
      await run(() => harness.settleUps.insert(paid()));
      const again = declared();
      await run(() => harness.settleUps.insert(again));
      expect(ids(await harness.settleUps.ofMonth(projectId, 'adsense', '2027-02'))).toHaveLength(3);
    });

    it('counts the settle-ups declared before a time and still not paid in (#59)', async () => {
      expect(await harness.settleUps.countDeclaredBefore(minutes(60))).toBe(0);
      await run(async () => {
        for (const settleUp of [
          declared({ month: '2027-01', declaredAt: minutes(-10) }),
          declared({ month: '2027-02', declaredAt: minutes(30) }),
          declared({ month: '2027-03', declaredAt: minutes(60) }),
          paid({ month: '2027-04', declaredAt: minutes(-20) }),
          cancelled({ month: '2027-05', declaredAt: minutes(-20) }),
        ]) {
          await harness.settleUps.insert(settleUp);
        }
      });

      expect(await harness.settleUps.countDeclaredBefore(minutes(60))).toBe(2);
      expect(await harness.settleUps.countDeclaredBefore(minutes(61))).toBe(3);
      expect(await harness.settleUps.countDeclaredBefore(minutes(-10))).toBe(0);
    });

    it('finds the projects not cancelled whose agreement in force settles up a source', async () => {
      await agree(projectId, 1, [throughTroupe, settledUp()]);
      const tokyo = await project('active', 'Asia/Tokyo');
      await agree(tokyo, 1, [settledUp('deal'), settledUp()]);
      // The latest version dropped its settled-up source.
      const dropped = await project();
      await agree(dropped, 1, [settledUp()]);
      await agree(dropped, 2, [throughTroupe]);
      // The latest version added one.
      const added = await project('active', 'UTC');
      await agree(added, 1, [throughTroupe]);
      await agree(added, 2, [throughTroupe, settledUp()]);
      const ended = await project('cancelled');
      await agree(ended, 1, [settledUp()]);
      const none = await project();
      await agree(none, 1, [throughTroupe]);
      await project('forming');

      const expected = [
        { projectId, timezone: 'Europe/Paris' },
        { projectId: tokyo, timezone: 'Asia/Tokyo' },
        { projectId: added, timezone: 'UTC' },
      ].sort((a, b) => (a.projectId < b.projectId ? -1 : 1));
      expect(await harness.settleUps.reminderCandidates()).toEqual(expected);
    });

    it("notes each source's month reminded once", async () => {
      const reminder = {
        projectId,
        sourceKey: 'adsense',
        month: '2027-02',
        userId: grace,
        remindedAt: at,
      };
      expect(await run(() => harness.settleUps.remind(reminder))).toBe(true);
      expect(
        await run(() => harness.settleUps.remind({ ...reminder, remindedAt: minutes(60) })),
      ).toBe(false);
      for (const other of [
        { ...reminder, month: '2027-03' },
        { ...reminder, sourceKey: 'deal' },
        { ...reminder, projectId: await project() },
      ]) {
        expect(await run(() => harness.settleUps.remind(other))).toBe(true);
      }
    });
  });
}
