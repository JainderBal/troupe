import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Income, LedgerEntry, Reconciliation } from '../../src/domain/ledger.js';
import { ALL_TIME, type EntryTotal } from '../../src/domain/money-summary.js';
import type { Project } from '../../src/domain/projects.js';
import type {
  IncomeQuery,
  IncomeRepository,
  LedgerQuery,
  LedgerRepository,
  ReconciliationRepository,
} from '../../src/repositories/ledger.js';
import type { ProjectRepository } from '../../src/repositories/projects.js';
import { UnitOfWorkRequiredError, type UnitOfWork } from '../../src/repositories/unit-of-work.js';
import type { UserRepository } from '../../src/repositories/users.js';

export interface LedgerHarness {
  readonly income: IncomeRepository;
  readonly ledger: LedgerRepository;
  readonly reconciliations: ReconciliationRepository;
  readonly unitOfWork: UnitOfWork;
  /** For the projects and people they point at. */
  readonly projects: ProjectRepository;
  readonly users: UserRepository;
}

function ids(rows: readonly { readonly id: string }[]): string[] {
  return rows.map((row) => row.id);
}

/** The contract every store of income, the ledger and reconciliations (#39) passes. */
export function ledgerContract(name: string, create: () => Promise<LedgerHarness>): void {
  describe(`ledger repositories contract (${name})`, () => {
    let harness: LedgerHarness;
    let ada: string;
    let spring: string;
    let summer: string;
    const at = new Date('2026-12-09T10:00:00.000Z');
    let sequence = 0;

    /** Time-ordered ids, like production's UUIDv7 ones. */
    function nextId(): string {
      sequence += 1;
      return `00000000-0000-7000-8000-${sequence.toString(16).padStart(12, '0')}`;
    }

    function minutes(n: number): Date {
      return new Date(at.getTime() + n * 60_000);
    }

    async function person(): Promise<string> {
      const id = randomUUID();
      await harness.users.provision({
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

    async function project(): Promise<string> {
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
        timezone: 'UTC',
        status: 'active',
        activatedAt: at,
        completedAt: null,
        cancelledAt: null,
        createdBy: ada,
        createdAt: at,
        updatedAt: at,
        version: 1,
      };
      await harness.projects.insert(created);
      return created.id;
    }

    let payments = 0;

    /** A sale of $25, settled with Stripe's US card fee. */
    function income(overrides: Partial<Income> = {}): Income {
      payments += 1;
      const n = String(payments);
      return {
        id: nextId(),
        projectId: spring,
        kind: 'sale',
        sourceKey: 'own_channels',
        originId: null,
        refCode: null,
        paymentIntentId: `pi_test_${n}`,
        chargeId: `ch_test_${n}`,
        amountCents: 2_500,
        currency: 'usd',
        settlement: {
          balanceTransactionId: `txn_test_${n}`,
          grossCents: 2_500,
          feeCents: 103,
          netCents: 2_397,
          currency: 'usd',
        },
        refundedCents: 0,
        disputeStatus: null,
        status: 'recorded',
        agreementVersion: 1,
        payerEmail: 'backer@example.com',
        payerCountry: 'CA',
        paidAt: at,
        recordedAt: at,
        updatedAt: at,
        ...overrides,
      };
    }

    function entry(overrides: Partial<LedgerEntry> = {}): LedgerEntry {
      return {
        id: nextId(),
        projectId: spring,
        kind: 'income',
        cents: 2_500,
        currency: 'usd',
        incomeId: null,
        memberId: null,
        balanceTransactionId: 'txn_test_1',
        occurredAt: at,
        recordedAt: at,
        ...overrides,
      };
    }

    const record = (row: Income) => harness.unitOfWork.run(() => harness.income.insert(row));
    const append = (rows: readonly LedgerEntry[]) =>
      harness.unitOfWork.run(() => harness.ledger.append(rows));

    const incomeQuery = (overrides: Partial<IncomeQuery> = {}): IncomeQuery => ({
      from: null,
      to: null,
      kind: null,
      sourceKey: null,
      refCode: null,
      before: null,
      limit: 10,
      ...overrides,
    });
    const ledgerQuery = (overrides: Partial<LedgerQuery> = {}): LedgerQuery => ({
      from: null,
      to: null,
      before: null,
      limit: 10,
      ...overrides,
    });

    beforeEach(async () => {
      harness = await create();
      ada = await person();
      spring = await project();
      summer = await project();
    });

    describe('income', () => {
      it("lists an address's payments in any case, earliest first, and forgets it (#58)", async () => {
        const first = income({ payerEmail: 'Grace@Example.com', paidAt: minutes(1) });
        const second = income({
          projectId: summer,
          payerEmail: 'grace@example.com',
          paidAt: minutes(2),
        });
        const someoneElse = income();
        for (const row of [second, first, someoneElse]) await record(row);

        expect(await harness.income.paidBy('grace@example.com')).toEqual([first, second]);
        expect(await harness.income.paidBy('nobody@example.com')).toEqual([]);

        expect(await harness.income.forgetPayer('grace@example.com')).toBe(2);
        expect(await harness.income.paidBy('grace@example.com')).toEqual([]);
        const forgotten = { payerEmail: null };
        expect(await harness.income.get(spring, first.id)).toEqual({ ...first, ...forgotten });
        expect(await harness.income.get(summer, second.id)).toEqual({ ...second, ...forgotten });
        expect(await harness.income.get(spring, someoneElse.id)).toEqual(someoneElse);
        expect(await harness.income.forgetPayer('grace@example.com')).toBe(0);
      });

      it('records a payment once, by its PaymentIntent and by its charge', async () => {
        const paid = income({ refCode: '7K2M9QXA', originId: randomUUID() });

        expect(await record(paid)).toBe(true);
        expect(await record({ ...income(), paymentIntentId: paid.paymentIntentId })).toBe(false);
        expect(await record({ ...income(), chargeId: paid.chargeId })).toBe(false);

        expect(await harness.income.get(spring, paid.id)).toEqual(paid);
        expect(await harness.income.get(summer, paid.id)).toBeNull();
        expect(await harness.income.byCharge(paid.chargeId)).toEqual(paid);
        expect(await harness.income.byPaymentIntent(paid.paymentIntentId)).toEqual(paid);
        expect(await harness.income.byCharge('ch_test_missing')).toBeNull();
        expect(await harness.income.byPaymentIntent('pi_test_missing')).toBeNull();
        expect(await harness.income.exists(spring)).toBe(true);
        expect(await harness.income.exists(summer)).toBe(false);
      });

      it('records only in a unit of work, where it locks a charge to sync it', async () => {
        await expect(harness.income.insert(income())).rejects.toBeInstanceOf(
          UnitOfWorkRequiredError,
        );
        const paid = income();
        await record(paid);

        const locked = await harness.unitOfWork.run(() =>
          harness.income.byCharge(paid.chargeId, { forUpdate: true }),
        );
        expect(locked).toEqual(paid);
      });

      it('keeps one pending its fee, then saves what a sync changed', async () => {
        const pending = income({ settlement: null, status: 'pending_fee', payerEmail: null });
        await record(pending);
        expect(await harness.income.get(spring, pending.id)).toEqual(pending);

        const synced: Income = {
          ...pending,
          settlement: {
            balanceTransactionId: 'txn_test_9',
            grossCents: 3_400,
            feeCents: 129,
            netCents: 3_271,
            currency: 'cad',
          },
          refundedCents: 1_000,
          disputeStatus: 'needs_response',
          status: 'disputed',
          updatedAt: minutes(5),
        };
        await harness.income.update(synced);

        expect(await harness.income.get(spring, pending.id)).toEqual(synced);
      });

      it("lists a project's income newest first, by time, kind, source and ref code", async () => {
        const source = randomUUID();
        const oldest = income({ paidAt: minutes(-30), kind: 'pledge' });
        const older = income({ paidAt: minutes(-20), refCode: '7K2M9QXA' });
        const sameTime = [
          income({ paidAt: minutes(-10), sourceKey: source }),
          income({ paidAt: minutes(-10) }),
        ];
        const theirs = income({ projectId: summer });
        for (const row of [oldest, older, ...sameTime, theirs]) await record(row);
        const [first, second] = [sameTime[1]!, sameTime[0]!];

        const all = await harness.income.list(spring, incomeQuery());
        expect(ids(all)).toEqual(ids([first, second, older, oldest]));
        expect(ids(await harness.income.list(spring, incomeQuery({ limit: 1 })))).toEqual(
          ids([first, second]),
        );
        const page = incomeQuery({ before: { createdAt: second.paidAt, id: second.id } });
        expect(ids(await harness.income.list(spring, page))).toEqual(ids([older, oldest]));

        // From is inclusive, to exclusive.
        const range = incomeQuery({ from: minutes(-20), to: minutes(-10) });
        expect(ids(await harness.income.list(spring, range))).toEqual([older.id]);
        const pledges = incomeQuery({ kind: 'pledge' });
        expect(ids(await harness.income.list(spring, pledges))).toEqual([oldest.id]);
        const bySource = incomeQuery({ sourceKey: source });
        expect(ids(await harness.income.list(spring, bySource))).toEqual([second.id]);
        const byRef = incomeQuery({ refCode: '7K2M9QXA' });
        expect(ids(await harness.income.list(spring, byRef))).toEqual([older.id]);
      });
    });

    describe('the ledger', () => {
      it('appends an entry once per balance transaction and kind, saying what it added', async () => {
        const paid = income();
        await record(paid);
        const inThisIncome = { incomeId: paid.id };
        const payment = entry(inThisIncome);
        const fee = entry({ ...inThisIncome, kind: 'fee', cents: -103 });

        expect(await append([payment, fee])).toEqual([payment, fee]);
        const refund = entry({
          ...inThisIncome,
          kind: 'refund',
          cents: -1_000,
          balanceTransactionId: 'txn_test_2',
          occurredAt: minutes(5),
        });
        const again = [{ ...payment, id: nextId() }, { ...fee, id: nextId() }, refund];
        expect(await append(again)).toEqual([refund]);

        expect(await harness.ledger.ofIncome(paid.id)).toEqual([payment, fee, refund]);
        await expect(harness.ledger.append([entry()])).rejects.toBeInstanceOf(
          UnitOfWorkRequiredError,
        );
      });

      it("adds every one of Troupe's own movements, which mirror no balance transaction", async () => {
        const member = await person();
        const transfer = () =>
          entry({ kind: 'transfer', cents: -500, memberId: member, balanceTransactionId: null });
        const [first, second] = [transfer(), transfer()];

        expect(await append([first, second])).toEqual([first, second]);
        expect(await harness.ledger.holdings(spring)).toEqual([{ currency: 'usd', cents: -1_000 }]);
      });

      it("lists a project's entries newest first, in a range, a page at a time", async () => {
        const oldest = entry({ occurredAt: minutes(-30), balanceTransactionId: 'txn_test_1' });
        const older = entry({ occurredAt: minutes(-20), balanceTransactionId: 'txn_test_2' });
        const newer = entry({ occurredAt: minutes(-10), balanceTransactionId: 'txn_test_3' });
        const newest = entry({
          occurredAt: minutes(-10),
          kind: 'fee',
          cents: -30,
          balanceTransactionId: 'txn_test_3',
        });
        const theirs = entry({ projectId: summer, balanceTransactionId: 'txn_test_4' });
        await append([oldest, older, newer, newest, theirs]);

        expect(ids(await harness.ledger.list(spring, ledgerQuery()))).toEqual(
          ids([newest, newer, older, oldest]),
        );
        expect(ids(await harness.ledger.list(spring, ledgerQuery({ limit: 1 })))).toEqual(
          ids([newest, newer]),
        );
        const page = ledgerQuery({ before: { createdAt: newer.occurredAt, id: newer.id } });
        expect(ids(await harness.ledger.list(spring, page))).toEqual(ids([older, oldest]));
        const range = ledgerQuery({ from: minutes(-20), to: minutes(-10) });
        expect(ids(await harness.ledger.list(spring, range))).toEqual([older.id]);
      });

      it('holds the sum of its entries in each currency, in order of currency', async () => {
        expect(await harness.ledger.holdings(spring)).toEqual([]);
        await append([
          entry({ balanceTransactionId: 'txn_test_1' }),
          entry({ kind: 'fee', cents: -103, balanceTransactionId: 'txn_test_1' }),
          entry({ cents: 3_400, currency: 'cad', balanceTransactionId: 'txn_test_2' }),
          entry({ projectId: summer, cents: 900, balanceTransactionId: 'txn_test_3' }),
        ]);

        expect(await harness.ledger.holdings(spring)).toEqual([
          { currency: 'cad', cents: 3_400 },
          { currency: 'usd', cents: 2_397 },
        ]);
        expect(await harness.ledger.holdings(summer)).toEqual([{ currency: 'usd', cents: 900 }]);
      });

      it("adds up a project's entries by kind, income and member, in a range, in order", async () => {
        const member = await person();
        const brought = income({ refCode: 'ADA23456', sourceKey: 'backing', kind: 'pledge' });
        const sold = income();
        const later = income({ paidAt: minutes(30) });
        const theirs = income({ projectId: summer });
        for (const row of [brought, sold, later, theirs]) await record(row);
        const of = (row: Income, overrides: Partial<LedgerEntry> = {}) =>
          entry({
            incomeId: row.id,
            projectId: row.projectId,
            occurredAt: row.paidAt,
            balanceTransactionId: row.settlement!.balanceTransactionId,
            ...overrides,
          });
        await append([
          of(brought),
          of(brought, { kind: 'fee', cents: -103 }),
          of(sold),
          of(sold, { kind: 'fee', cents: -103 }),
          of(sold, {
            kind: 'refund',
            cents: -1_000,
            balanceTransactionId: 'txn_test_refund',
            occurredAt: minutes(10),
          }),
          of(later),
          of(theirs),
          entry({
            kind: 'transfer',
            cents: -1_200,
            memberId: member,
            balanceTransactionId: null,
            occurredAt: minutes(20),
          }),
          entry({
            kind: 'transfer',
            cents: -800,
            memberId: member,
            balanceTransactionId: null,
            occurredAt: minutes(40),
          }),
          entry({
            kind: 'cost_contribution',
            cents: 5_000,
            currency: 'cad',
            memberId: member,
            balanceTransactionId: 'txn_test_share',
          }),
        ]);
        const total = (overrides: Partial<EntryTotal>): EntryTotal => ({
          currency: 'usd',
          kind: 'income',
          incomeKind: null,
          sourceKey: null,
          refCode: null,
          memberId: null,
          cents: 2_500,
          entries: 1,
          ...overrides,
        });
        const sales = { incomeKind: 'sale' as const, sourceKey: 'own_channels' };
        const pledges = {
          incomeKind: 'pledge' as const,
          sourceKey: 'backing',
          refCode: 'ADA23456',
        };

        expect(await harness.ledger.totals(spring, ALL_TIME)).toEqual([
          total({ currency: 'cad', kind: 'cost_contribution', memberId: member, cents: 5_000 }),
          total({ kind: 'fee', ...pledges, cents: -103 }),
          total({ kind: 'fee', ...sales, cents: -103 }),
          total({ ...pledges }),
          total({ ...sales, cents: 5_000, entries: 2 }),
          total({ kind: 'refund', ...sales, cents: -1_000 }),
          total({ kind: 'transfer', memberId: member, cents: -2_000, entries: 2 }),
        ]);
        expect(await harness.ledger.totals(spring, { from: minutes(10), to: minutes(30) })).toEqual(
          [
            total({ kind: 'refund', ...sales, cents: -1_000 }),
            total({ kind: 'transfer', memberId: member, cents: -1_200 }),
          ],
        );
        expect(await harness.ledger.totals(summer, ALL_TIME)).toEqual([total({ ...sales })]);
        expect(await harness.ledger.totals(randomUUID(), ALL_TIME)).toEqual([]);
      });

      it("counts the payments each member's link brought, by kind, never what they paid", async () => {
        const backed = income({ kind: 'pledge', sourceKey: 'backing', refCode: 'ADA23456' });
        const backedAgain = income({ kind: 'pledge', sourceKey: 'backing', refCode: 'ADA23456' });
        const bought = income({ refCode: 'ADA23456', amountCents: 9_900 });
        const graces = income({ refCode: 'GRC23456' });
        const nobodys = income();
        const elsewhere = income({ projectId: summer, refCode: 'ADA23456' });
        // Waiting on its money: recorded, but no ledger entry yet.
        const pending = income({ refCode: 'ADA23456', settlement: null, status: 'pending_fee' });
        for (const row of [backed, backedAgain, bought, graces, nobodys, elsewhere, pending]) {
          await record(row);
        }
        const of = (row: Income, overrides: Partial<LedgerEntry> = {}) =>
          entry({
            incomeId: row.id,
            projectId: row.projectId,
            occurredAt: row.paidAt,
            balanceTransactionId: row.settlement!.balanceTransactionId,
            ...overrides,
          });
        await append([
          of(backed),
          of(backed, { kind: 'fee', cents: -103 }),
          of(backedAgain),
          of(bought),
          // A refund takes money back, not the buyer.
          of(bought, { kind: 'refund', cents: -9_900, balanceTransactionId: 'txn_test_refund' }),
          of(graces),
          of(nobodys),
          of(elsewhere),
        ]);

        expect(
          await harness.ledger.referrals([
            { projectId: spring, refCode: 'ADA23456' },
            { projectId: spring, refCode: 'GRC23456' },
            { projectId: spring, refCode: 'ZZZ23456' },
          ]),
        ).toEqual([
          { projectId: spring, refCode: 'ADA23456', incomeKind: 'pledge', payments: 2 },
          { projectId: spring, refCode: 'ADA23456', incomeKind: 'sale', payments: 1 },
          { projectId: spring, refCode: 'GRC23456', incomeKind: 'sale', payments: 1 },
        ]);
        expect(
          await harness.ledger.referrals([
            { projectId: summer, refCode: 'ADA23456' },
            { projectId: spring, refCode: 'GRC23456' },
          ]),
        ).toEqual([
          // In order of project, then ref code, then kind.
          { projectId: spring, refCode: 'GRC23456', incomeKind: 'sale', payments: 1 },
          { projectId: summer, refCode: 'ADA23456', incomeKind: 'sale', payments: 1 },
        ]);
        expect(await harness.ledger.referrals([])).toEqual([]);
      });
    });

    describe('reconciliations', () => {
      function reconciliation(overrides: Partial<Reconciliation> = {}): Reconciliation {
        return {
          id: nextId(),
          projectId: spring,
          requestedBy: null,
          windowStart: minutes(-3 * 24 * 60),
          windowEnd: at,
          checked: 2,
          recorded: 1,
          mismatches: [
            {
              code: 'fee_pending',
              paymentIntentId: 'pi_test_1',
              incomeId: randomUUID(),
              message: "Stripe hasn't said what it kept of $25.00 yet.",
            },
            {
              code: 'not_recorded',
              paymentIntentId: 'pi_test_2',
              incomeId: null,
              message: 'Troupe could not record this payment.',
            },
          ],
          createdAt: at,
          ...overrides,
        };
      }

      it('keeps each comparison, newest first, a page at a time', async () => {
        const daily = reconciliation({ createdAt: minutes(-60) });
        const asked = reconciliation({ requestedBy: ada, mismatches: [], recorded: 0 });
        const theirs = reconciliation({ projectId: summer });
        for (const row of [daily, asked, theirs]) await harness.reconciliations.insert(row);

        expect(await harness.reconciliations.list(spring, { before: null, limit: 10 })).toEqual([
          asked,
          daily,
        ]);
        expect(ids(await harness.reconciliations.list(spring, { before: null, limit: 1 }))).toEqual(
          ids([asked, daily]),
        );
        const page = { before: { createdAt: asked.createdAt, id: asked.id }, limit: 10 };
        expect(ids(await harness.reconciliations.list(spring, page))).toEqual([daily.id]);
      });

      it("lists every project's comparisons since a time, oldest first, up to a limit (#59)", async () => {
        const old = reconciliation({ createdAt: minutes(-25 * 60) });
        const springs = reconciliation({ createdAt: minutes(-60) });
        const summers = reconciliation({ projectId: summer, createdAt: minutes(-30) });
        const latest = reconciliation({ requestedBy: ada });
        for (const row of [latest, old, summers, springs])
          await harness.reconciliations.insert(row);

        const day = minutes(-24 * 60);
        expect(await harness.reconciliations.since(day, 10)).toEqual([springs, summers, latest]);
        expect(ids(await harness.reconciliations.since(day, 2))).toEqual(ids([springs, summers]));
        expect(await harness.reconciliations.since(minutes(1), 10)).toEqual([]);
      });
    });
  });
}
