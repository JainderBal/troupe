import { beforeEach, describe, expect, it } from 'vitest';
import { paymentMetadata } from '../domain/ledger.js';
import { TRANSFER_METADATA } from '../domain/payouts.js';
import type { Project } from '../domain/projects.js';
import { DEFAULT_SOURCE_KEY } from '../domain/terms.js';
import type { Actor } from '../domain/users.js';
import { registerJobs } from '../jobs/definition.js';
import { payoutsConsumer, reverseTransferJob, sendPayoutJob } from '../jobs/payouts.js';
import type { NewTransfer, TransferRecord } from '../ports/payments.js';
import type { OutboxEvent } from '../repositories/outbox.js';
import type { StoredStripeEvent } from '../repositories/stripe-events.js';
import { FixedClock } from '../testing/fixed-clock.js';
import { createMemoryIdentity, type MemoryIdentity, signedInAs } from '../testing/identity.js';
import { stubJobServices } from '../testing/jobs.js';
import { MemoryLogger } from '../testing/memory-logger.js';
import { FakePayments } from '../testing/payments.js';
import { addMember, createMemoryProjects, type MemoryProjects } from '../testing/projects.js';
import { SequentialIds } from '../testing/sequential-ids.js';
import { payoutEventHandlers, type PayoutView } from './payouts.js';

const START = '2027-03-01T10:00:00.000Z';
const CUT = 'https://youtu.be/nightmarket';

/** Stripe, faked, which can make a transfer and lose its answer, as after a timeout. */
class LossyPayments extends FakePayments {
  /** How many of the next transfers Stripe makes without the answer arriving. */
  lose = 0;

  override async createTransfer(input: NewTransfer): Promise<TransferRecord> {
    const record = await super.createTransfer(input);
    if (this.lose > 0) {
      this.lose -= 1;
      throw new Error('Stripe timed out.');
    }
    return record;
  }
}

describe('PayoutService (#40)', () => {
  let clock: FixedClock;
  let logger: MemoryLogger;
  let ids: SequentialIds;
  let identity: MemoryIdentity;
  let memory: MemoryProjects;
  let stripe: LossyPayments;
  /** Owns the project: half of everything. */
  let ada: Actor;
  /** A member: 30%. */
  let grace: Actor;
  /** A member: 20%. */
  let linus: Actor;
  let project: Project;
  /** The events the payouts consumer has heard, by id. */
  let heardIds: Set<string>;

  beforeEach(async () => {
    clock = new FixedClock(START);
    logger = new MemoryLogger();
    ids = new SequentialIds();
    stripe = new LossyPayments();
    identity = createMemoryIdentity({ clock, ids, logger });
    memory = createMemoryProjects(identity, { clock, ids, logger }, { payments: stripe });
    heardIds = new Set();
    [ada, grace, linus] = [await signIn('ada'), await signIn('grace'), await signIn('linus')];
    ({ project } = await memory.projects.create(ada, {
      title: 'Night Market',
      description: 'A short film shot across three channels.',
    }));
    await addMember(memory, project.id, grace.userId);
    await addMember(memory, project.id, linus.userId);
    await agree();
    await memory.lifecycle.activate(ada, project.id);
    await registerJobs(
      memory.payoutJobs,
      [sendPayoutJob, reverseTransferJob],
      stubJobServices({ payouts: memory.payouts }),
    );
  });

  async function signIn(name: string): Promise<Actor> {
    const result = await identity.identity.authenticate(new Headers(signedInAs(name)));
    if (!result.ok) throw new Error(`could not sign ${name} in`);
    return result.actor;
  }

  const agent = (actor: Actor): Actor => ({ ...actor, via: 'claude_code' });

  /** Ada proposes terms, half to her, 30% to Grace and 20% to Linus, and both accept. */
  async function agree(
    deliverables: readonly { userId: string; description: string }[] = [],
  ): Promise<void> {
    const proposal = await memory.terms.propose(ada, project.id, {
      deliverables,
      split: [
        { userId: ada.userId, bps: 5_000 },
        { userId: grace.userId, bps: 3_000 },
        { userId: linus.userId, bps: 2_000 },
      ],
    });
    for (const member of [grace, linus]) {
      await memory.terms.accept(member, project.id, proposal.version);
    }
  }

  /**
   * Someone buys the finished film, $103 of which Stripe keeps $3, and Troupe records it: $100
   * for the project. Returns its income line and charge.
   */
  async function pay(amountCents = 10_300, feeCents = 300) {
    const payment = stripe.pay({
      amountCents,
      feeCents,
      createdAt: clock.now(),
      metadata: paymentMetadata({
        projectId: project.id,
        kind: 'sale',
        sourceKey: DEFAULT_SOURCE_KEY,
        originId: null,
        refCode: null,
      }),
    });
    const outcome = await memory.ledger.recordPayment(payment.id);
    if (outcome.kind === 'skipped') throw new Error(`skipped: ${outcome.reason}`);
    clock.advance({ minutes: 1 });
    return { incomeId: outcome.income.id, chargeId: payment.charge!.id };
  }

  /** Stripe refunds part of a charge, and Troupe hears of it. */
  async function refund(chargeId: string, amountCents: number): Promise<void> {
    stripe.refund(chargeId, amountCents);
    await memory.ledger.syncCharge(chargeId);
    clock.advance({ minutes: 1 });
  }

  /** Hands every event the payouts consumer hasn't heard yet to it, each in a unit, in order. */
  async function heard(): Promise<void> {
    const types = payoutsConsumer.types as readonly string[];
    const services = stubJobServices({ payouts: memory.payouts });
    for (const event of identity.store.table<OutboxEvent>('outbox_events').values()) {
      if (heardIds.has(event.id) || !types.includes(event.type)) continue;
      heardIds.add(event.id);
      await memory.unitOfWork.run(() =>
        payoutsConsumer.handle({ ...event, positions: [] }, services),
      );
    }
  }

  /** Ada completes the project, and Troupe proposes its first payout. */
  async function complete(): Promise<void> {
    await memory.lifecycle.complete(ada, project.id);
    await heard();
  }

  /** The member finishes onboarding: their payout account can receive money. Returns it. */
  async function enable(actor: Actor): Promise<string> {
    const { account } = await memory.payoutAccounts.create(actor, { country: 'CA' });
    stripe.completeOnboarding(account.stripeAccountId);
    await memory.payoutAccounts.refresh(actor);
    return account.stripeAccountId;
  }

  async function enableAll(): Promise<void> {
    for (const actor of [ada, grace, linus]) await enable(actor);
  }

  async function latest(): Promise<PayoutView> {
    const [view] = (await memory.payouts.list(ada, project.id)).items;
    if (view === undefined) throw new Error('no payout');
    return view;
  }

  /** Each of them approves the payout's statement as it stands, by hand. */
  async function approveAll(actors: readonly Actor[] = [ada, grace, linus]): Promise<PayoutView> {
    let view = await latest();
    for (const actor of actors) {
      view = await memory.payouts.approve(actor, project.id, view.payout.id, {
        statementVersion: view.payout.statementVersion,
      });
      clock.advance({ seconds: 1 });
    }
    return view;
  }

  /** Every job due now, and the next minutes' retries. */
  async function drain(): Promise<void> {
    await memory.payoutJobs.drain();
  }

  function outbox(type: string): OutboxEvent[] {
    return [...identity.store.table<OutboxEvent>('outbox_events').values()].filter(
      (event) => event.type === type,
    );
  }

  function events(type: string) {
    return outbox(type).map(({ actorId, via, audience, payload }) => ({
      actorId,
      via,
      audience,
      payload,
    }));
  }

  /** What Stripe sent, to whom. */
  function sent(): { destination: string; amountCents: number }[] {
    return [...stripe.transfers.values()].map(({ destination, amountCents }) => ({
      destination,
      amountCents,
    }));
  }

  async function ledger(kind: string) {
    const entries = await memory.ledgerRepository.list(project.id, {
      from: null,
      to: null,
      before: null,
      limit: 100,
    });
    return entries
      .filter((entry) => entry.kind === kind)
      .map(({ cents, memberId }) => ({ cents, memberId }))
      .sort((a, b) => a.cents - b.cents);
  }

  async function rejection(promise: Promise<unknown>): Promise<unknown> {
    try {
      await promise;
    } catch (error) {
      return error;
    }
    throw new Error('expected a refusal');
  }

  const shares = (version: number, ...cents: readonly number[]) =>
    [ada, grace, linus]
      .map(({ userId }, index) => ({
        kind: 'share' as const,
        userId,
        agreementVersion: version,
        cents: cents[index]!,
      }))
      .filter(({ cents: amount }) => amount > 0);

  describe('proposing', () => {
    it('proposes the first payout as the project is completed, in the agreed order', async () => {
      const { incomeId } = await pay();

      await complete();

      const view = await latest();
      expect(view.payout).toMatchObject({
        number: 1,
        status: 'proposed',
        statementVersion: 1,
        currency: 'usd',
        proposedBy: null,
        approvals: [],
      });
      expect(view.payout.statement).toEqual({
        currency: 'usd',
        heldCents: 10_000,
        income: [{ incomeId, agreementVersion: 1, cents: 10_000 }],
        lines: shares(1, 5_000, 3_000, 2_000),
        payees: [
          { userId: ada.userId, cents: 5_000 },
          { userId: grace.userId, cents: 3_000 },
          { userId: linus.userId, cents: 2_000 },
        ].map(({ userId, cents }) => ({
          userId,
          grossCents: cents,
          recoveredCents: 0,
          transferCents: cents,
          costRepaidCents: 0,
        })),
      });
      expect(view.awaiting).toEqual([ada.userId, grace.userId, linus.userId]);
      expect(view.transfers).toEqual([]);
      expect(events('payout.proposed')).toEqual([
        {
          actorId: ada.userId,
          via: 'system',
          audience: { kind: 'members' },
          payload: {
            payoutId: view.payout.id,
            number: 1,
            statementVersion: 1,
            heldCents: 10_000,
            currency: 'usd',
          },
        },
      ]);

      // Hearing of the completion again proposes no other.
      expect(await memory.payouts.proposeOnCompletion(project.id)).toBe(0);
      expect((await memory.payouts.list(grace, project.id)).items).toHaveLength(1);
    });

    it('proposes nothing as the project is completed when it holds nothing', async () => {
      await complete();
      expect((await memory.payouts.list(ada, project.id)).items).toEqual([]);
    });

    it('lets an owner propose a payout of later income, one open at a time', async () => {
      await enableAll();
      await pay();
      await complete();
      const first = await latest();
      expect(await rejection(memory.payouts.propose(ada, project.id))).toMatchObject({
        code: 'payout_open',
        details: { payoutId: first.payout.id },
      });
      await approveAll();
      await drain();
      expect(await rejection(memory.payouts.propose(ada, project.id))).toMatchObject({
        code: 'nothing_to_pay_out',
      });

      const { incomeId } = await pay(20_600, 600);
      await heard();
      const second = await memory.payouts.propose(ada, project.id);

      expect(second.payout).toMatchObject({
        number: 2,
        proposedBy: ada.userId,
        status: 'proposed',
      });
      expect(second.payout.statement.income).toEqual([
        { incomeId, agreementVersion: 1, cents: 20_000 },
      ]);
      expect(second.payout.statement.lines).toEqual(shares(1, 10_000, 6_000, 4_000));
      expect(
        (await memory.payouts.list(linus, project.id)).items.map((v) => v.payout.number),
      ).toEqual([2, 1]);
    });

    it('refuses payouts before the project is done, to members and to agents', async () => {
      await pay();
      expect(await rejection(memory.payouts.propose(ada, project.id))).toMatchObject({
        code: 'project_not_done',
      });
      await complete();
      const { payout } = await latest();

      expect(await rejection(memory.payouts.propose(grace, project.id))).toMatchObject({
        code: 'not_allowed',
      });
      for (const attempt of [
        memory.payouts.propose(agent(ada), project.id),
        memory.payouts.get(agent(ada), project.id, payout.id),
        memory.payouts.list(agent(grace), project.id),
        memory.payouts.approve(agent(grace), project.id, payout.id, { statementVersion: 1 }),
        memory.payouts.decline(agent(grace), project.id, payout.id, {
          statementVersion: 1,
          comment: 'No.',
        }),
        memory.payouts.myTransfers(agent(grace)),
      ]) {
        expect(await rejection(attempt)).toMatchObject({ code: 'agent_not_allowed' });
      }
      expect(await rejection(memory.payouts.get(ada, project.id, ada.userId))).toMatchObject({
        code: 'payout_not_found',
      });
    });
  });

  describe('approving by hand', () => {
    it('moves no money until everyone approved the same version, then sends each their cut', async () => {
      const accounts = [await enable(ada), await enable(grace), await enable(linus)];
      await pay();
      await complete();
      const { payout } = await latest();

      const one = await memory.payouts.approve(ada, project.id, payout.id, { statementVersion: 1 });
      expect(one.awaiting).toEqual([grace.userId, linus.userId]);
      const two = await memory.payouts.approve(grace, project.id, payout.id, {
        statementVersion: 1,
      });
      // Approving again changes nothing.
      expect(
        await memory.payouts.approve(grace, project.id, payout.id, { statementVersion: 1 }),
      ).toEqual(two);
      expect(two.payout.status).toBe('proposed');
      expect(two.transfers).toEqual([]);
      expect(memory.payoutJobs.jobs).toEqual([]);

      const last = await memory.payouts.approve(linus, project.id, payout.id, {
        statementVersion: 1,
      });

      expect(last.payout).toMatchObject({ status: 'paying', approvedAt: clock.now() });
      expect(last.awaiting).toEqual([]);
      expect(
        last.transfers.map(({ userId, amountCents, status }) => [userId, amountCents, status]),
      ).toEqual([
        [ada.userId, 5_000, 'pending'],
        [grace.userId, 3_000, 'pending'],
        [linus.userId, 2_000, 'pending'],
      ]);
      expect(sent()).toEqual([]);

      await drain();

      expect(sent()).toEqual([
        { destination: accounts[0], amountCents: 5_000 },
        { destination: accounts[1], amountCents: 3_000 },
        { destination: accounts[2], amountCents: 2_000 },
      ]);
      const transfer = [...stripe.transfers.values()][1]!;
      expect(transfer).toMatchObject({
        currency: 'usd',
        group: `payout_${payout.id}`,
        metadata: {
          [TRANSFER_METADATA.projectId]: project.id,
          [TRANSFER_METADATA.payoutId]: payout.id,
          [TRANSFER_METADATA.transferId]: last.transfers[1]!.id,
        },
      });
      expect(transfer).not.toHaveProperty('sourceChargeId');
      const paid = await memory.payouts.get(grace, project.id, payout.id);
      expect(paid.payout).toMatchObject({ status: 'paid', paidAt: clock.now() });
      expect(paid.transfers.every(({ status }) => status === 'sent')).toBe(true);
      expect(await ledger('transfer')).toEqual([
        { cents: -5_000, memberId: ada.userId },
        { cents: -3_000, memberId: grace.userId },
        { cents: -2_000, memberId: linus.userId },
      ]);
      expect(outbox('payout.member_approved')).toHaveLength(3);
      expect(events('payout.approved')).toMatchObject([
        { actorId: linus.userId, via: 'web', payload: { transfers: 3, statementVersion: 1 } },
      ]);
      expect(outbox('transfer.sent')).toHaveLength(3);
      expect(outbox('payout.paid')).toHaveLength(1);
    });

    it('starts the approvals again when income arrives before the last approval', async () => {
      await pay();
      await complete();
      const { payout } = await latest();
      await memory.payouts.approve(ada, project.id, payout.id, { statementVersion: 1 });
      await memory.payouts.approve(grace, project.id, payout.id, { statementVersion: 1 });

      await pay();
      await heard();

      const restated = await memory.payouts.get(linus, project.id, payout.id);
      expect(restated.payout).toMatchObject({ statementVersion: 2, approvals: [] });
      expect(restated.payout.statement.heldCents).toBe(20_000);
      expect(restated.awaiting).toEqual([ada.userId, grace.userId, linus.userId]);
      expect(events('payout.restated')).toMatchObject([
        { via: 'system', payload: { statementVersion: 2, heldCents: 20_000 } },
      ]);
      expect(
        await rejection(
          memory.payouts.approve(linus, project.id, payout.id, { statementVersion: 1 }),
        ),
      ).toMatchObject({ code: 'payout_statement_superseded', details: { statementVersion: 2 } });

      const approved = await approveAll();
      expect(approved.transfers.map(({ amountCents }) => amountCents)).toEqual([
        10_000, 6_000, 4_000,
      ]);
    });

    it('works the statement out again at the last approval, before any money moves', async () => {
      await pay();
      await complete();
      const { payout } = await latest();
      await memory.payouts.approve(ada, project.id, payout.id, { statementVersion: 1 });
      await memory.payouts.approve(grace, project.id, payout.id, { statementVersion: 1 });
      // Income came in, and the payouts consumer hasn't heard of it yet.
      await pay();

      expect(
        await rejection(
          memory.payouts.approve(linus, project.id, payout.id, { statementVersion: 1 }),
        ),
      ).toMatchObject({ code: 'payout_statement_superseded', details: { statementVersion: 2 } });

      expect((await latest()).payout).toMatchObject({
        status: 'proposed',
        statementVersion: 2,
        approvals: [],
      });
      expect(await memory.transferRepository.ofPayout(payout.id)).toEqual([]);
      expect(outbox('payout.restated')).toHaveLength(1);
    });

    it('is declined with a comment, after which an owner proposes another', async () => {
      await pay();
      await complete();
      const { payout } = await latest();
      expect(
        await rejection(
          memory.payouts.decline(grace, project.id, payout.id, {
            statementVersion: 1,
            comment: ' ',
          }),
        ),
      ).toMatchObject({ code: 'payout_comment_invalid' });

      const declined = await memory.payouts.decline(grace, project.id, payout.id, {
        statementVersion: 1,
        comment: 'My second cut is missing.',
      });

      expect(declined.payout).toMatchObject({
        status: 'declined',
        declinedBy: grace.userId,
        comment: 'My second cut is missing.',
      });
      expect(declined.awaiting).toEqual([]);
      expect(events('payout.declined')).toMatchObject([{ actorId: grace.userId, via: 'web' }]);
      expect(
        await rejection(
          memory.payouts.approve(ada, project.id, payout.id, { statementVersion: 1 }),
        ),
      ).toMatchObject({ code: 'payout_not_open' });
      const again = await memory.payouts.propose(ada, project.id);
      expect(again.payout).toMatchObject({ number: 2, statementVersion: 1, status: 'proposed' });
    });
  });

  describe('sending', () => {
    it("lands each member's cut in their own payout account's balance (#149)", async () => {
      await enableAll();
      await pay();
      await complete();
      await approveAll();
      await drain();
      expect((await latest()).payout.status).toBe('paid');

      for (const [actor, cut] of [
        [ada, 5_000],
        [grace, 3_000],
        [linus, 2_000],
      ] as const) {
        expect(await memory.payoutAccounts.balance(actor)).toEqual({
          available: [{ currency: 'usd', amountCents: cut }],
          pending: [],
          bankPayouts: [],
        });
      }
    });

    it("holds a member's transfer until their payout account can receive it", async () => {
      await enable(ada);
      await enable(grace);
      await pay();
      await complete();

      const approved = await approveAll();
      const held = approved.transfers.find(({ userId }) => userId === linus.userId)!;
      expect(held).toMatchObject({ status: 'held', amountCents: 2_000 });
      expect(events('transfer.held')).toEqual([
        {
          actorId: ada.userId,
          via: 'system',
          audience: { kind: 'users', userIds: [linus.userId] },
          payload: {
            payoutId: approved.payout.id,
            transferId: held.id,
            userId: linus.userId,
            amountCents: 2_000,
            currency: 'usd',
          },
        },
      ]);
      await drain();
      expect(sent().map(({ amountCents }) => amountCents)).toEqual([5_000, 3_000]);
      expect((await latest()).payout.status).toBe('paying');

      // Linus finishes onboarding: hearing of it, twice, sends what was held once.
      const account = await enable(linus);
      await heard();
      const [enabled] = outbox('payout_account.updated').filter(
        ({ actorId, payload }) => actorId === linus.userId && payload.status === 'enabled',
      );
      await memory.unitOfWork.run(() =>
        payoutsConsumer.handle(
          { ...enabled!, positions: [] },
          stubJobServices({ payouts: memory.payouts }),
        ),
      );
      await drain();

      expect(sent()).toEqual([
        expect.objectContaining({ amountCents: 5_000 }),
        expect.objectContaining({ amountCents: 3_000 }),
        { destination: account, amountCents: 2_000 },
      ]);
      expect((await latest()).payout.status).toBe('paid');
    });

    it("never sends a transfer twice, even when Stripe's answer is lost", async () => {
      await enableAll();
      await pay();
      await complete();
      await approveAll();
      stripe.lose = 1;

      await drain();

      const failed = (await latest()).transfers[0]!;
      expect(failed).toMatchObject({ userId: ada.userId, status: 'failed' });
      expect(await memory.transferRepository.get(failed.id)).toMatchObject({
        lastError: 'Stripe timed out.',
        sendingAt: null,
      });
      expect(logger.find('transfer failed')).toBeDefined();
      expect(memory.payoutJobs.jobs).toMatchObject([{ state: 'retry', attempts: 1 }]);

      // A day later Stripe has forgotten the request: the job finds the transfer it made.
      stripe.forgetKeys();
      clock.advance({ minutes: 2 });
      await drain();

      expect(sent().map(({ amountCents }) => amountCents)).toEqual([5_000, 3_000, 2_000]);
      expect((await latest()).payout.status).toBe('paid');
      expect(await ledger('transfer')).toHaveLength(3);
      expect(memory.payoutJobs.jobs).toMatchObject([{ state: 'completed' }]);
    });

    it('takes what Stripe says came back of a transfer, as from its dashboard', async () => {
      await enableAll();
      await pay();
      await complete();
      await approveAll();
      await drain();
      const [transfer] = [...stripe.transfers.values()];
      stripe.reverseByHand(transfer!.id, 500);

      const [handler] = payoutEventHandlers(memory.payouts);
      const event: StoredStripeEvent = {
        id: 'evt_test_reversed',
        endpoint: 'platform',
        type: 'transfer.reversed',
        account: null,
        payload: { data: { object: { id: transfer!.id, object: 'transfer' } } },
        createdAt: clock.now(),
        receivedAt: clock.now(),
        status: 'pending',
        attempts: 0,
        lastError: null,
        processedAt: null,
      };
      await handler!.handle(event);
      await handler!.handle(event);
      // Not Troupe's own account's event, or not a transfer: nothing to do.
      await handler!.handle({ ...event, endpoint: 'connect' });

      const ours = (await latest()).transfers[0]!;
      expect(ours).toMatchObject({ userId: ada.userId, status: 'partially_reversed' });
      expect(await memory.transferRepository.get(ours.id)).toMatchObject({ reversedCents: 500 });
      expect(await ledger('transfer_reversal')).toEqual([{ cents: 500, memberId: ada.userId }]);
    });
  });

  describe('refunds after a payout', () => {
    it("takes each member's part of a refund back from their transfer", async () => {
      await enableAll();
      const { chargeId, incomeId } = await pay();
      await complete();
      const { payout } = await approveAll();
      await drain();

      await refund(chargeId, 5_000);
      await heard();
      await drain();

      expect(events('payout.unwound')).toMatchObject([
        { payload: { payoutId: payout.id, incomeId, cents: 5_000, currency: 'usd' } },
      ]);
      expect(
        [...stripe.transfers.values()].map(({ reversals }) => reversals.map((r) => r.amountCents)),
      ).toEqual([[2_500], [1_500], [1_000]]);
      expect((await latest()).transfers.map(({ status }) => status)).toEqual([
        'partially_reversed',
        'partially_reversed',
        'partially_reversed',
      ]);
      expect(await ledger('transfer_reversal')).toEqual([
        { cents: 1_000, memberId: linus.userId },
        { cents: 1_500, memberId: grace.userId },
        { cents: 2_500, memberId: ada.userId },
      ]);
      expect(events('transfer.reversed')).toMatchObject([
        {
          audience: { kind: 'users', userIds: [ada.userId] },
          payload: { reversedCents: 2_500, carriedCents: 0 },
        },
        {
          audience: { kind: 'users', userIds: [grace.userId] },
          payload: { reversedCents: 1_500, carriedCents: 0 },
        },
        {
          audience: { kind: 'users', userIds: [linus.userId] },
          payload: { reversedCents: 1_000, carriedCents: 0 },
        },
      ]);
      // A second partial refund is given back too.
      await refund(chargeId, 1_000);
      await heard();
      await drain();
      expect(
        [...stripe.transfers.values()].map(({ reversals }) =>
          reversals.reduce((sum, { amountCents }) => sum + amountCents, 0),
        ),
      ).toEqual([3_000, 1_800, 1_200]);
      expect(await rejection(memory.payouts.propose(ada, project.id))).toMatchObject({
        code: 'nothing_to_pay_out',
      });
    });

    it("carries what Stripe can't take back, and takes it from their next transfer", async () => {
      await enable(ada);
      const graceAccount = await enable(grace);
      await enable(linus);
      const { chargeId } = await pay();
      await complete();
      await approveAll();
      await drain();
      stripe.cantGiveBack.add(graceAccount);

      await refund(chargeId, 5_000);
      await heard();
      await drain();

      expect(events('transfer.reversed').map(({ payload }) => payload)).toMatchObject([
        { userId: ada.userId, reversedCents: 2_500, carriedCents: 0 },
        { userId: grace.userId, reversedCents: 0, carriedCents: 1_500 },
        { userId: linus.userId, reversedCents: 1_000, carriedCents: 0 },
      ]);

      // Later income: what she owes comes off her next transfer.
      await pay();
      await heard();
      const next = await memory.payouts.propose(ada, project.id);
      expect(next.payout.statement.heldCents).toBe(8_500);
      expect(next.payout.statement.payees).toEqual([
        {
          userId: ada.userId,
          grossCents: 4_250,
          recoveredCents: 0,
          transferCents: 4_250,
          costRepaidCents: 0,
        },
        {
          userId: grace.userId,
          grossCents: 2_550,
          recoveredCents: 1_500,
          transferCents: 1_050,
          costRepaidCents: 0,
        },
        {
          userId: linus.userId,
          grossCents: 1_700,
          recoveredCents: 0,
          transferCents: 1_700,
          costRepaidCents: 0,
        },
      ]);
      await approveAll();
      await drain();
      expect(sent().slice(3)).toEqual([
        expect.objectContaining({ amountCents: 4_250 }),
        { destination: graceAccount, amountCents: 1_050 },
        expect.objectContaining({ amountCents: 1_700 }),
      ]);

      // Paid down: what is left of the income goes out with nothing taken from her.
      const last = await memory.payouts.propose(ada, project.id);
      expect(last.payout.statement.heldCents).toBe(1_500);
      expect(last.payout.statement.payees.every(({ recoveredCents }) => recoveredCents === 0)).toBe(
        true,
      );
    });

    it("takes a refund off a transfer that hasn't gone yet", async () => {
      await enable(ada);
      await enable(grace);
      const { chargeId } = await pay();
      await complete();
      await approveAll();
      await drain();

      await refund(chargeId, 5_000);
      await heard();
      await drain();

      const linusTransfer = (await latest()).transfers[2]!;
      expect(linusTransfer).toMatchObject({
        userId: linus.userId,
        status: 'held',
        amountCents: 1_000,
      });
      expect(stripe.transfers.size).toBe(2);

      await enable(linus);
      await heard();
      await drain();
      expect(sent()[2]).toMatchObject({ amountCents: 1_000 });
      expect((await latest()).payout.status).toBe('paid');
    });
  });

  describe('the sweep', () => {
    it('sends again what failed, and reminds a member whose money waits, once', async () => {
      await enable(ada);
      await enable(grace);
      await pay();
      await complete();
      await approveAll();
      stripe.balanceShort = true;
      await drain();
      expect((await latest()).transfers.map(({ status }) => status)).toEqual([
        'failed',
        'failed',
        'held',
      ]);

      stripe.balanceShort = false;
      clock.advance({ hours: 1 });
      expect(await memory.payouts.sweep()).toEqual({ restarted: 1, reminded: 0, failed: 0 });
      await drain();
      expect(sent().map(({ amountCents }) => amountCents)).toEqual([5_000, 3_000]);

      clock.advance({ days: 14 });
      expect(await memory.payouts.sweep()).toMatchObject({ reminded: 1 });
      expect(await memory.payouts.sweep()).toMatchObject({ reminded: 0 });
      expect(events('transfer.still_held')).toMatchObject([
        { audience: { kind: 'users', userIds: [linus.userId] }, payload: { amountCents: 2_000 } },
      ]);
    });
  });

  describe("a member's own transfers", () => {
    it('lists what payouts sent them, with the project, newest first', async () => {
      await enableAll();
      await pay();
      await complete();
      await approveAll();
      await drain();

      const page = await memory.payouts.myTransfers(grace);

      expect(page.items).toMatchObject([
        {
          project: { id: project.id, title: 'Night Market' },
          transfer: { userId: grace.userId, amountCents: 3_000, status: 'sent' },
        },
      ]);
      expect(page.nextCursor).toBeNull();
      expect((await memory.payouts.myTransfers(ada)).items).toHaveLength(1);
    });
  });

  describe('earned by delivering', () => {
    it("pays whoever finished a member's part, and nobody for a part nobody finished", async () => {
      await agree([
        { userId: grace.userId, description: 'Cut the trailer' },
        { userId: linus.userId, description: 'Design the poster' },
      ]);
      const agreement = (await memory.agreementRepository.current(project.id))!;
      // Linus cut Grace's trailer, and Ada approved it; nobody designed the poster.
      const task = await memory.tasks.create(ada, project.id, {
        title: 'Cut the trailer',
        assigneeId: linus.userId,
        deliverableKey: agreement.deliverables[0]!.key,
        requiresReview: true,
        status: 'in_progress',
      });
      const { submission } = await memory.submissions.submit(linus, project.id, task.id, {
        links: [CUT],
      });
      await memory.reviews.review(ada, project.id, submission.id, {
        revision: 1,
        decision: 'approve',
      });
      await pay();

      await complete();

      expect((await latest()).payout.statement.lines).toEqual([
        { kind: 'share', userId: ada.userId, agreementVersion: agreement.version, cents: 6_250 },
        { kind: 'share', userId: linus.userId, agreementVersion: agreement.version, cents: 3_750 },
      ]);
    });
  });
});
