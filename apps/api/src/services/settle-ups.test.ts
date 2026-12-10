import { beforeEach, describe, expect, it } from 'vitest';
import type { Asset } from '../domain/assets.js';
import { Forbidden, NotFound } from '../domain/errors.js';
import { paymentMetadata } from '../domain/ledger.js';
import type { Project } from '../domain/projects.js';
import {
  MAX_SETTLE_UPS_PER_MONTH,
  type SettleUp,
  type SettleUpInput,
} from '../domain/settle-ups.js';
import type { SourceInput } from '../domain/terms.js';
import type { Actor } from '../domain/users.js';
import type { OutboxEvent } from '../repositories/outbox.js';
import type { StoredStripeEvent } from '../repositories/stripe-events.js';
import { checkoutIdOf } from '../testing/campaigns.js';
import { FixedClock } from '../testing/fixed-clock.js';
import { createMemoryIdentity, type MemoryIdentity, signedInAs } from '../testing/identity.js';
import { MemoryLogger } from '../testing/memory-logger.js';
import { checkoutEvent, FakePayments } from '../testing/payments.js';
import { addMember, createMemoryProjects, type MemoryProjects } from '../testing/projects.js';
import { SequentialIds } from '../testing/sequential-ids.js';
import { TEST_WEB_ORIGIN } from '../testing/web-origin.js';
import { settleUpEventHandlers } from './settle-ups.js';

const HOUR = 60 * 60_000;
const ADSENSE = 'AdSense on the shared upload';
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** A PNG's first bytes, then zeros up to `size`. */
function png(size = 64): Uint8Array {
  const bytes = new Uint8Array(size);
  bytes.set(PNG_SIGNATURE);
  return bytes;
}

/** An MP4's first box, then zeros up to `size`. */
function mp4(size = 64): Uint8Array {
  const bytes = new Uint8Array(size);
  bytes.set([0, 0, 0, 0x18]);
  bytes.set(new TextEncoder().encode('ftypmp42'), 4);
  return bytes;
}

async function failure(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (error) {
    return error;
  }
  throw new Error('It did not fail.');
}

describe('SettleUpService', () => {
  let clock: FixedClock;
  let logger: MemoryLogger;
  let ids: SequentialIds;
  let identity: MemoryIdentity;
  let memory: MemoryProjects;
  let stripe: FakePayments;
  /** Owns the project. */
  let ada: Actor;
  /** Uploads the film to her channel, so its AdSense lands with her. */
  let grace: Actor;
  let project: Project;
  /** The terms' settled-up source, AdSense on Grace's upload. */
  let adsense: string;
  /** The terms' source paid through Troupe. */
  let sales: string;

  beforeEach(async () => {
    // 10:00 in Toronto, the project's time zone.
    clock = new FixedClock('2027-01-15T15:00:00.000Z');
    logger = new MemoryLogger();
    ids = new SequentialIds();
    identity = createMemoryIdentity({ clock, ids, logger });
    stripe = new FakePayments();
    memory = createMemoryProjects(identity, { clock, ids, logger }, { payments: stripe });
    [ada, grace] = [await signIn('ada'), await signIn('grace')];
    ({ project } = await memory.projects.create(ada, {
      title: 'Night Market',
      description: 'A short film shot across two channels.',
      timezone: 'America/Toronto',
    }));
    await addMember(memory, project.id, grace.userId);
    const keys = await agree([
      { label: ADSENSE, kind: 'settled_up', receiverId: grace.userId },
      { label: 'Course sales', kind: 'through_troupe' },
    ]);
    [adsense, sales] = [keys[0]!, keys[1]!];
    await memory.lifecycle.activate(ada, project.id);
    // March 2nd: January, February and March can be declared.
    clock.set('2027-03-02T15:00:00.000Z');
    stripe.calls.length = 0;
  });

  async function signIn(name: string): Promise<Actor> {
    const result = await identity.identity.authenticate(new Headers(signedInAs(name)));
    if (!result.ok) throw new Error(`could not sign ${name} in`);
    return result.actor;
  }

  const agent = (actor: Actor): Actor => ({ ...actor, via: 'claude_code' });

  /**
   * Ada proposes even terms in Canadian dollars, released on February 1st, that list `sources`,
   * built on the terms in force, and Grace accepts. Gives each source's key, in order.
   */
  async function agree(
    sources: readonly SourceInput[],
    changes: { readonly endDate?: string; readonly basedOnVersion?: number } = {},
  ): Promise<string[]> {
    const current = await memory.agreementRepository.current(project.id);
    const proposal = await memory.terms.propose(ada, project.id, {
      deliverables: [],
      split: [
        { userId: ada.userId, bps: 5_000 },
        { userId: grace.userId, bps: 5_000 },
      ],
      currency: 'cad',
      releaseDate: '2027-02-01',
      ...(current === null ? {} : { basedOnVersion: current.proposalVersion }),
      ...changes,
      sources,
    });
    await memory.terms.accept(grace, project.id, proposal.version);
    const agreement = await memory.agreementRepository.current(project.id);
    return sources.map(
      ({ label }) => agreement!.sources.find((source) => source.label === label)!.key,
    );
  }

  /** Grace declares February's AdSense, or what `changes` say. */
  async function declare(changes: Partial<SettleUpInput> = {}, actor = grace): Promise<SettleUp> {
    const view = await memory.settleUps.declare(actor, project.id, {
      sourceKey: adsense,
      month: '2027-02',
      amountCents: 41_250,
      ...changes,
    });
    return view.settleUp;
  }

  async function stored(settleUp: Pick<SettleUp, 'id'>): Promise<SettleUp> {
    return (await memory.settleUpRepository.get(settleUp.id))!;
  }

  /** Grace opens her pay-in Checkout: the fake's record of it. */
  async function open(settleUp: Pick<SettleUp, 'id'>) {
    const { checkoutUrl } = await memory.settleUps.pay(grace, project.id, settleUp.id);
    return stripe.paymentCheckout(checkoutIdOf(checkoutUrl));
  }

  function stripeEvent(type: string, payload: Record<string, unknown>): StoredStripeEvent {
    return {
      id: `evt_test_${type}`,
      endpoint: 'platform',
      type,
      account: null,
      payload,
      createdAt: clock.now(),
      receivedAt: clock.now(),
      status: 'pending',
      attempts: 0,
      lastError: null,
      processedAt: null,
    };
  }

  /** Stripe says the Checkout completed. */
  async function deliver(sessionId: string, mode = 'payment'): Promise<void> {
    const type = 'checkout.session.completed';
    const event = stripeEvent(type, checkoutEvent(type, sessionId, { mode }).payload);
    for (const handler of settleUpEventHandlers(memory.settleUps)) {
      if (handler.types.includes(event.type)) await handler.handle(event);
    }
  }

  async function cancelProject(): Promise<void> {
    const current = await memory.projectRepository.get(project.id);
    await memory.unitOfWork.run(() =>
      memory.projectRepository.update({ ...current!, status: 'cancelled' }),
    );
  }

  /** Requests an upload, sends the file to storage and completes it, a minute after the last. */
  async function uploaded(actor: Actor, bytes = png(), filename = 'report.png'): Promise<Asset> {
    clock.advance({ minutes: 1 });
    const ticket = await memory.assets.requestUpload(actor, project.id, {
      filename,
      size: bytes.length,
    });
    await memory.storage.upload(ticket.upload, bytes);
    return memory.assets.complete(actor, project.id, ticket.asset.id);
  }

  function events(type: string) {
    return [...identity.store.table<OutboxEvent>('outbox_events').values()]
      .filter((event) => event.type === type)
      .map(({ actorId, via, audience, payload }) => ({ actorId, via, audience, payload }));
  }

  describe('declaring', () => {
    it('declares what a settled-up source brought in, as its receiver, for everyone in the project to read', async () => {
      const report = await uploaded(grace);
      const view = await memory.settleUps.declare(grace, project.id, {
        sourceKey: adsense,
        month: '2027-02',
        amountCents: 41_250,
        links: ['https://example.com/adsense/february'],
        assetIds: [report.id],
        note: 'February, after YouTube’s cut.',
      });

      expect(view).toEqual({
        settleUp: {
          id: view.settleUp.id,
          projectId: project.id,
          sourceKey: adsense,
          month: '2027-02',
          amountCents: 41_250,
          currency: 'cad',
          links: ['https://example.com/adsense/february'],
          assetIds: [report.id],
          note: 'February, after YouTube’s cut.',
          status: 'declared',
          declaredBy: grace.userId,
          declaredAt: clock.now(),
          payAttempts: 0,
          checkoutSessionId: null,
          checkoutExpiresAt: null,
          paymentIntentId: null,
          paidAt: null,
          cancelledAt: null,
          updatedAt: clock.now(),
        },
        files: [report],
      });
      expect(await memory.settleUps.get(ada, project.id, view.settleUp.id)).toEqual(view);
      expect((await memory.settleUps.list(ada, project.id)).items).toEqual([view]);
      expect(events('settle_up.declared')).toEqual([
        {
          actorId: grace.userId,
          via: 'web',
          audience: { kind: 'members' },
          payload: {
            settleUpId: view.settleUp.id,
            sourceKey: adsense,
            month: '2027-02',
            amountCents: 41_250,
            currency: 'cad',
            status: 'declared',
            declaredBy: grace.userId,
          },
        },
      ]);
      expect(
        logger.entries.find(({ message }) => message === 'settle-up declared')?.fields,
      ).toEqual({
        projectId: project.id,
        settleUpId: view.settleUp.id,
        month: '2027-02',
        status: 'declared',
      });
    });

    it("refuses anyone the source doesn't land with, and any source the terms don't settle up", async () => {
      const refusal = await failure(() => declare({}, ada));
      expect(refusal).toBeInstanceOf(Forbidden);
      expect(refusal).toMatchObject({ code: 'not_receiver', details: { sourceKey: adsense } });
      for (const sourceKey of [sales, 'patreon']) {
        await expect(declare({ sourceKey })).rejects.toMatchObject({
          code: 'settle_up_invalid',
          fieldErrors: [{ path: 'sourceKey', code: 'not_settled_up' }],
        });
      }
    });

    it('follows the terms in force: a source handed to someone else is theirs to declare', async () => {
      await agree([
        { key: adsense, label: ADSENSE, kind: 'settled_up', receiverId: ada.userId },
        { key: sales, label: 'Course sales', kind: 'through_troupe' },
      ]);
      await expect(declare()).rejects.toMatchObject({ code: 'not_receiver' });
      expect((await declare({}, ada)).declaredBy).toBe(ada.userId);
    });

    it("takes the months from the project's first to this one, in its time zone", async () => {
      await expect(declare({ month: '2026-12' })).rejects.toMatchObject({
        fieldErrors: [{ path: 'month', code: 'month_too_early' }],
      });
      // 22:00 on February 28th in Toronto: March hasn't begun there.
      clock.set('2027-03-01T03:00:00.000Z');
      await expect(declare({ month: '2027-03' })).rejects.toMatchObject({
        fieldErrors: [{ path: 'month', code: 'month_in_future' }],
      });
      expect((await declare({ month: '2027-01' })).month).toBe('2027-01');
    });

    it('declares nothing at all as paid at once, and takes a correction of a paid month', async () => {
      const nothing = await declare({ amountCents: 0 });
      expect(nothing).toMatchObject({ status: 'paid', paidAt: clock.now(), paymentIntentId: null });
      await expect(memory.settleUps.pay(grace, project.id, nothing.id)).rejects.toMatchObject({
        code: 'settle_up_paid',
      });
      const correction = await declare({ amountCents: 1_000 });
      expect(correction.status).toBe('declared');
    });

    it('keeps one declaration of a month waiting to be paid in, and at most 20 a month', async () => {
      const first = await declare();
      await expect(declare({ amountCents: 100 })).rejects.toMatchObject({
        kind: 'invalid_state',
        code: 'settle_up_open',
      });
      await memory.settleUps.cancel(grace, project.id, first.id);
      for (let count = 1; count < MAX_SETTLE_UPS_PER_MONTH; count += 1) {
        await declare({ amountCents: 0 });
      }
      await expect(declare({ amountCents: 0 })).rejects.toMatchObject({
        code: 'too_many_settle_ups',
      });
      expect((await declare({ month: '2027-01' })).status).toBe('declared');
    });

    it("shows it with the project's complete files only, never a video: a video goes as a link", async () => {
      const cut = await uploaded(grace, mp4(), 'cut.mp4');
      const moodboard = await memory.assets.addLink(grace, project.id, {
        url: 'https://www.figma.com/file/abc/',
      });
      const pending = await memory.assets.requestUpload(grace, project.id, {
        filename: 'report.png',
        size: 64,
      });
      const adas = await memory.assets.requestUpload(ada, project.id, {
        filename: 'report.png',
        size: 64,
      });
      await expect(
        declare({ assetIds: [cut.id, moodboard.id, pending.asset.id, adas.asset.id] }),
      ).rejects.toMatchObject({
        code: 'settle_up_invalid',
        fieldErrors: [
          { path: 'assetIds.0', code: 'video_file' },
          { path: 'assetIds.1', code: 'not_a_file' },
          { path: 'assetIds.2', code: 'file_incomplete' },
          { path: 'assetIds.3', code: 'file_not_found' },
        ],
      });
      expect(await memory.settleUps.list(ada, project.id)).toMatchObject({ items: [] });
    });

    it('lets no agent, nobody still joining and nobody outside declare, nor anyone in a cancelled project', async () => {
      await expect(declare({}, agent(grace))).rejects.toMatchObject({ code: 'agent_not_allowed' });
      const alan = await signIn('alan');
      await expect(declare({}, alan)).rejects.toBeInstanceOf(NotFound);
      await addMember(memory, project.id, alan.userId, 'joining');
      await expect(declare({}, alan)).rejects.toMatchObject({ code: 'not_allowed' });
      await cancelProject();
      await expect(declare()).rejects.toMatchObject({ code: 'project_cancelled' });
    });

    it('takes declarations once the project is done: settled-up income keeps coming in', async () => {
      await memory.lifecycle.complete(ada, project.id);
      expect((await declare()).status).toBe('declared');
    });
  });

  describe('reading', () => {
    it('lists everyone’s newest first, by source and status, a page at a time', async () => {
      const january = await declare({ month: '2027-01', amountCents: 0 });
      clock.advance({ minutes: 1 });
      const february = await declare();
      clock.advance({ minutes: 1 });
      const march = await declare({ month: '2027-03', amountCents: 9_900 });

      const all = await memory.settleUps.list(ada, project.id);
      expect(all.items.map(({ settleUp }) => settleUp.id)).toEqual([
        march.id,
        february.id,
        january.id,
      ]);
      const first = await memory.settleUps.list(ada, project.id, { limit: 2 });
      expect(first.items.map(({ settleUp }) => settleUp.id)).toEqual([march.id, february.id]);
      const next = await memory.settleUps.list(ada, project.id, {
        limit: 2,
        cursor: first.nextCursor,
      });
      expect(next).toEqual({ items: [{ settleUp: january, files: [] }], nextCursor: null });
      const paid = await memory.settleUps.list(grace, project.id, { status: 'paid' });
      expect(paid.items.map(({ settleUp }) => settleUp.id)).toEqual([january.id]);
      const other = await memory.settleUps.list(grace, project.id, { sourceKey: sales });
      expect(other.items).toEqual([]);
      // Claude Code reads them too.
      expect((await memory.settleUps.list(agent(ada), project.id)).items).toHaveLength(3);
    });

    it('shows nobody still joining, and finds none by an id of another project', async () => {
      const settleUp = await declare();
      const alan = await signIn('alan');
      await addMember(memory, project.id, alan.userId, 'joining');
      await expect(memory.settleUps.list(alan, project.id)).rejects.toMatchObject({
        code: 'not_allowed',
      });
      const { project: other } = await memory.projects.create(grace, { title: 'Other' });
      for (const [projectId, settleUpId] of [
        [other.id, settleUp.id],
        [project.id, 'not-an-id'],
      ] as const) {
        await expect(memory.settleUps.get(grace, projectId, settleUpId)).rejects.toMatchObject({
          code: 'settle_up_not_found',
        });
      }
    });
  });

  describe('paying in', () => {
    it('opens a Checkout for its declarer, which the ledger records as income of the source once paid', async () => {
      const settleUp = await declare();
      const checkout = await open(settleUp);

      const tag = paymentMetadata({
        projectId: project.id,
        kind: 'settle_up',
        sourceKey: adsense,
        originId: settleUp.id,
        refCode: null,
      });
      const page = `${TEST_WEB_ORIGIN}/projects/${project.id}/settle-ups/${settleUp.id}`;
      expect(checkout).toMatchObject({
        status: 'open',
        customerId: null,
        amountCents: 41_250,
        currency: 'cad',
        description: 'Settle-up for Night Market, 2027-02',
        successUrl: `${page}?paid=1`,
        cancelUrl: page,
        expiresAt: new Date(clock.now().getTime() + HOUR),
        metadata: tag,
        paymentMetadata: tag,
      });
      expect(await stored(settleUp)).toMatchObject({
        status: 'declared',
        payAttempts: 1,
        checkoutSessionId: checkout.id,
        checkoutExpiresAt: checkout.expiresAt,
      });
      // Nothing keeps the Checkout's page: not the log either.
      expect(JSON.stringify(logger.entries)).not.toContain(checkout.url);

      clock.advance({ minutes: 5 });
      const paymentIntentId = stripe.payCheckout(checkout.id);
      expect(await memory.ledger.recordPayment(paymentIntentId)).toMatchObject({
        kind: 'recorded',
        income: {
          projectId: project.id,
          kind: 'settle_up',
          sourceKey: adsense,
          originId: settleUp.id,
          refCode: null,
          amountCents: 41_250,
          currency: 'cad',
        },
      });
      // Stripe says so twice: it is paid once.
      await deliver(checkout.id);
      await deliver(checkout.id);
      expect(await stored(settleUp)).toMatchObject({
        status: 'paid',
        paymentIntentId,
        paidAt: clock.now(),
      });
      expect(events('settle_up.paid')).toMatchObject([
        {
          actorId: grace.userId,
          via: 'system',
          audience: { kind: 'members' },
          payload: { settleUpId: settleUp.id, status: 'paid' },
        },
      ]);
    });

    it('hands its open Checkout out again, and opens another near its end', async () => {
      const settleUp = await declare();
      const first = await open(settleUp);
      expect((await open(settleUp)).id).toBe(first.id);
      expect(stripe.calls.filter((call) => call.startsWith('createPaymentCheckout'))).toHaveLength(
        1,
      );

      clock.advance({ minutes: 51 });
      const second = await open(settleUp);
      expect(second.id).not.toBe(first.id);
      expect(stripe.paymentCheckout(first.id).status).toBe('expired');
      expect(await stored(settleUp)).toMatchObject({
        payAttempts: 2,
        checkoutSessionId: second.id,
      });
    });

    it('finds it paid when its Checkout was paid before it is opened again', async () => {
      const settleUp = await declare();
      const checkout = await open(settleUp);
      const paymentIntentId = stripe.payCheckout(checkout.id);
      await expect(memory.settleUps.pay(grace, project.id, settleUp.id)).rejects.toMatchObject({
        code: 'settle_up_paid',
      });
      expect(await stored(settleUp)).toMatchObject({ status: 'paid', paymentIntentId });

      // Paid on a Checkout close to its end, it is found paid as it is replaced.
      const next = await declare({ month: '2027-03', amountCents: 9_900 });
      const ending = await open(next);
      stripe.payCheckout(ending.id);
      clock.advance({ minutes: 55 });
      await expect(memory.settleUps.pay(grace, project.id, next.id)).rejects.toMatchObject({
        code: 'settle_up_paid',
      });
      expect((await stored(next)).status).toBe('paid');
    });

    it('lets only its declarer pay it in, in the web app, while it waits', async () => {
      const settleUp = await declare();
      await expect(memory.settleUps.pay(ada, project.id, settleUp.id)).rejects.toMatchObject({
        code: 'not_allowed',
      });
      await expect(
        memory.settleUps.pay(agent(grace), project.id, settleUp.id),
      ).rejects.toMatchObject({ code: 'agent_not_allowed' });
      await expect(memory.settleUps.pay(grace, project.id, 'not-an-id')).rejects.toMatchObject({
        code: 'settle_up_not_found',
      });
      await memory.settleUps.cancel(grace, project.id, settleUp.id);
      await expect(memory.settleUps.pay(grace, project.id, settleUp.id)).rejects.toMatchObject({
        code: 'settle_up_cancelled',
      });
      expect(stripe.calls).toEqual([]);
    });

    it('pays nothing in once the project is cancelled, or without Stripe', async () => {
      const settleUp = await declare();
      const off = createMemoryProjects(
        identity,
        { clock, ids: new SequentialIds(), logger: new MemoryLogger() },
        { payments: null },
      );
      await expect(off.settleUps.pay(grace, project.id, settleUp.id)).rejects.toMatchObject({
        code: 'stripe_off',
      });
      await cancelProject();
      await expect(memory.settleUps.pay(grace, project.id, settleUp.id)).rejects.toMatchObject({
        code: 'project_cancelled',
      });
    });
  });

  describe('cancelling', () => {
    it('cancels a declaration not paid in, ending its Checkout, so the month takes another', async () => {
      const settleUp = await declare();
      const checkout = await open(settleUp);
      clock.advance({ minutes: 2 });
      const view = await memory.settleUps.cancel(grace, project.id, settleUp.id);

      expect(view.settleUp).toMatchObject({ status: 'cancelled', cancelledAt: clock.now() });
      expect(stripe.paymentCheckout(checkout.id).status).toBe('expired');
      expect(events('settle_up.cancelled')).toMatchObject([
        {
          actorId: grace.userId,
          via: 'web',
          audience: { kind: 'members' },
          payload: { settleUpId: settleUp.id, status: 'cancelled' },
        },
      ]);
      await expect(memory.settleUps.cancel(grace, project.id, settleUp.id)).rejects.toMatchObject({
        code: 'settle_up_cancelled',
      });
      expect((await declare({ amountCents: 40_000 })).status).toBe('declared');
    });

    it('finds it paid instead when its Checkout was paid meanwhile', async () => {
      const settleUp = await declare();
      const checkout = await open(settleUp);
      const paymentIntentId = stripe.payCheckout(checkout.id);
      await expect(memory.settleUps.cancel(grace, project.id, settleUp.id)).rejects.toMatchObject({
        code: 'settle_up_paid',
      });
      expect(await stored(settleUp)).toMatchObject({ status: 'paid', paymentIntentId });
    });

    it('lets only its declarer cancel it, in the web app', async () => {
      const settleUp = await declare();
      await expect(memory.settleUps.cancel(ada, project.id, settleUp.id)).rejects.toMatchObject({
        code: 'not_allowed',
      });
      await expect(
        memory.settleUps.cancel(agent(grace), project.id, settleUp.id),
      ).rejects.toMatchObject({ code: 'agent_not_allowed' });
      expect((await stored(settleUp)).status).toBe('declared');
    });
  });

  describe("Stripe's webhook", () => {
    it('takes completed and confirmed payment-mode Checkouts at the platform endpoint', () => {
      expect(
        settleUpEventHandlers(memory.settleUps).map(({ name, types }) => ({ name, types })),
      ).toEqual([
        {
          name: 'settle-ups.checkouts',
          types: ['checkout.session.completed', 'checkout.session.async_payment_succeeded'],
        },
      ]);
    });

    it("leaves Checkouts that are no settle-up's alone, and setup-mode ones", async () => {
      const settleUp = await declare();
      const checkout = await open(settleUp);
      stripe.payCheckout(checkout.id);
      await deliver(checkout.id, 'setup');
      expect((await stored(settleUp)).status).toBe('declared');

      const { id: other } = await stripe.createPaymentCheckout({
        customerId: null,
        amountCents: 4_900,
        currency: 'cad',
        description: 'A sale',
        successUrl: 'https://example.com/a',
        cancelUrl: 'https://example.com/b',
        expiresAt: new Date(clock.now().getTime() + HOUR),
        metadata: paymentMetadata({
          projectId: project.id,
          kind: 'sale',
          sourceKey: sales,
          originId: settleUp.id,
          refCode: null,
        }),
        paymentMetadata: {},
        idempotencyKey: 'sale-1',
      });
      stripe.payCheckout(other);
      await deliver(other);
      expect((await stored(settleUp)).status).toBe('declared');
    });

    it('keeps a settle-up cancelled while its payment came in, and says so in the log', async () => {
      const settleUp = await declare();
      const checkout = await open(settleUp);
      // Cancelled as its payer paid.
      const current = await stored(settleUp);
      await memory.unitOfWork.run(() =>
        memory.settleUpRepository.update({
          ...current,
          status: 'cancelled',
          cancelledAt: clock.now(),
        }),
      );
      const paymentIntentId = stripe.payCheckout(checkout.id);
      await deliver(checkout.id);
      expect((await stored(settleUp)).status).toBe('cancelled');
      expect(
        logger.entries.find(({ message }) => message === 'settle-up paid in once cancelled')
          ?.fields,
      ).toEqual({ settleUpId: settleUp.id, paymentIntentId });
    });
  });

  describe('reminders', () => {
    const sweep = () => memory.settleUps.sweepReminders();

    function reminded() {
      return events('settle_up.reminded');
    }

    it('reminds each receiver of last month once, from 9:00 on the first in the time zone', async () => {
      // 08:59 in Toronto.
      clock.set('2027-03-01T13:59:00.000Z');
      expect(await sweep()).toBe(0);
      clock.set('2027-03-01T14:00:00.000Z');
      expect(await sweep()).toBe(1);
      expect(reminded()).toEqual([
        {
          actorId: grace.userId,
          via: 'system',
          audience: { kind: 'users', userIds: [grace.userId] },
          payload: { sourceKey: adsense, label: ADSENSE, month: '2027-02', userId: grace.userId },
        },
      ]);
      clock.advance({ hours: 1 });
      expect(await sweep()).toBe(0);
      expect(reminded()).toHaveLength(1);
      expect(
        logger.entries.filter(({ message }) => message === 'settle-up reminders sent'),
      ).toHaveLength(1);
    });

    it('reminds nobody of a month declared, even of nothing; a cancelled one does not count', async () => {
      const cancelled = await declare();
      await memory.settleUps.cancel(grace, project.id, cancelled.id);
      clock.set('2027-03-02T15:00:00.000Z');
      expect(await sweep()).toBe(1);

      await declare({ month: '2027-03', amountCents: 0 });
      clock.set('2027-04-01T14:00:00.000Z');
      expect(await sweep()).toBe(0);
    });

    it('reminds of the months from release for a year, or to the end date', async () => {
      clock.set('2027-02-01T15:00:00.000Z');
      expect(await sweep()).toBe(0);
      clock.set('2028-02-01T15:00:00.000Z');
      expect(await sweep()).toBe(1);
      clock.set('2028-03-01T15:00:00.000Z');
      expect(await sweep()).toBe(0);

      clock.set('2027-05-01T14:00:00.000Z');
      await agree(
        [
          { key: adsense, label: ADSENSE, kind: 'settled_up', receiverId: grace.userId },
          { key: sales, label: 'Course sales', kind: 'through_troupe' },
        ],
        { endDate: '2027-03-31' },
      );
      expect(await sweep()).toBe(0);
    });

    it('reminds only receivers still in the project, of sources the terms in force settle up', async () => {
      await agree([{ key: sales, label: 'Course sales', kind: 'through_troupe' }]);
      clock.set('2027-04-01T14:00:00.000Z');
      expect(await sweep()).toBe(0);

      // Back, under the version that had it, and then its receiver leaves.
      await agree(
        [
          { key: adsense, label: ADSENSE, kind: 'settled_up', receiverId: grace.userId },
          { key: sales, label: 'Course sales', kind: 'through_troupe' },
        ],
        { basedOnVersion: 1 },
      );
      clock.set('2027-05-01T14:00:00.000Z');
      await memory.members.leave(grace, project.id);
      expect(await sweep()).toBe(0);
    });

    it('reminds nobody in a cancelled project', async () => {
      await cancelProject();
      clock.set('2027-04-01T14:00:00.000Z');
      expect(await sweep()).toBe(0);
    });
  });
});
