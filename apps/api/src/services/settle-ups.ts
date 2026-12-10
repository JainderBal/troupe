import { z } from 'zod';
import type { Asset } from '../domain/assets.js';
import { InvalidState } from '../domain/errors.js';
import { type EventActor, systemActor } from '../domain/events.js';
import { isUuid } from '../domain/ids.js';
import { paymentMetadata, readPaymentTag } from '../domain/ledger.js';
import { type Page, pageRequest, timeCursor, timePosition, toPage } from '../domain/pagination.js';
import { inWorkspace } from '../domain/policies.js';
import { projectEndedError } from '../domain/projects.js';
import {
  assertDeclarable,
  assertDeclared,
  assertEvidenceFiles,
  cancelledSettleUp,
  checkoutReusable,
  declaredSettleUp,
  monthAt,
  monthToRemind,
  openedSettleUp,
  paidSettleUp,
  parseDeclaration,
  remindsOf,
  reservedSettleUp,
  SETTLE_UP_CHECKOUT_MS,
  type SettleUp,
  type SettleUpInput,
  settleUpNotFound,
  settleUpPaid,
  type SettleUpStatus,
} from '../domain/settle-ups.js';
import type { Actor } from '../domain/users.js';
import type { Clock } from '../ports/clock.js';
import type { IdGenerator } from '../ports/ids.js';
import type { Logger } from '../ports/logger.js';
import type { Payments, PaymentCheckoutState } from '../ports/payments.js';
import type { AgreementRepository } from '../repositories/agreements.js';
import type { AssetRepository } from '../repositories/assets.js';
import type { MembershipRepository, ProjectRepository } from '../repositories/projects.js';
import type { SettleUpRepository } from '../repositories/settle-ups.js';
import type { UnitOfWork } from '../repositories/unit-of-work.js';
import { assertWebActor, type Authz } from './authz.js';
import type { EventRecorder } from './events.js';
import type { StripeEventHandler } from './stripe-events.js';

export interface SettleUpServiceDeps {
  readonly unitOfWork: UnitOfWork;
  readonly authz: Authz;
  readonly settleUps: SettleUpRepository;
  readonly projects: ProjectRepository;
  /** Who still works in the project, for reminders. */
  readonly memberships: MembershipRepository;
  /** The agreement in force, whose settled-up sources are declared (#95). */
  readonly agreements: AgreementRepository;
  /** The project's files that show what came in (#24). */
  readonly assets: AssetRepository;
  /** Null without a Stripe key: then nothing is paid in, as nobody could pay. */
  readonly payments: Payments | null;
  readonly events: EventRecorder;
  readonly ids: IdGenerator;
  readonly clock: Clock;
  readonly logger: Logger;
  /** The web app, where receivers come back once they have paid. */
  readonly webUrl: string;
}

/** A settle-up, with the files of the project's that show it, as long as the project keeps them. */
export interface SettleUpView {
  readonly settleUp: SettleUp;
  readonly files: readonly Asset[];
}

export interface SettleUpsInput {
  readonly sourceKey?: string | null;
  readonly status?: SettleUpStatus | null;
  readonly cursor?: string | null;
  readonly limit?: number;
}

/** A pay-in Checkout: its page is the receiver's to open, never logged or kept. */
export interface SettleUpCheckout {
  readonly checkoutUrl: string;
  readonly expiresAt: Date;
}

type SettleUpEvent = 'settle_up.declared' | 'settle_up.paid' | 'settle_up.cancelled';

function stripeOff(): InvalidState {
  return new InvalidState(
    'stripe_off',
    'Payments are off: STRIPE_SECRET_KEY is not set, so nothing can be paid in.',
  );
}

function settleUpChanged(): InvalidState {
  return new InvalidState(
    'settle_up_changed',
    'This settle-up changed meanwhile: look at it again, then try once more.',
  );
}

/**
 * Settling up (#100): the receiver of a settled-up source declares what came in each month, with
 * what shows it, and pays it in through Stripe's Checkout. The payment carries Troupe's tag, so the
 * ledger records it as income of its source (#39) and the next payout splits it (#40); Stripe's
 * webhook marks the declaration paid, once. Receivers are reminded monthly of what they haven't
 * declared. Stripe is never called inside a unit of work.
 */
export class SettleUpService {
  readonly #deps: SettleUpServiceDeps;

  constructor(deps: SettleUpServiceDeps) {
    this.#deps = deps;
  }

  #payments(): Payments {
    if (this.#deps.payments === null) throw stripeOff();
    return this.#deps.payments;
  }

  #outsideUnit(method: string): void {
    if (this.#deps.unitOfWork.isActive()) {
      throw new Error(`SettleUpService.${method} calls Stripe, so it runs outside a unit.`);
    }
  }

  /**
   * A page of the project's settle-ups, newest first, by source and status if asked.
   *
   * @throws NotFound `project_not_found`
   * @throws Forbidden `not_allowed` for someone still joining the project
   * @throws Validation `invalid_cursor`
   */
  async list(
    actor: Actor,
    projectId: string,
    input: SettleUpsInput = {},
  ): Promise<Page<SettleUpView>> {
    const { authz, settleUps } = this.#deps;
    await authz.require(actor, projectId, 'settle_up.read');
    const page = pageRequest(input);
    const rows = await settleUps.list(projectId, {
      sourceKey: input.sourceKey ?? null,
      status: input.status ?? null,
      before: page.after === null ? null : timePosition(page.after),
      limit: page.limit,
    });
    const listed = toPage(rows, page.limit, ({ declaredAt, id }) =>
      timeCursor({ createdAt: declaredAt, id }),
    );
    return { ...listed, items: await this.#views(projectId, listed.items) };
  }

  /**
   * One of the project's settle-ups.
   *
   * @throws NotFound `project_not_found` or `settle_up_not_found`
   * @throws Forbidden `not_allowed` for someone still joining the project
   */
  async get(actor: Actor, projectId: string, settleUpId: string): Promise<SettleUpView> {
    await this.#deps.authz.require(actor, projectId, 'settle_up.read');
    return this.#view(await this.#settleUpOf(projectId, settleUpId));
  }

  /**
   * Declares what a settled-up source brought in for a month, as the member the terms in force
   * say it lands with, in the web app. Nothing at all is paid at once; anything else waits to be
   * paid in.
   *
   * @throws Forbidden `not_receiver` for a source that lands with someone else, `not_allowed` for
   *   someone still joining, `agent_not_allowed` for an agent
   * @throws InvalidState `project_cancelled`, `settle_up_open` while the month has a declaration
   *   waiting to be paid in, or `too_many_settle_ups`
   * @throws Validation `settle_up_invalid`
   */
  async declare(actor: Actor, projectId: string, input: SettleUpInput): Promise<SettleUpView> {
    const { unitOfWork, authz, settleUps, agreements, ids, clock, logger } = this.#deps;
    const settleUp = await unitOfWork.run(async () => {
      // The project's lock makes declarations of a month take turns.
      const { project } = await authz.require(actor, projectId, 'settle_up.declare', {
        forUpdate: true,
      });
      if (project.status === 'cancelled') throw projectEndedError('cancelled');
      const now = clock.now();
      const declaration = parseDeclaration(input, {
        terms: await agreements.current(projectId),
        userId: actor.userId,
        firstMonth: monthAt(project.createdAt, project.timezone),
        thisMonth: monthAt(now, project.timezone),
      });
      await this.#assertFiles(actor, projectId, declaration.assetIds);
      assertDeclarable(
        await settleUps.ofMonth(projectId, declaration.sourceKey, declaration.month),
      );
      const declared = declaredSettleUp(
        { id: ids.next(), projectId, declaredBy: actor.userId },
        declaration,
        now,
      );
      await settleUps.insert(declared);
      await this.#record('settle_up.declared', actor, declared);
      return declared;
    });
    logger.info(
      { projectId, settleUpId: settleUp.id, month: settleUp.month, status: settleUp.status },
      'settle-up declared',
    );
    return this.#view(settleUp);
  }

  /**
   * Opens a Checkout for its declarer to pay a settle-up in, in the web app; while one is still
   * open, hands that one out again. Stripe's webhook marks it paid.
   *
   * @throws Forbidden `not_allowed` for anyone but its declarer, `agent_not_allowed` for an agent
   * @throws NotFound `settle_up_not_found`
   * @throws InvalidState `settle_up_paid`, `settle_up_cancelled`, `project_cancelled`,
   *   `settle_up_changed` when another request changed it meanwhile, or `stripe_off`
   */
  async pay(actor: Actor, projectId: string, settleUpId: string): Promise<SettleUpCheckout> {
    assertWebActor(actor);
    this.#outsideUnit('pay');
    const { unitOfWork, settleUps, projects, clock, logger, webUrl } = this.#deps;
    const found = await this.#own(actor, projectId, settleUpId, 'settle_up.pay');
    assertDeclared(found);
    const project = await projects.get(projectId);
    if (project?.status === 'cancelled') throw projectEndedError('cancelled');
    const payments = this.#payments();
    if (found.checkoutSessionId !== null && checkoutReusable(found, clock.now())) {
      const open = await payments.retrievePaymentCheckout(found.checkoutSessionId);
      if (open?.status === 'open' && open.url !== null) {
        return { checkoutUrl: open.url, expiresAt: open.expiresAt };
      }
      if (open?.status === 'complete') {
        await this.#completed(open);
        throw settleUpPaid();
      }
    }
    const reserved = await unitOfWork.run(async () => {
      const current = await this.#settleUpOf(projectId, settleUpId, true);
      assertDeclared(current);
      const next = reservedSettleUp(current, clock.now());
      await settleUps.update(next);
      return next;
    });
    if (reserved.checkoutSessionId !== null) {
      await this.#expire(reserved.checkoutSessionId);
    }
    const tag = paymentMetadata({
      projectId,
      kind: 'settle_up',
      sourceKey: reserved.sourceKey,
      originId: reserved.id,
      refCode: null,
    });
    const page = `${webUrl}/projects/${projectId}/settle-ups/${reserved.id}`;
    const opened = await payments.createPaymentCheckout({
      customerId: null,
      amountCents: reserved.amountCents,
      currency: reserved.currency,
      description: `Settle-up for ${project?.title ?? 'a project'}, ${reserved.month}`,
      successUrl: `${page}?paid=1`,
      cancelUrl: page,
      expiresAt: new Date(clock.now().getTime() + SETTLE_UP_CHECKOUT_MS),
      metadata: tag,
      paymentMetadata: tag,
      idempotencyKey: `settle-up:${reserved.id}:pay:${String(reserved.payAttempts)}`,
    });
    const kept = await unitOfWork.run(async () => {
      const current = await this.#settleUpOf(projectId, settleUpId, true);
      if (current.status !== 'declared' || current.payAttempts !== reserved.payAttempts) {
        return current.status;
      }
      await settleUps.update(openedSettleUp(current, opened, clock.now()));
      return 'kept';
    });
    if (kept !== 'kept') {
      await payments.expireCheckoutSession(opened.id);
      assertDeclared({ status: kept });
      throw settleUpChanged();
    }
    logger.info(
      { projectId, settleUpId, attempt: reserved.payAttempts },
      'settle-up checkout opened',
    );
    return { checkoutUrl: opened.url, expiresAt: opened.expiresAt };
  }

  /**
   * Cancels a declaration not paid in yet, as its declarer, in the web app, so the month can be
   * declared again. Its open Checkout ends first: one paid meanwhile makes it paid instead.
   *
   * @throws Forbidden `not_allowed` for anyone but its declarer, `agent_not_allowed` for an agent
   * @throws NotFound `settle_up_not_found`
   * @throws InvalidState `settle_up_paid`, `settle_up_cancelled`, or `settle_up_changed` when a
   *   Checkout was opened meanwhile
   */
  async cancel(actor: Actor, projectId: string, settleUpId: string): Promise<SettleUpView> {
    assertWebActor(actor);
    this.#outsideUnit('cancel');
    const { unitOfWork, settleUps, clock, logger } = this.#deps;
    const found = await this.#own(actor, projectId, settleUpId, 'settle_up.cancel');
    assertDeclared(found);
    if (found.checkoutSessionId !== null && this.#deps.payments !== null) {
      await this.#expire(found.checkoutSessionId);
    }
    const cancelled = await unitOfWork.run(async () => {
      const current = await this.#settleUpOf(projectId, settleUpId, true);
      assertDeclared(current);
      if (current.payAttempts !== found.payAttempts) throw settleUpChanged();
      const next = cancelledSettleUp(current, clock.now());
      await settleUps.update(next);
      await this.#record('settle_up.cancelled', actor, next);
      return next;
    });
    logger.info({ projectId, settleUpId }, 'settle-up cancelled');
    return this.#view(cancelled);
  }

  /**
   * Brings a settle-up in line with a Checkout Stripe's webhook said completed: once paid, so is
   * it, once. Checkouts that are no settle-up's are left alone.
   */
  async syncCheckout(sessionId: string): Promise<void> {
    this.#outsideUnit('syncCheckout');
    if (this.#deps.payments === null) return;
    const checkout = await this.#deps.payments.retrievePaymentCheckout(sessionId);
    if (checkout !== null) await this.#completed(checkout);
  }

  /**
   * Every hour: reminds each settled-up source's receiver, once, of last month while they haven't
   * declared it, from 9:00 on the first in the project's time zone. Only months the terms in
   * force remind of count (`remindsOf`), and only receivers still in the project.
   *
   * @returns how many receivers it reminded
   */
  async sweepReminders(): Promise<number> {
    const { unitOfWork, settleUps, agreements, memberships, events, clock, logger } = this.#deps;
    const now = clock.now();
    let reminded = 0;
    for (const { projectId, timezone } of await settleUps.reminderCandidates()) {
      const month = monthToRemind(now, timezone);
      if (month === null) continue;
      reminded += await unitOfWork.run(async () => {
        const terms = await agreements.current(projectId);
        if (terms === null || !remindsOf(terms, month)) return 0;
        const working = new Set(
          (await memberships.list(projectId))
            .filter(({ membership }) => inWorkspace(membership.role))
            .map(({ membership }) => membership.userId),
        );
        let count = 0;
        for (const { key, label, kind, receiverId } of terms.sources) {
          if (kind !== 'settled_up' || receiverId === null || !working.has(receiverId)) continue;
          const declared = await settleUps.ofMonth(projectId, key, month);
          if (declared.some(({ status }) => status !== 'cancelled')) continue;
          const first = await settleUps.remind({
            projectId,
            sourceKey: key,
            month,
            userId: receiverId,
            remindedAt: now,
          });
          if (!first) continue;
          await events.record({
            type: 'settle_up.reminded',
            projectId,
            actor: systemActor(receiverId),
            audience: { kind: 'users', userIds: [receiverId] },
            payload: { sourceKey: key, label, month, userId: receiverId },
          });
          count += 1;
        }
        return count;
      });
    }
    if (reminded > 0) logger.info({ reminded }, 'settle-up reminders sent');
    return reminded;
  }

  /** Marks the settle-up a completed, paid Checkout tags paid, once. */
  async #completed(checkout: PaymentCheckoutState): Promise<void> {
    const reading = readPaymentTag(checkout.metadata);
    if (!reading.ok || reading.tag.kind !== 'settle_up' || reading.tag.originId === null) return;
    if (checkout.paymentStatus !== 'paid' || checkout.paymentIntentId === null) return;
    const { originId: settleUpId } = reading.tag;
    const { paymentIntentId } = checkout;
    const { unitOfWork, settleUps, clock, logger } = this.#deps;
    const paid = await unitOfWork.run(async () => {
      const current = await settleUps.get(settleUpId, { forUpdate: true });
      if (current?.status !== 'declared') {
        if (current?.status === 'cancelled') {
          logger.warn({ settleUpId, paymentIntentId }, 'settle-up paid in once cancelled');
        }
        return null;
      }
      const next = paidSettleUp(current, paymentIntentId, clock.now());
      await settleUps.update(next);
      await this.#record('settle_up.paid', systemActor(next.declaredBy), next);
      return next;
    });
    if (paid !== null) {
      logger.info({ projectId: paid.projectId, settleUpId }, 'settle-up paid in');
    }
  }

  /** Ends a Checkout now; one its payer finished first makes its settle-up paid. */
  async #expire(sessionId: string): Promise<void> {
    const ended = await this.#payments().expireCheckoutSession(sessionId);
    if (ended !== 'complete') return;
    await this.syncCheckout(sessionId);
    throw settleUpPaid();
  }

  /**
   * A settle-up an `own` grant allows its declarer to act on: membership first, so strangers learn
   * nothing; then the settle-up, whose declarer the grant needs.
   */
  async #own(
    actor: Actor,
    projectId: string,
    settleUpId: string,
    action: 'settle_up.pay' | 'settle_up.cancel',
  ): Promise<SettleUp> {
    const { authz } = this.#deps;
    await authz.access(actor, projectId);
    const found = await this.#settleUpOf(projectId, settleUpId);
    await authz.require(actor, projectId, action, { resource: { createdBy: found.declaredBy } });
    return found;
  }

  async #settleUpOf(projectId: string, settleUpId: string, forUpdate = false): Promise<SettleUp> {
    const found = isUuid(settleUpId)
      ? await this.#deps.settleUps.get(settleUpId, { forUpdate })
      : null;
    if (found?.projectId !== projectId) throw settleUpNotFound();
    return found;
  }

  /** Checks a declaration's files: the project's, complete, and no videos. */
  async #assertFiles(actor: Actor, projectId: string, assetIds: readonly string[]): Promise<void> {
    if (assetIds.length === 0) return;
    const { assets } = this.#deps;
    const ready = await assets.getReady(projectId, assetIds);
    const found = new Set(ready.map(({ id }) => id));
    const pendingOwn = new Set<string>();
    for (const id of assetIds) {
      if (found.has(id)) continue;
      const asset = await assets.get(projectId, id);
      const own = asset?.scope === 'project' && asset.addedBy === actor.userId;
      if (own && asset.status === 'pending') pendingOwn.add(id);
    }
    assertEvidenceFiles(assetIds, ready, pendingOwn);
  }

  async #view(settleUp: SettleUp): Promise<SettleUpView> {
    const [view] = await this.#views(settleUp.projectId, [settleUp]);
    return view ?? { settleUp, files: [] };
  }

  /** Each settle-up with the files it names that the project still holds, in its order. */
  async #views(projectId: string, settleUps: readonly SettleUp[]): Promise<SettleUpView[]> {
    const ids = [...new Set(settleUps.flatMap(({ assetIds }) => assetIds))];
    const files = ids.length === 0 ? [] : await this.#deps.assets.getReady(projectId, ids);
    const byId = new Map(files.map((file) => [file.id, file]));
    return settleUps.map((settleUp) => ({
      settleUp,
      files: settleUp.assetIds.flatMap((id) => byId.get(id) ?? []),
    }));
  }

  async #record(type: SettleUpEvent, actor: EventActor, settleUp: SettleUp): Promise<void> {
    await this.#deps.events.record({
      type,
      projectId: settleUp.projectId,
      actor,
      audience: { kind: 'members' },
      payload: {
        settleUpId: settleUp.id,
        sourceKey: settleUp.sourceKey,
        month: settleUp.month,
        amountCents: settleUp.amountCents,
        currency: settleUp.currency,
        status: settleUp.status,
        declaredBy: settleUp.declaredBy,
      },
    });
  }
}

const checkoutObject = z.looseObject({
  data: z.looseObject({
    object: z.looseObject({ id: z.string(), mode: z.string().optional() }),
  }),
});

/**
 * What settling up does with Stripe's events: a payment-mode Checkout that completed, paid at once
 * or, for a slower way to pay, once it succeeded. Checkouts that are no settle-up's are left alone.
 */
export function settleUpEventHandlers(service: SettleUpService): StripeEventHandler[] {
  return [
    {
      name: 'settle-ups.checkouts',
      types: ['checkout.session.completed', 'checkout.session.async_payment_succeeded'],
      handle: async (event) => {
        if (event.endpoint !== 'platform') return;
        const session = checkoutObject.parse(event.payload).data.object;
        if (session.mode !== 'payment') return;
        await service.syncCheckout(session.id);
      },
    },
  ];
}
