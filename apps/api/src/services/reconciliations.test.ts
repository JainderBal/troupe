import { beforeEach, describe, expect, it } from 'vitest';
import { type PaymentTag, paymentMetadata, RECONCILIATION_WINDOW_MS } from '../domain/ledger.js';
import type { Project } from '../domain/projects.js';
import { DEFAULT_SOURCE_KEY } from '../domain/terms.js';
import type { Actor } from '../domain/users.js';
import type { PaymentList, PaymentRecord } from '../ports/payments.js';
import type { OutboxEvent } from '../repositories/outbox.js';
import { FixedClock } from '../testing/fixed-clock.js';
import { createMemoryIdentity, type MemoryIdentity, signedInAs } from '../testing/identity.js';
import { MemoryLogger } from '../testing/memory-logger.js';
import { type FakePaymentInput, FakePayments } from '../testing/payments.js';
import { addMember, createMemoryProjects, type MemoryProjects } from '../testing/projects.js';
import { SequentialIds } from '../testing/sequential-ids.js';

/** Stripe as the fake has it, except for what `drift` makes of each payment it lists. */
class DriftingPayments extends FakePayments {
  drift: (payment: PaymentRecord) => PaymentRecord = (payment) => payment;
  /** False when Stripe has more payments than a reconciliation reads. */
  complete = true;
  /** What happens in Troupe while Stripe answers. */
  whileListing: () => Promise<void> = () => Promise.resolve();

  override async listPayments(since: Date, limit: number): Promise<PaymentList> {
    const list = await super.listPayments(since, limit);
    await this.whileListing();
    return { payments: list.payments.map(this.drift), complete: this.complete && list.complete };
  }
}

describe('ReconciliationService', () => {
  let clock: FixedClock;
  let logger: MemoryLogger;
  let identity: MemoryIdentity;
  let memory: MemoryProjects;
  let stripe: DriftingPayments;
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
    stripe = new DriftingPayments();
    memory = createMemoryProjects(identity, { clock, ids, logger }, { payments: stripe });
    [ada, grace, alan, linus] = [
      await signIn('ada'),
      await signIn('grace'),
      await signIn('alan'),
      await signIn('linus'),
    ];
    ({ project } = await memory.projects.create(ada, { title: 'Spring launch' }));
    await addMember(memory, project.id, grace.userId);
    // What setting up the project told anyone is not what these tests are about.
    await memory.relayEvents();
    await memory.mail.email.clearMailbox();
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

  /** A backer pays $25 into the project now, and Stripe keeps $1.03 of it. */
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

  /** The type and data of the actor's notifications about reconciliations. */
  async function inbox(actor: Actor) {
    const page = await memory.notifications.list(actor, { limit: 100 });
    return page.items
      .map(({ notification: { type, data } }) => ({ type, data }))
      .filter(({ type }) => type === 'reconciliation_mismatch');
  }

  function events(type: string) {
    return [...identity.store.table<OutboxEvent>('outbox_events').values()]
      .filter((event) => event.type === type)
      .map(({ audience, payload }) => ({ audience, payload }));
  }

  it('records what a webhook dropped, once, and keeps each comparison', async () => {
    const heard = pay();
    await memory.ledger.recordPayment(heard.paymentIntentId);
    const dropped = pay({ createdAt: clock.advance({ minutes: 5 }) });
    const firstEnd = clock.advance({ hours: 1 });

    expect(await memory.reconciliations.sweep()).toEqual({
      projects: 1,
      checked: 2,
      recorded: 1,
      mismatches: 0,
      complete: true,
    });
    // Its webhook comes at last, and the next day's sweep finds nothing new.
    expect(await memory.ledger.recordPayment(dropped.paymentIntentId)).toMatchObject({
      kind: 'synced',
      added: 0,
    });
    clock.advance({ days: 1 });
    expect(await memory.reconciliations.sweep()).toMatchObject({ checked: 2, recorded: 0 });

    expect((await memory.ledger.listIncome(ada, project.id)).items).toHaveLength(2);
    expect((await memory.reconciliations.list(grace, project.id)).items).toMatchObject([
      { requestedBy: null, checked: 2, recorded: 0, mismatches: [] },
      {
        requestedBy: null,
        windowStart: new Date(firstEnd.getTime() - RECONCILIATION_WINDOW_MS),
        windowEnd: firstEnd,
        checked: 2,
        recorded: 1,
        mismatches: [],
      },
    ]);
    // Nothing differed, so no one hears about it.
    await memory.relayEvents();
    expect(await inbox(ada)).toEqual([]);
    const swept = logger.entries.filter(({ message }) => message === 'ledger swept');
    expect(swept.map(({ fields }) => [fields.projects, fields.recorded])).toEqual([
      [1, 1],
      [1, 0],
    ]);
  });

  it('syncs income behind Stripe, and keeps what still differs for the owners', async () => {
    // Stripe hasn't said what it kept of this one a day after it was paid.
    const unsettled = pay({ feeCents: null });
    await memory.ledger.recordPayment(unsettled.paymentIntentId);
    // A refund whose webhook never came: syncing catches the ledger up.
    const refunded = pay();
    await memory.ledger.recordPayment(refunded.paymentIntentId);
    stripe.refund(refunded.chargeId, 1_000);
    // Stripe's list says another amount, a refund and a dispute that its charge doesn't.
    const drifted = pay();
    await memory.ledger.recordPayment(drifted.paymentIntentId);
    stripe.drift = (payment) =>
      payment.id === drifted.paymentIntentId
        ? {
            ...payment,
            amountCents: 3_000,
            charge: { ...payment.charge!, refundedCents: 500, disputed: true },
          }
        : payment;
    // Troupe's payment, with a tag it can't read.
    const malformed = pay({ metadata: { ...tagged(), troupe_income_kind: 'tip' } });
    clock.advance({ hours: 25 });

    expect(await memory.reconciliations.sweep()).toEqual({
      projects: 1,
      checked: 4,
      recorded: 0,
      mismatches: 5,
      complete: true,
    });

    const [reconciliation] = (await memory.reconciliations.list(ada, project.id)).items;
    expect(reconciliation?.mismatches).toEqual([
      {
        code: 'fee_pending',
        paymentIntentId: unsettled.paymentIntentId,
        incomeId: expect.any(String) as unknown,
        message: `Stripe still hasn't settled ${unsettled.paymentIntentId}, a day after it was paid.`,
      },
      {
        code: 'amount_differs',
        paymentIntentId: drifted.paymentIntentId,
        incomeId: expect.any(String) as unknown,
        message: `The ledger has ${drifted.paymentIntentId} as 25.00 USD, but Stripe has 30.00 USD.`,
      },
      {
        code: 'refunds_differ',
        paymentIntentId: drifted.paymentIntentId,
        incomeId: expect.any(String) as unknown,
        message: `Stripe has refunded 5.00 USD of ${drifted.paymentIntentId}, but the ledger has 0.00 USD.`,
      },
      {
        code: 'dispute_differs',
        paymentIntentId: drifted.paymentIntentId,
        incomeId: expect.any(String) as unknown,
        message: `Stripe has a dispute of ${drifted.paymentIntentId}, but the ledger has none.`,
      },
      {
        code: 'not_recorded',
        paymentIntentId: malformed.paymentIntentId,
        incomeId: null,
        message:
          `Stripe has payment ${malformed.paymentIntentId}, but Troupe can't record it: ` +
          "Troupe's tag on it has no kind of income.",
      },
    ]);
    const { items } = await memory.ledger.listIncome(ada, project.id);
    expect(items.find(({ chargeId }) => chargeId === refunded.chargeId)).toMatchObject({
      status: 'partially_refunded',
      refundedCents: 1_000,
    });

    expect(events('reconciliation.completed')).toEqual([
      {
        audience: { kind: 'owners' },
        payload: { reconciliationId: reconciliation!.id, checked: 4, recorded: 0, mismatches: 5 },
      },
    ]);
    await memory.relayEvents();
    expect(await inbox(ada)).toEqual([
      {
        type: 'reconciliation_mismatch',
        data: { reconciliationId: reconciliation!.id, mismatches: 5 },
      },
    ]);
    expect(await inbox(grace)).toEqual([]);
    const emails = await memory.mail.email.mailbox();
    expect(emails.map(({ template, subject }) => ({ template, subject }))).toEqual([
      {
        template: 'reconciliation-mismatch',
        subject: "Payments in Spring launch don't match Stripe's records",
      },
    ]);
  });

  it('answers that the project went when its owner deleted it while Stripe was read', async () => {
    const { project: fresh } = await memory.projects.create(ada, { title: 'Autumn launch' });
    stripe.whileListing = () => memory.projects.delete(ada, fresh.id);

    await expect(memory.reconciliations.reconcile(ada, fresh.id)).rejects.toMatchObject({
      code: 'project_not_found',
    });
    expect(
      await memory.reconciliationRepository.list(fresh.id, { before: null, limit: 10 }),
    ).toEqual([]);
  });

  it('lets an owner reconcile now, and everyone working in the project read the record', async () => {
    await addMember(memory, project.id, alan.userId, 'joining');
    pay();

    const reconciliation = await memory.reconciliations.reconcile(ada, project.id);

    expect(reconciliation).toMatchObject({
      projectId: project.id,
      requestedBy: ada.userId,
      windowStart: new Date(clock.now().getTime() - RECONCILIATION_WINDOW_MS),
      windowEnd: clock.now(),
      checked: 1,
      recorded: 1,
      mismatches: [],
    });
    expect((await memory.reconciliations.list(grace, project.id)).items).toEqual([reconciliation]);
    await expect(memory.reconciliations.reconcile(grace, project.id)).rejects.toMatchObject({
      code: 'not_allowed',
    });
    await expect(memory.reconciliations.list(alan, project.id)).rejects.toMatchObject({
      code: 'not_allowed',
    });
    await expect(memory.reconciliations.reconcile(linus, project.id)).rejects.toMatchObject({
      code: 'project_not_found',
    });

    // Another project's payments are that project's to reconcile.
    const { project: other } = await memory.projects.create(ada, { title: 'Summer' });
    pay({ metadata: tagged({ projectId: other.id }) });
    expect(await memory.reconciliations.reconcile(ada, project.id)).toMatchObject({
      checked: 1,
      recorded: 0,
    });
  });

  it("skips what hasn't succeeded or isn't Troupe's, and says when it read only the latest", async () => {
    pay({ status: 'processing' });
    pay({ metadata: { order: '42' } });
    const unreadable = pay({ metadata: { troupe_project_id: 'project-1' } });
    stripe.complete = false;

    expect(await memory.reconciliations.sweep()).toEqual({
      projects: 0,
      checked: 0,
      recorded: 0,
      mismatches: 0,
      complete: false,
    });
    expect(logger.find('reconciliation read only the latest payments')).toBeDefined();
    expect(logger.find('payment tag names no project')?.fields).toEqual({
      paymentIntentId: unreadable.paymentIntentId,
    });
  });

  it('keeps at most 100 mismatches', async () => {
    for (let n = 0; n < 101; n += 1) pay({ metadata: { ...tagged(), troupe_source_key: 'x' } });

    expect(await memory.reconciliations.sweep()).toMatchObject({ checked: 101, mismatches: 100 });
  });

  it("can't reconcile while payments are off, and the sweep has nothing to do", async () => {
    const off = createMemoryProjects(
      identity,
      { clock, ids: new SequentialIds(), logger },
      { payments: null },
    );

    await expect(off.reconciliations.reconcile(grace, project.id)).rejects.toMatchObject({
      code: 'not_allowed',
    });
    await expect(off.reconciliations.reconcile(ada, project.id)).rejects.toMatchObject({
      code: 'stripe_off',
    });
    expect(await off.reconciliations.sweep()).toBeNull();
    expect(logger.find('ledger sweep skipped: Stripe is off')).toBeDefined();
  });

  it('runs outside any unit of work, since it calls Stripe', async () => {
    await expect(identity.unitOfWork.run(() => memory.reconciliations.sweep())).rejects.toThrow(
      'ReconciliationService.sweep calls Stripe, so it runs outside a unit.',
    );
  });
});
