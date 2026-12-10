import { beforeEach, describe, expect, it } from 'vitest';
import { InvalidState, NotFound, Validation } from '../domain/errors.js';
import { type PaymentTag, paymentMetadata } from '../domain/ledger.js';
import type { Project } from '../domain/projects.js';
import { DEFAULT_SOURCE_KEY, type SplitLine } from '../domain/terms.js';
import type { Actor } from '../domain/users.js';
import type { OutboxEvent } from '../repositories/outbox.js';
import type { StoredStripeEvent } from '../repositories/stripe-events.js';
import { FixedClock } from '../testing/fixed-clock.js';
import { createMemoryIdentity, type MemoryIdentity, signedInAs } from '../testing/identity.js';
import { MemoryLogger } from '../testing/memory-logger.js';
import { type FakePaymentInput, FakePayments } from '../testing/payments.js';
import { addMember, createMemoryProjects, type MemoryProjects } from '../testing/projects.js';
import { SequentialIds } from '../testing/sequential-ids.js';
import { LEDGER_FEE_QUEUE, ledgerEventHandlers } from './ledger.js';

describe('LedgerService', () => {
  let clock: FixedClock;
  let logger: MemoryLogger;
  let identity: MemoryIdentity;
  let memory: MemoryProjects;
  let stripe: FakePayments;
  /** Owns the project. */
  let ada: Actor;
  /** A member. */
  let grace: Actor;
  /** Still joining, where a test adds him. */
  let alan: Actor;
  /** In no project. */
  let linus: Actor;
  let project: Project;

  beforeEach(async () => {
    clock = new FixedClock('2026-12-09T10:00:00.000Z');
    logger = new MemoryLogger();
    const ids = new SequentialIds();
    identity = createMemoryIdentity({ clock, ids, logger });
    stripe = new FakePayments();
    memory = createMemoryProjects(identity, { clock, ids, logger }, { payments: stripe });
    [ada, grace, alan, linus] = [
      await signIn('ada'),
      await signIn('grace'),
      await signIn('alan'),
      await signIn('linus'),
    ];
    ({ project } = await memory.projects.create(ada, { title: 'Spring launch' }));
    await addMember(memory, project.id, grace.userId);
  });

  async function signIn(name: string): Promise<Actor> {
    const result = await identity.identity.authenticate(new Headers(signedInAs(name)));
    if (!result.ok) throw new Error(`could not sign ${name} in`);
    return result.actor;
  }

  function tagged(overrides: Partial<PaymentTag> = {}): Record<string, string> {
    return paymentMetadata({
      projectId: project.id,
      kind: 'sale',
      sourceKey: DEFAULT_SOURCE_KEY,
      originId: null,
      refCode: null,
      ...overrides,
    });
  }

  /** A backer pays $25 into the project now, and Stripe keeps its US card fee of $1.03. */
  function pay(input: Partial<FakePaymentInput> = {}) {
    const payment = stripe.pay({
      amountCents: 2_500,
      feeCents: 103,
      metadata: tagged(),
      createdAt: clock.now(),
      ...input,
    });
    return { paymentIntentId: payment.id, chargeId: payment.charge!.id };
  }

  async function recorded(paymentIntentId: string) {
    const outcome = await memory.ledger.recordPayment(paymentIntentId);
    if (outcome.kind === 'skipped') throw new Error(`skipped: ${outcome.reason}`);
    return outcome;
  }

  async function sync(chargeId: string) {
    const outcome = await memory.ledger.syncCharge(chargeId);
    if (outcome.kind === 'skipped') throw new Error(`skipped: ${outcome.reason}`);
    return outcome;
  }

  async function entriesOf(incomeId: string) {
    const { entries } = await memory.ledger.getIncome(ada, project.id, incomeId);
    return entries.map(({ kind, cents, currency }) => [kind, cents, currency]);
  }

  async function holdings() {
    return (await memory.ledger.listLedger(ada, project.id)).holdings;
  }

  function events(type: string) {
    return [...identity.store.table<OutboxEvent>('outbox_events').values()]
      .filter((event) => event.type === type)
      .map(({ audience, payload }) => ({ audience, payload }));
  }

  describe('recording payments', () => {
    it("records a payment once, as its project's income, with Stripe's fee to the cent", async () => {
      const { paymentIntentId, chargeId } = pay({ metadata: tagged({ refCode: '7K2M9QXA' }) });

      const outcome = await recorded(paymentIntentId);

      expect(outcome).toMatchObject({ kind: 'recorded', added: 2 });
      expect(outcome.income).toMatchObject({
        projectId: project.id,
        kind: 'sale',
        sourceKey: DEFAULT_SOURCE_KEY,
        refCode: '7K2M9QXA',
        paymentIntentId,
        chargeId,
        amountCents: 2_500,
        currency: 'usd',
        settlement: { grossCents: 2_500, feeCents: 103, netCents: 2_397, currency: 'usd' },
        refundedCents: 0,
        status: 'recorded',
        agreementVersion: null,
        payerEmail: 'backer@example.com',
        payerCountry: 'CA',
        paidAt: clock.now(),
      });
      expect(await entriesOf(outcome.income.id)).toEqual([
        ['income', 2_500, 'usd'],
        ['fee', -103, 'usd'],
      ]);
      expect(await holdings()).toEqual([{ currency: 'usd', cents: 2_397 }]);
      expect(events('income.recorded')).toEqual([
        {
          audience: { kind: 'members' },
          payload: {
            incomeId: outcome.income.id,
            kind: 'sale',
            sourceKey: DEFAULT_SOURCE_KEY,
            amountCents: 2_500,
            currency: 'usd',
            status: 'recorded',
            refCode: '7K2M9QXA',
          },
        },
      ]);
      expect(logger.find('income recorded')?.fields).toMatchObject({ added: 2 });

      // Its webhook again, a retry or a reconciliation: synced, and nothing added.
      expect(await recorded(paymentIntentId)).toMatchObject({ kind: 'synced', added: 0 });
      expect(await sync(chargeId)).toMatchObject({ kind: 'synced', added: 0 });
      expect((await memory.ledger.listIncome(ada, project.id)).items).toHaveLength(1);
      expect(await holdings()).toEqual([{ currency: 'usd', cents: 2_397 }]);
      expect(events('income.recorded')).toHaveLength(1);
      expect(events('income.updated')).toEqual([]);
    });

    it('records a payment Stripe converted in the currency Stripe settled it in', async () => {
      const { paymentIntentId } = pay({
        feeCents: 129,
        settledAs: { currency: 'cad', amountCents: 3_400 },
      });

      const { income } = await recorded(paymentIntentId);

      expect(income).toMatchObject({
        amountCents: 2_500,
        currency: 'usd',
        settlement: { grossCents: 3_400, feeCents: 129, netCents: 3_271, currency: 'cad' },
      });
      expect(await entriesOf(income.id)).toEqual([
        ['income', 3_400, 'cad'],
        ['fee', -129, 'cad'],
      ]);
      expect(await holdings()).toEqual([{ currency: 'cad', cents: 3_271 }]);
    });

    it('takes the version of the agreement in force when the payer paid, not when it was recorded', async () => {
      const split = (adaBps: number): SplitLine[] => [
        { userId: ada.userId, kind: 'share', bps: adaBps },
        { userId: grace.userId, kind: 'share', bps: 10_000 - adaBps },
      ];
      const agree = async (
        by: Actor,
        other: Actor,
        lines: SplitLine[],
        basedOnVersion?: number,
      ) => {
        const proposal = await memory.terms.propose(by, project.id, {
          ...(basedOnVersion === undefined ? {} : { basedOnVersion }),
          notes: 'The launch.',
          deliverables: [{ userId: grace.userId, description: 'Edit the launch film' }],
          split: lines,
        });
        await memory.terms.accept(other, project.id, proposal.version);
      };
      const beforeAny = pay({ createdAt: clock.advance({ minutes: 1 }) });
      clock.advance({ hours: 1 });
      await agree(grace, ada, split(5_000));
      const underFirst = pay({ createdAt: clock.advance({ days: 1 }) });
      clock.advance({ seconds: 1 });
      await agree(ada, grace, split(6_000), 1);
      const underAmended = pay({ createdAt: clock.advance({ seconds: 1 }) });

      // Recorded after both, as a late webhook or a reconciliation would.
      clock.advance({ days: 2 });
      const versions = [];
      for (const payment of [beforeAny, underFirst, underAmended]) {
        versions.push((await recorded(payment.paymentIntentId)).income.agreementVersion);
      }

      expect(versions).toEqual([null, 1, 2]);
    });

    it("skips what isn't Troupe's quietly, and says why it couldn't record Troupe's", async () => {
      const cases = [
        ['untagged', pay({ metadata: { order: '42' } })],
        ['malformed_kind', pay({ metadata: { ...tagged(), troupe_income_kind: 'tip' } })],
        ['malformed_refCode', pay({ metadata: tagged({ refCode: 'ILOVEYOU' }) })],
        ['not_succeeded', pay({ status: 'processing' })],
        [
          'unknown_project',
          pay({ metadata: tagged({ projectId: '00000000-0000-7000-8000-00000000abcd' }) }),
        ],
        ['unsupported_currency', pay({ currency: 'jpy', feeCents: null })],
      ] as const;

      for (const [reason, { paymentIntentId }] of cases) {
        expect(await memory.ledger.recordPayment(paymentIntentId)).toEqual({
          kind: 'skipped',
          reason,
        });
      }
      expect(await memory.ledger.recordPayment('pi_test_missing')).toEqual({
        kind: 'skipped',
        reason: 'not_found',
      });
      expect(await memory.ledger.syncCharge('ch_test_missing')).toEqual({
        kind: 'skipped',
        reason: 'not_found',
      });

      expect((await memory.ledger.listIncome(ada, project.id)).items).toEqual([]);
      const warned = logger.entries.filter(({ message }) => message === 'payment not recorded');
      expect(warned.map(({ fields }) => fields.reason)).toEqual([
        'malformed_kind',
        'malformed_refCode',
        'not_succeeded',
        'unknown_project',
        'unsupported_currency',
        'not_found',
        'not_found',
      ]);
    });

    it('records a charge refunded before its payment was, through its payment', async () => {
      const { chargeId } = pay();
      stripe.refund(chargeId, 1_000);

      const outcome = await sync(chargeId);

      expect(outcome).toMatchObject({
        kind: 'recorded',
        added: 3,
        income: { status: 'partially_refunded', refundedCents: 1_000 },
      });
    });

    it('runs outside any unit of work, since it calls Stripe', async () => {
      const { paymentIntentId, chargeId } = pay();

      await expect(
        identity.unitOfWork.run(() => memory.ledger.recordPayment(paymentIntentId)),
      ).rejects.toThrow('LedgerService.recordPayment calls Stripe, so it runs outside a unit.');
      await expect(
        identity.unitOfWork.run(() => memory.ledger.syncCharge(chargeId)),
      ).rejects.toThrow('LedgerService.syncCharge calls Stripe');
    });

    it("can't record anything while payments are off, and still reads", async () => {
      const off = createMemoryProjects(
        identity,
        { clock, ids: new SequentialIds(), logger },
        {
          payments: null,
        },
      );

      await expect(off.ledger.recordPayment('pi_test_1')).rejects.toBeInstanceOf(InvalidState);
      await expect(off.ledger.syncCharge('ch_test_1')).rejects.toMatchObject({
        code: 'stripe_off',
      });
      expect((await off.ledger.listIncome(ada, project.id)).items).toEqual([]);
    });
  });

  describe('fees, refunds and disputes', () => {
    it("waits for Stripe's fee, which the fee job reads once Stripe has settled", async () => {
      const { paymentIntentId, chargeId } = pay({ feeCents: null });

      const outcome = await recorded(paymentIntentId);

      expect(outcome).toMatchObject({
        kind: 'recorded',
        added: 0,
        income: { status: 'pending_fee', settlement: null },
      });
      expect(memory.ledgerJobs.jobs).toMatchObject([
        {
          name: LEDGER_FEE_QUEUE,
          payload: { chargeId },
          key: `ledger-fee:${chargeId}`,
          runAfter: new Date(clock.now().getTime() + 30_000),
        },
      ]);
      await expect(memory.ledger.recordFee(chargeId)).rejects.toThrow(
        `Stripe hasn't settled ${chargeId} yet.`,
      );

      stripe.settle(chargeId, 103);
      await memory.ledger.recordFee(chargeId);

      const { items } = await memory.ledger.listIncome(ada, project.id);
      expect(items[0]).toMatchObject({ status: 'recorded', settlement: { netCents: 2_397 } });
      expect(await entriesOf(outcome.income.id)).toEqual([
        ['income', 2_500, 'usd'],
        ['fee', -103, 'usd'],
      ]);
      expect(events('income.updated')).toMatchObject([
        { payload: { status: 'recorded', from: 'pending_fee' } },
      ]);
    });

    it('follows partial refunds, and a refund that failed, to the cent', async () => {
      const { paymentIntentId, chargeId } = pay();
      const { income } = await recorded(paymentIntentId);

      stripe.refund(chargeId, 1_000);
      expect(await sync(chargeId)).toMatchObject({
        added: 1,
        income: { status: 'partially_refunded', refundedCents: 1_000 },
      });
      const rest = stripe.refund(chargeId, 1_500, { feeCents: -30 });
      expect(await sync(chargeId)).toMatchObject({
        added: 2,
        income: { status: 'refunded', refundedCents: 2_500 },
      });
      stripe.failRefund(chargeId, rest);
      expect(await sync(chargeId)).toMatchObject({
        added: 1,
        income: { status: 'partially_refunded', refundedCents: 1_000 },
      });

      expect(await entriesOf(income.id)).toEqual([
        ['income', 2_500, 'usd'],
        ['fee', -103, 'usd'],
        ['refund', -1_000, 'usd'],
        ['refund', -1_500, 'usd'],
        ['refund_fee', 30, 'usd'],
        ['refund_reversal', 1_500, 'usd'],
      ]);
      // $25 less the fee, $10 refunded, and $0.30 of the fee Stripe returned with the rest.
      expect(await holdings()).toEqual([{ currency: 'usd', cents: 1_427 }]);
      expect(events('income.updated').map(({ payload }) => payload.status)).toEqual([
        'partially_refunded',
        'refunded',
        'partially_refunded',
      ]);
    });

    it('tells payouts of every change to what an income line holds, a second refund too', async () => {
      const { paymentIntentId, chargeId } = pay();
      await recorded(paymentIntentId);

      stripe.refund(chargeId, 500);
      await sync(chargeId);
      stripe.refund(chargeId, 700);
      await sync(chargeId);
      // Nothing changed: nothing to tell.
      await sync(chargeId);

      expect(events('income.updated').map(({ payload }) => payload)).toMatchObject([
        { status: 'partially_refunded', from: 'recorded', refundedCents: 500 },
        { status: 'partially_refunded', from: 'partially_refunded', refundedCents: 1_200 },
      ]);
    });

    it('holds a lost dispute against the project, with its fee', async () => {
      const { paymentIntentId, chargeId } = pay();
      const { income } = await recorded(paymentIntentId);

      const dispute = stripe.dispute(chargeId);
      expect(await sync(chargeId)).toMatchObject({
        added: 2,
        income: { status: 'disputed', disputeStatus: 'needs_response' },
      });
      stripe.closeDispute(chargeId, dispute, 'lost');
      expect(await sync(chargeId)).toMatchObject({
        added: 0,
        income: { status: 'disputed', disputeStatus: 'lost' },
      });

      expect(await entriesOf(income.id)).toEqual([
        ['income', 2_500, 'usd'],
        ['fee', -103, 'usd'],
        ['dispute', -2_500, 'usd'],
        ['dispute_fee', -1_500, 'usd'],
      ]);
      expect(await holdings()).toEqual([{ currency: 'usd', cents: -1_603 }]);
    });

    it('gets the money back when a dispute is won, less the fee Stripe keeps', async () => {
      const { paymentIntentId, chargeId } = pay();
      await recorded(paymentIntentId);
      const dispute = stripe.dispute(chargeId);
      await sync(chargeId);

      stripe.closeDispute(chargeId, dispute, 'won');

      expect(await sync(chargeId)).toMatchObject({
        added: 1,
        income: { status: 'recorded', disputeStatus: 'won' },
      });
      expect(await holdings()).toEqual([{ currency: 'usd', cents: 897 }]);
    });
  });

  describe('reading', () => {
    it('shows owners who paid, and everyone working in the project the rest', async () => {
      await addMember(memory, project.id, alan.userId, 'joining');
      const { paymentIntentId } = pay();
      const { income } = await recorded(paymentIntentId);

      const [owners] = (await memory.ledger.listIncome(ada, project.id)).items;
      expect(owners).toMatchObject({ payerEmail: 'backer@example.com', payerCountry: 'CA' });
      const [members] = (await memory.ledger.listIncome(grace, project.id)).items;
      expect(members).toEqual({ ...income, payerEmail: null, payerCountry: null });
      expect((await memory.ledger.getIncome(grace, project.id, income.id)).income).toEqual(members);
      expect((await memory.ledger.listLedger(grace, project.id)).page.items).toHaveLength(2);

      for (const outsider of [alan, linus]) {
        await expect(memory.ledger.listIncome(outsider, project.id)).rejects.toMatchObject({
          code: outsider === alan ? 'not_allowed' : 'project_not_found',
        });
        await expect(memory.ledger.listLedger(outsider, project.id)).rejects.toMatchObject({
          code: outsider === alan ? 'not_allowed' : 'project_not_found',
        });
      }
    });

    it("lists income newest first, by time, kind, source and a member's ref code", async () => {
      const first = await recorded(pay({ metadata: tagged({ kind: 'pledge' }) }).paymentIntentId);
      const second = await recorded(
        pay({
          createdAt: clock.advance({ hours: 1 }),
          metadata: tagged({ refCode: '7K2M9QXA' }),
        }).paymentIntentId,
      );
      const ids = (page: { items: readonly { id: string }[] }) => page.items.map(({ id }) => id);

      const page = await memory.ledger.listIncome(ada, project.id, { limit: 1 });
      expect(ids(page)).toEqual([second.income.id]);
      const next = await memory.ledger.listIncome(ada, project.id, { cursor: page.nextCursor });
      expect(ids(next)).toEqual([first.income.id]);
      expect(next.nextCursor).toBeNull();

      const typed = { refCode: ' 7k2m-9qxa ' };
      expect(ids(await memory.ledger.listIncome(ada, project.id, typed))).toEqual([
        second.income.id,
      ]);
      expect(ids(await memory.ledger.listIncome(ada, project.id, { kind: 'pledge' }))).toEqual([
        first.income.id,
      ]);
      const after = { from: second.income.paidAt };
      expect(ids(await memory.ledger.listIncome(ada, project.id, after))).toEqual([
        second.income.id,
      ]);
      const before = { to: second.income.paidAt, sourceKey: DEFAULT_SOURCE_KEY };
      expect(ids(await memory.ledger.listIncome(ada, project.id, before))).toEqual([
        first.income.id,
      ]);
    });

    it('refuses a filter that cannot match, and income it does not have', async () => {
      await expect(
        memory.ledger.listIncome(ada, project.id, { refCode: 'not-a-code' }),
      ).rejects.toBeInstanceOf(Validation);
      const now = clock.now();
      await expect(
        memory.ledger.listLedger(ada, project.id, { from: now, to: now }),
      ).rejects.toMatchObject({ code: 'invalid_filter' });
      await expect(memory.ledger.getIncome(ada, project.id, 'pi_test_1')).rejects.toBeInstanceOf(
        NotFound,
      );

      // Another project's income is not this one's.
      const { project: other } = await memory.projects.create(ada, { title: 'Summer' });
      const { income } = await recorded(
        pay({ metadata: tagged({ projectId: other.id }) }).paymentIntentId,
      );
      await expect(memory.ledger.getIncome(ada, project.id, income.id)).rejects.toMatchObject({
        code: 'income_not_found',
      });
    });
  });

  describe("Stripe's events", () => {
    const handlers = () => new Map(ledgerEventHandlers(memory.ledger).map((h) => [h.name, h]));

    function stored(
      type: string,
      object: Record<string, unknown>,
      endpoint: 'platform' | 'connect' = 'platform',
    ): StoredStripeEvent {
      const at = clock.now();
      return {
        id: `evt_test_${type}`,
        endpoint,
        type,
        account: endpoint === 'connect' ? 'acct_1Ada' : null,
        payload: { id: `evt_test_${type}`, object: 'event', type, data: { object } },
        createdAt: at,
        receivedAt: at,
        status: 'pending',
        attempts: 0,
        lastError: null,
        processedAt: null,
      };
    }

    it('records a payment that succeeded, however often its event comes', async () => {
      const { paymentIntentId } = pay();
      const event = stored('payment_intent.succeeded', {
        object: 'payment_intent',
        id: paymentIntentId,
      });
      const { types, handle } = handlers().get('ledger.payments')!;

      expect(types).toEqual(['payment_intent.succeeded']);
      await handle(event);
      await handle(event);

      expect((await memory.ledger.listIncome(ada, project.id)).items).toHaveLength(1);
    });

    it("syncs the charge of a refund or a dispute, and leaves members' own accounts alone", async () => {
      const { paymentIntentId, chargeId } = pay();
      const { income } = await recorded(paymentIntentId);
      const charges = handlers().get('ledger.charges')!;

      stripe.refund(chargeId, 1_000);
      await charges.handle(stored('charge.refunded', { object: 'charge', id: chargeId }));
      stripe.dispute(chargeId);
      const disputed = { object: 'dispute', id: 'du_test_1', charge: chargeId };
      await charges.handle(stored('charge.dispute.created', disputed, 'connect'));
      expect((await memory.ledger.getIncome(ada, project.id, income.id)).income).toMatchObject({
        status: 'partially_refunded',
      });
      await charges.handle(stored('charge.dispute.created', disputed));

      expect((await memory.ledger.getIncome(ada, project.id, income.id)).income).toMatchObject({
        status: 'disputed',
        refundedCents: 1_000,
      });
      expect(charges.types).toContain('charge.dispute.funds_reinstated');
    });

    it("fails, to be retried, on an event it can't read", async () => {
      const { handle } = handlers().get('ledger.charges')!;

      await expect(handle(stored('charge.refunded', { object: 'charge' }))).rejects.toThrow();
    });
  });
});
