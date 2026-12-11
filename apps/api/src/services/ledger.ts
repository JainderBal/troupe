import { z } from 'zod';
import { type RefundsOwed, refundsOwedOf } from '../domain/collection.js';
import { InvalidState, NotFound, Validation } from '../domain/errors.js';
import { systemActor } from '../domain/events.js';
import { isUuid } from '../domain/ids.js';
import {
  disputeStatusOf,
  entryDraftsFor,
  type Holding,
  type Income,
  type IncomeKind,
  incomeStatus,
  type LedgerEntry,
  type PaymentTag,
  readPaymentTag,
  settlementOf,
} from '../domain/ledger.js';
import { isRefCode, normalizeRefCode } from '../domain/memberships.js';
import { isCurrency } from '../domain/money.js';
import { type Page, pageRequest, timeCursor, timePosition, toPage } from '../domain/pagination.js';
import type { Project } from '../domain/projects.js';
import type { Actor } from '../domain/users.js';
import type { Clock } from '../ports/clock.js';
import type { IdGenerator } from '../ports/ids.js';
import type { JobQueue } from '../ports/jobs.js';
import type { Logger } from '../ports/logger.js';
import type { ChargeRecord, Payments } from '../ports/payments.js';
import type { AgreementRepository } from '../repositories/agreements.js';
import type { IncomeRepository, LedgerRepository } from '../repositories/ledger.js';
import type { PledgeRepository } from '../repositories/pledges.js';
import type { ProjectRepository } from '../repositories/projects.js';
import type { StoredStripeEvent } from '../repositories/stripe-events.js';
import type { UnitOfWork } from '../repositories/unit-of-work.js';
import type { Authz } from './authz.js';
import type { EventRecorder } from './events.js';
import { REFUND_SALES_QUEUE } from './offers.js';
import type { StripeEventHandler } from './stripe-events.js';

/** The job that reads a payment's fee once Stripe has settled it. */
export const LEDGER_FEE_QUEUE = 'ledger.fee';

/** How long after a payment the fee job first looks for its settlement. */
const FEE_FIRST_LOOK_MS = 30_000;

export interface LedgerServiceDeps {
  readonly unitOfWork: UnitOfWork;
  readonly authz: Authz;
  readonly projects: ProjectRepository;
  readonly agreements: AgreementRepository;
  readonly income: IncomeRepository;
  readonly ledger: LedgerRepository;
  /** Paid pledges still due their refund (#99), which the ledger shows as owed. */
  readonly pledges: Pick<PledgeRepository, 'owedRefunds'>;
  /** Null without a Stripe key: then nothing is paid, and nothing is recorded. */
  readonly payments: Payments | null;
  readonly jobs: JobQueue;
  readonly events: EventRecorder;
  readonly ids: IdGenerator;
  readonly clock: Clock;
  readonly logger: Logger;
}

/**
 * Why a payment wasn't recorded. `untagged`: it isn't Troupe's, such as a test payment made in
 * Stripe's Dashboard. The rest are Troupe's payments that a reconciliation reports to owners:
 * Stripe has no such payment or charge, it hasn't succeeded, Troupe's tag on it is malformed, its
 * project doesn't exist, or it was paid in a currency Troupe doesn't take.
 */
export type SkipReason =
  | 'untagged'
  | 'not_found'
  | 'not_succeeded'
  | `malformed_${keyof PaymentTag}`
  | 'unknown_project'
  | 'unsupported_currency';

/**
 * What syncing a payment did: `recorded` it for the first time, or `synced` income recorded
 * already, adding `added` ledger entries; or `skipped` it.
 */
export type LedgerOutcome =
  | { readonly kind: 'recorded' | 'synced'; readonly income: Income; readonly added: number }
  | { readonly kind: 'skipped'; readonly reason: SkipReason };

export interface IncomeFilter {
  readonly from?: Date | null;
  readonly to?: Date | null;
  readonly kind?: IncomeKind | null;
  readonly sourceKey?: string | null;
  readonly refCode?: string | null;
  readonly limit?: number;
  readonly cursor?: string | null;
}

export interface LedgerFilter {
  readonly from?: Date | null;
  readonly to?: Date | null;
  readonly limit?: number;
  readonly cursor?: string | null;
}

/** One line of income with its ledger entries. */
export interface IncomeDetail {
  readonly income: Income;
  readonly entries: readonly LedgerEntry[];
}

/** A page of the ledger, with what the project holds, and what it owes its backers. */
export interface LedgerView {
  readonly holdings: readonly Holding[];
  /**
   * Refunds still to go out to backers (#99), in each currency: a failed refund is retried, and
   * owed until it goes out.
   */
  readonly refundsOwed: readonly RefundsOwed[];
  readonly page: Page<LedgerEntry>;
}

function invalidFilter(path: string, message: string): Validation {
  return new Validation('invalid_filter', 'The filter is not valid.', [{ path, message }]);
}

function checkRange(from: Date | null, to: Date | null): void {
  if (from !== null && to !== null && from.getTime() >= to.getTime()) {
    throw invalidFilter('to', 'Use a time after `from`.');
  }
}

/** The payer's details are for owners alone. */
function asSeenBy(income: Income, owner: boolean): Income {
  return owner ? income : { ...income, payerEmail: null, payerCountry: null };
}

function stripeOff(): InvalidState {
  return new InvalidState(
    'stripe_off',
    "Payments are off: STRIPE_SECRET_KEY is not set, so Troupe can't read Stripe.",
  );
}

/**
 * The money that comes into projects (#39). Each payment Troupe tags is recorded once, as
 * income, when Stripe says it succeeded; its ledger entries mirror Stripe's balance transactions
 * for its charge, so syncing a charge again, after a refund or a dispute, adds only what moved
 * since. Recording and syncing read Stripe first and then write in one unit, so they run outside
 * any unit; they are safe to run twice and in any order.
 */
export class LedgerService {
  readonly #deps: LedgerServiceDeps;

  constructor(deps: LedgerServiceDeps) {
    this.#deps = deps;
  }

  #payments(): Payments {
    if (this.#deps.payments === null) throw stripeOff();
    return this.#deps.payments;
  }

  #outsideUnit(method: string): void {
    if (this.#deps.unitOfWork.isActive()) {
      throw new Error(`LedgerService.${method} calls Stripe, so it runs outside a unit.`);
    }
  }

  /**
   * Records a payment as its project's income once it has succeeded, with the ledger entries of
   * everything that has moved money for its charge so far. A payment recorded already is synced
   * instead. The webhook for a payment, and a reconciliation that finds it missing, both come
   * here.
   *
   * @throws InvalidState `stripe_off` without a Stripe key
   */
  async recordPayment(paymentIntentId: string): Promise<LedgerOutcome> {
    this.#outsideUnit('recordPayment');
    const payments = this.#payments();
    const payment = await payments.retrievePayment(paymentIntentId);
    if (payment === null) return this.#skip(paymentIntentId, 'not_found');
    const reading = readPaymentTag(payment.metadata);
    if (!reading.ok) {
      return this.#skip(
        paymentIntentId,
        reading.reason === 'untagged' ? 'untagged' : `malformed_${reading.field}`,
      );
    }
    if (payment.status !== 'succeeded' || payment.charge === null) {
      return this.#skip(paymentIntentId, 'not_succeeded');
    }
    const charge = await payments.retrieveCharge(payment.charge.id);
    if (charge === null) return this.#skip(paymentIntentId, 'not_found');
    return this.#record(paymentIntentId, reading.tag, charge);
  }

  /**
   * Brings a charge's income in line with Stripe: its fee once settled, its refunds and its
   * disputes. A charge Troupe hasn't recorded yet, because its payment's webhook hasn't come, is
   * recorded through its payment.
   *
   * @throws InvalidState `stripe_off` without a Stripe key
   */
  async syncCharge(chargeId: string): Promise<LedgerOutcome> {
    this.#outsideUnit('syncCharge');
    const charge = await this.#payments().retrieveCharge(chargeId);
    if (charge === null) return this.#skip(chargeId, 'not_found');
    const outcome = await this.#deps.unitOfWork.run(async () => {
      const income = await this.#deps.income.byCharge(chargeId, { forUpdate: true });
      if (income === null) return null;
      // Income keeps its project from being deleted.
      const project = await this.#deps.projects.get(income.projectId);
      if (project === null) throw new Error(`Income ${income.id} has no project.`);
      return this.#apply(project, income, charge, false);
    });
    if (outcome !== null) return outcome;
    if (charge.paymentIntentId === null) return this.#skip(chargeId, 'untagged');
    return this.recordPayment(charge.paymentIntentId);
  }

  /**
   * The fee job's step: syncs the charge, and fails while Stripe still hasn't settled it, so the
   * job tries again later.
   */
  async recordFee(chargeId: string): Promise<void> {
    const outcome = await this.syncCharge(chargeId);
    if (outcome.kind !== 'skipped' && outcome.income.status === 'pending_fee') {
      throw new Error(`Stripe hasn't settled ${chargeId} yet.`);
    }
  }

  #skip(stripeId: string, reason: SkipReason): LedgerOutcome {
    if (reason !== 'untagged') {
      this.#deps.logger.warn({ stripeId, reason }, 'payment not recorded');
    }
    return { kind: 'skipped', reason };
  }

  async #record(
    paymentIntentId: string,
    tag: PaymentTag,
    charge: ChargeRecord,
  ): Promise<LedgerOutcome> {
    const { unitOfWork, projects, agreements, income: incomes, ids, clock } = this.#deps;
    const currency = charge.currency;
    if (!isCurrency(currency)) return this.#skip(paymentIntentId, 'unsupported_currency');
    const outcome = await unitOfWork.run(async (): Promise<LedgerOutcome | null> => {
      const project = await projects.get(tag.projectId);
      if (project === null) return null;
      const recorded = await incomes.byCharge(charge.id, { forUpdate: true });
      if (recorded !== null) return this.#apply(project, recorded, charge, false);
      const agreement = await agreements.at(project.id, charge.createdAt);
      const now = clock.now();
      const fresh: Income = {
        id: ids.next(),
        projectId: project.id,
        kind: tag.kind,
        sourceKey: tag.sourceKey,
        originId: tag.originId,
        refCode: tag.refCode,
        paymentIntentId,
        chargeId: charge.id,
        amountCents: charge.amountCents,
        currency,
        settlement: null,
        refundedCents: 0,
        disputeStatus: null,
        status: 'pending_fee',
        agreementVersion: agreement?.version ?? null,
        payerEmail: charge.payerEmail,
        payerCountry: charge.payerCountry,
        paidAt: charge.createdAt,
        recordedAt: now,
        updatedAt: now,
      };
      return this.#apply(project, fresh, charge, true);
    });
    return outcome ?? this.#skip(paymentIntentId, 'unknown_project');
  }

  /**
   * In the caller's unit: adds the entries Stripe's balance transactions call for that the ledger
   * doesn't hold yet, and saves the income's settlement, refunds, dispute and status. New income
   * is inserted; a concurrent insert of the same charge leaves this one to sync it next time.
   */
  async #apply(
    project: Project,
    income: Income,
    charge: ChargeRecord,
    isNew: boolean,
  ): Promise<LedgerOutcome> {
    const { income: incomes, ledger, jobs, events, ids, clock, logger } = this.#deps;
    const now = clock.now();
    const settlement = charge.balance === null ? null : settlementOf(charge.balance);
    const refundedCents = Math.min(charge.refundedCents, income.amountCents);
    const disputeStatus = disputeStatusOf(charge.disputes);
    const status = incomeStatus({
      settled: settlement !== null,
      amountCents: income.amountCents,
      refundedCents,
      disputeStatus,
    });
    const changed =
      isNew ||
      status !== income.status ||
      refundedCents !== income.refundedCents ||
      disputeStatus !== income.disputeStatus ||
      (settlement === null) !== (income.settlement === null);
    const next: Income = changed
      ? { ...income, settlement, refundedCents, disputeStatus, status, updatedAt: now }
      : income;
    if (isNew) {
      if (!(await incomes.insert(next))) {
        // Recorded meanwhile, by a webhook or a reconciliation: sync what that recorded.
        const stored = await incomes.byCharge(charge.id, { forUpdate: true });
        if (stored === null) throw new Error(`Income for ${charge.id} was neither new nor stored.`);
        return this.#apply(project, stored, charge, false);
      }
    } else if (changed) {
      await incomes.update(next);
    }
    const added = await ledger.append(
      entryDraftsFor(charge).map((draft): LedgerEntry => ({
        id: ids.next(),
        projectId: next.projectId,
        incomeId: next.id,
        memberId: null,
        recordedAt: now,
        ...draft,
      })),
    );
    if (status === 'pending_fee') {
      await jobs.enqueue(
        LEDGER_FEE_QUEUE,
        { chargeId: charge.id },
        { key: `ledger-fee:${charge.id}`, startAfter: new Date(now.getTime() + FEE_FIRST_LOOK_MS) },
      );
    }
    if (isNew && next.kind === 'sale' && project.status === 'cancelled') {
      // A Checkout opened before the project was cancelled was paid after: it goes back too (#144).
      await jobs.enqueue(
        REFUND_SALES_QUEUE,
        { projectId: next.projectId },
        { key: `sales-refund:${next.projectId}:${next.id}` },
      );
    }
    // Troupe records it on behalf of the project's organizer.
    const actor = systemActor(project.createdBy);
    const facts = {
      incomeId: next.id,
      kind: next.kind,
      sourceKey: next.sourceKey,
      amountCents: next.amountCents,
      currency: next.currency,
      status: next.status,
    };
    if (isNew) {
      await events.record({
        type: 'income.recorded',
        projectId: next.projectId,
        actor,
        audience: { kind: 'members' },
        payload: { ...facts, refCode: next.refCode },
      });
    } else if (changed || added.length > 0) {
      // Any change to what it holds, a second partial refund or a fee Stripe gave back included:
      // payouts work out again what they paid out of it (#40).
      await events.record({
        type: 'income.updated',
        projectId: next.projectId,
        actor,
        audience: { kind: 'members' },
        payload: { ...facts, from: income.status, refundedCents, disputeStatus },
      });
    }
    logger.info(
      {
        projectId: next.projectId,
        incomeId: next.id,
        chargeId: charge.id,
        status,
        added: added.length,
      },
      isNew ? 'income recorded' : 'income synced',
    );
    return { kind: isNew ? 'recorded' : 'synced', income: next, added: added.length };
  }

  /**
   * A page of the project's income, newest payment first. Only owners see who paid.
   *
   * @throws Validation `invalid_filter` or `invalid_cursor`
   */
  async listIncome(
    actor: Actor,
    projectId: string,
    filter: IncomeFilter = {},
  ): Promise<Page<Income>> {
    const from = filter.from ?? null;
    const to = filter.to ?? null;
    checkRange(from, to);
    const refCode = filter.refCode ? normalizeRefCode(filter.refCode) : null;
    if (refCode !== null && !isRefCode(refCode)) {
      throw invalidFilter('refCode', "Use a member's ref code, such as 7K2M9QXA.");
    }
    const { membership } = await this.#deps.authz.require(actor, projectId, 'money.read');
    const page = pageRequest(filter);
    const rows = await this.#deps.income.list(projectId, {
      from,
      to,
      kind: filter.kind ?? null,
      sourceKey: filter.sourceKey ?? null,
      refCode,
      before: page.after === null ? null : timePosition(page.after),
      limit: page.limit,
    });
    const owner = membership.role === 'owner';
    return toPage(
      rows.map((row) => asSeenBy(row, owner)),
      page.limit,
      (row) => timeCursor({ createdAt: row.paidAt, id: row.id }),
    );
  }

  /**
   * One line of income with its ledger entries. Only owners see who paid.
   *
   * @throws NotFound `income_not_found`
   */
  async getIncome(actor: Actor, projectId: string, incomeId: string): Promise<IncomeDetail> {
    const { membership } = await this.#deps.authz.require(actor, projectId, 'money.read');
    const income = isUuid(incomeId) ? await this.#deps.income.get(projectId, incomeId) : null;
    if (income === null) {
      throw new NotFound('income_not_found', 'This project has no such income.');
    }
    return {
      income: asSeenBy(income, membership.role === 'owner'),
      entries: await this.#deps.ledger.ofIncome(income.id),
    };
  }

  /**
   * A page of the project's ledger, newest entry first, with what the project holds now.
   *
   * @throws Validation `invalid_filter` or `invalid_cursor`
   */
  async listLedger(
    actor: Actor,
    projectId: string,
    filter: LedgerFilter = {},
  ): Promise<LedgerView> {
    const from = filter.from ?? null;
    const to = filter.to ?? null;
    checkRange(from, to);
    await this.#deps.authz.require(actor, projectId, 'money.read');
    const page = pageRequest(filter);
    const rows = await this.#deps.ledger.list(projectId, {
      from,
      to,
      before: page.after === null ? null : timePosition(page.after),
      limit: page.limit,
    });
    return {
      holdings: await this.#deps.ledger.holdings(projectId),
      refundsOwed: refundsOwedOf(await this.#deps.pledges.owedRefunds(projectId)),
      page: toPage(rows, page.limit, (entry) =>
        timeCursor({ createdAt: entry.occurredAt, id: entry.id }),
      ),
    };
  }
}

/** The fields of a Stripe event the ledger reads to find the charge it is about. */
const chargeObject = z.looseObject({
  data: z.looseObject({
    object: z.union([
      z.looseObject({ object: z.literal('charge'), id: z.string().regex(/^(ch|py)_/) }),
      z.looseObject({
        object: z.enum(['refund', 'dispute']),
        charge: z.string().regex(/^(ch|py)_/),
      }),
    ]),
  }),
});

const paymentObject = z.looseObject({
  data: z.looseObject({
    object: z.looseObject({ object: z.literal('payment_intent'), id: z.string().regex(/^pi_/) }),
  }),
});

/** An event's charge, or the charge its refund or dispute is of. */
function chargeOf(event: StoredStripeEvent): string {
  const { object } = chargeObject.parse(event.payload).data;
  return object.object === 'charge' ? object.id : object.charge;
}

/**
 * What the ledger does with Stripe's events (#39), on Troupe's own account: a payment that
 * succeeded is recorded, and a charge refunded or disputed is synced. Each reads Stripe afresh,
 * so the order events arrive in doesn't matter.
 */
export function ledgerEventHandlers(ledger: LedgerService): StripeEventHandler[] {
  return [
    {
      name: 'ledger.payments',
      types: ['payment_intent.succeeded'],
      handle: async (event) => {
        if (event.endpoint !== 'platform') return;
        await ledger.recordPayment(paymentObject.parse(event.payload).data.object.id);
      },
    },
    {
      name: 'ledger.charges',
      types: [
        'charge.refunded',
        'charge.refund.updated',
        'charge.dispute.created',
        'charge.dispute.updated',
        'charge.dispute.closed',
        'charge.dispute.funds_withdrawn',
        'charge.dispute.funds_reinstated',
      ],
      handle: async (event) => {
        if (event.endpoint !== 'platform') return;
        await ledger.syncCharge(chargeOf(event));
      },
    },
  ];
}
