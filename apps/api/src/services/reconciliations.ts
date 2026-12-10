import { InvalidState, NotFound } from '../domain/errors.js';
import { type EventActor, systemActor } from '../domain/events.js';
import {
  FEE_PENDING_LIMIT_MS,
  type Income,
  MAX_MISMATCHES,
  type Mismatch,
  type MismatchCode,
  PAYMENT_METADATA,
  readPaymentTag,
  type Reconciliation,
  RECONCILIATION_WINDOW_MS,
} from '../domain/ledger.js';
import { isUuid } from '../domain/ids.js';
import { type Page, pageRequest, timeCursor, timePosition, toPage } from '../domain/pagination.js';
import type { Actor } from '../domain/users.js';
import type { Clock } from '../ports/clock.js';
import type { IdGenerator } from '../ports/ids.js';
import type { Logger } from '../ports/logger.js';
import type { PaymentRecord, Payments } from '../ports/payments.js';
import type { IncomeRepository, ReconciliationRepository } from '../repositories/ledger.js';
import type { ProjectRepository } from '../repositories/projects.js';
import type { UnitOfWork } from '../repositories/unit-of-work.js';
import type { Authz } from './authz.js';
import type { EventRecorder } from './events.js';
import type { LedgerService, SkipReason } from './ledger.js';

/** The most payments one reconciliation reads from Stripe. */
export const MAX_RECONCILED_PAYMENTS = 1_000;

export interface ReconciliationServiceDeps {
  readonly unitOfWork: UnitOfWork;
  readonly authz: Authz;
  readonly ledger: LedgerService;
  readonly income: IncomeRepository;
  readonly reconciliations: ReconciliationRepository;
  readonly projects: ProjectRepository;
  /** Null without a Stripe key: then there is nothing to reconcile. */
  readonly payments: Payments | null;
  readonly events: EventRecorder;
  readonly ids: IdGenerator;
  readonly clock: Clock;
  readonly logger: Logger;
}

/** What the daily sweep did, across projects. */
export interface SweepResult {
  /** Projects with payments in the window, each given a reconciliation. */
  readonly projects: number;
  readonly checked: number;
  readonly recorded: number;
  readonly mismatches: number;
  /** False when Stripe had more payments in the window than one reconciliation reads. */
  readonly complete: boolean;
}

interface Tally {
  checked: number;
  recorded: number;
  readonly mismatches: Mismatch[];
}

const SKIPPED: Record<Exclude<SkipReason, 'untagged'>, string> = {
  not_found: "Stripe couldn't find it when Troupe looked",
  not_succeeded: "it hasn't succeeded",
  malformed_projectId: "Troupe's tag on it names no project",
  malformed_kind: "Troupe's tag on it has no kind of income",
  malformed_sourceKey: "Troupe's tag on it has no revenue source",
  malformed_originId: "Troupe's tag on it has a malformed origin",
  malformed_refCode: "Troupe's tag on it has a malformed ref code",
  unknown_project: 'its project no longer exists',
  unsupported_currency: "it was paid in a currency Troupe doesn't take",
};

function money(cents: number, currency: string): string {
  return `${(cents / 100).toFixed(2)} ${currency.toUpperCase()}`;
}

/**
 * Compares the ledger with Stripe (#39), so nothing a webhook missed goes unrecorded. Every day
 * the sweep reads Stripe's payments of the last three days; an owner can ask for the same on
 * demand. A payment the ledger is missing is recorded the way its webhook would have, income
 * whose fee, refunds or dispute differ from Stripe's is synced, and whatever still differs is
 * kept as a mismatch, which notifies the project's owners.
 */
export class ReconciliationService {
  readonly #deps: ReconciliationServiceDeps;

  constructor(deps: ReconciliationServiceDeps) {
    this.#deps = deps;
  }

  #outsideUnit(method: string): void {
    if (this.#deps.unitOfWork.isActive()) {
      throw new Error(`ReconciliationService.${method} calls Stripe, so it runs outside a unit.`);
    }
  }

  /**
   * The daily job's step: reconciles every project that had payments in the window. Without a
   * Stripe key there is nothing to do.
   */
  async sweep(): Promise<SweepResult | null> {
    this.#outsideUnit('sweep');
    const { payments, clock, logger } = this.#deps;
    if (payments === null) {
      logger.info({}, 'ledger sweep skipped: Stripe is off');
      return null;
    }
    const windowEnd = clock.now();
    const windowStart = new Date(windowEnd.getTime() - RECONCILIATION_WINDOW_MS);
    const { tallies, complete } = await this.#compare(payments, windowStart, null);
    let saved = 0;
    for (const [projectId, tally] of tallies) {
      const reconciliation = await this.#save(projectId, null, windowStart, windowEnd, tally);
      if (reconciliation !== null) saved += 1;
    }
    const result: SweepResult = {
      projects: saved,
      checked: sum(tallies, 'checked'),
      recorded: sum(tallies, 'recorded'),
      mismatches: [...tallies.values()].reduce((n, tally) => n + tally.mismatches.length, 0),
      complete,
    };
    logger.info({ ...result }, 'ledger swept');
    return result;
  }

  /**
   * An owner's reconciliation of their project with Stripe's payments of the last three days.
   *
   * @throws NotFound, Forbidden or InvalidState from `Authz`
   * @throws NotFound `project_not_found` when the project is deleted while Stripe is read
   * @throws InvalidState `stripe_off` without a Stripe key
   */
  async reconcile(actor: Actor, projectId: string): Promise<Reconciliation> {
    this.#outsideUnit('reconcile');
    const { authz, payments, clock } = this.#deps;
    await authz.require(actor, projectId, 'money.reconcile');
    if (payments === null) {
      throw new InvalidState(
        'stripe_off',
        "Payments are off: STRIPE_SECRET_KEY is not set, so there's nothing to reconcile.",
      );
    }
    const windowEnd = clock.now();
    const windowStart = new Date(windowEnd.getTime() - RECONCILIATION_WINDOW_MS);
    const { tallies } = await this.#compare(payments, windowStart, projectId);
    const tally = tallies.get(projectId) ?? { checked: 0, recorded: 0, mismatches: [] };
    const reconciliation = await this.#save(projectId, actor, windowStart, windowEnd, tally);
    // Only a project without income can go meanwhile: one with income can't be deleted.
    if (reconciliation === null) throw new NotFound('project_not_found', 'Project not found.');
    return reconciliation;
  }

  /**
   * A page of the project's reconciliations, newest first.
   *
   * @throws Validation `invalid_cursor`
   */
  async list(
    actor: Actor,
    projectId: string,
    input: { readonly limit?: number; readonly cursor?: string | null } = {},
  ): Promise<Page<Reconciliation>> {
    await this.#deps.authz.require(actor, projectId, 'money.read');
    const page = pageRequest(input);
    const rows = await this.#deps.reconciliations.list(projectId, {
      before: page.after === null ? null : timePosition(page.after),
      limit: page.limit,
    });
    return toPage(rows, page.limit, timeCursor);
  }

  /** Compares Stripe's payments since `since` with the ledger, by project. */
  async #compare(
    payments: Payments,
    since: Date,
    onlyProject: string | null,
  ): Promise<{ tallies: Map<string, Tally>; complete: boolean }> {
    const { logger } = this.#deps;
    const listed = await payments.listPayments(since, MAX_RECONCILED_PAYMENTS);
    if (!listed.complete) {
      logger.warn(
        { since, limit: MAX_RECONCILED_PAYMENTS },
        'reconciliation read only the latest payments',
      );
    }
    const tallies = new Map<string, Tally>();
    const tallyOf = (projectId: string): Tally => {
      let tally = tallies.get(projectId);
      if (tally === undefined) {
        tally = { checked: 0, recorded: 0, mismatches: [] };
        tallies.set(projectId, tally);
      }
      return tally;
    };
    for (const payment of listed.payments) {
      if (payment.status !== 'succeeded') continue;
      const reading = readPaymentTag(payment.metadata);
      if (!reading.ok && reading.reason === 'untagged') continue;
      // A malformed tag that still names a project is that project's to hear about.
      const projectId = reading.ok
        ? reading.tag.projectId
        : (payment.metadata[PAYMENT_METADATA.projectId] ?? '');
      if (!isUuid(projectId)) {
        logger.warn({ paymentIntentId: payment.id }, 'payment tag names no project');
        continue;
      }
      if (onlyProject !== null && projectId !== onlyProject) continue;
      const tally = tallyOf(projectId);
      tally.checked += 1;
      await this.#check(payment, tally);
    }
    return { tallies, complete: listed.complete };
  }

  /** Records or syncs one payment, and notes what still differs. */
  async #check(payment: PaymentRecord, tally: Tally): Promise<void> {
    const { ledger, income: incomes, clock } = this.#deps;
    const note = (code: MismatchCode, incomeId: string | null, message: string) => {
      if (tally.mismatches.length < MAX_MISMATCHES) {
        tally.mismatches.push({ code, paymentIntentId: payment.id, incomeId, message });
      }
    };
    const recorded = await incomes.byPaymentIntent(payment.id);
    if (recorded === null) {
      const outcome = await ledger.recordPayment(payment.id);
      if (outcome.kind === 'recorded') tally.recorded += 1;
      if (outcome.kind === 'skipped' && outcome.reason !== 'untagged') {
        note(
          'not_recorded',
          null,
          `Stripe has payment ${payment.id}, but Troupe can't record it: ${SKIPPED[outcome.reason]}.`,
        );
      }
      return;
    }
    if (recorded.amountCents !== payment.amountCents || recorded.currency !== payment.currency) {
      note(
        'amount_differs',
        recorded.id,
        `The ledger has ${payment.id} as ${money(recorded.amountCents, recorded.currency)}, but Stripe has ${money(payment.amountCents, payment.currency)}.`,
      );
    }
    const charge = payment.charge;
    const differs = (income: Income) =>
      charge !== null &&
      (charge.refundedCents !== income.refundedCents ||
        charge.disputed !== (income.disputeStatus !== null));
    let current = recorded;
    if (current.status === 'pending_fee' || differs(current)) {
      const outcome = await ledger.syncCharge(current.chargeId);
      if (outcome.kind !== 'skipped') current = outcome.income;
    }
    const age = clock.now().getTime() - current.paidAt.getTime();
    if (current.status === 'pending_fee' && age > FEE_PENDING_LIMIT_MS) {
      note(
        'fee_pending',
        current.id,
        `Stripe still hasn't settled ${payment.id}, a day after it was paid.`,
      );
    }
    if (charge !== null && charge.refundedCents !== current.refundedCents) {
      note(
        'refunds_differ',
        current.id,
        `Stripe has refunded ${money(charge.refundedCents, payment.currency)} of ${payment.id}, but the ledger has ${money(current.refundedCents, current.currency)}.`,
      );
    }
    if (charge !== null && charge.disputed !== (current.disputeStatus !== null)) {
      note(
        'dispute_differs',
        current.id,
        charge.disputed
          ? `Stripe has a dispute of ${payment.id}, but the ledger has none.`
          : `The ledger has a dispute of ${payment.id}, but Stripe has none.`,
      );
    }
  }

  /** Keeps a reconciliation, and tells the owners about any mismatch. Null if the project went. */
  async #save(
    projectId: string,
    requestedBy: Actor | null,
    windowStart: Date,
    windowEnd: Date,
    tally: Tally,
  ): Promise<Reconciliation | null> {
    const { unitOfWork, projects, reconciliations, events, ids, clock, logger } = this.#deps;
    return unitOfWork.run(async () => {
      const project = await projects.get(projectId);
      if (project === null) {
        logger.warn({ projectId }, 'reconciliation skipped: no such project');
        return null;
      }
      const reconciliation: Reconciliation = {
        id: ids.next(),
        projectId,
        requestedBy: requestedBy?.userId ?? null,
        windowStart,
        windowEnd,
        checked: tally.checked,
        recorded: tally.recorded,
        mismatches: [...tally.mismatches],
        createdAt: clock.now(),
      };
      await reconciliations.insert(reconciliation);
      const actor: EventActor = requestedBy ?? systemActor(project.createdBy);
      await events.record({
        type: 'reconciliation.completed',
        projectId,
        actor,
        audience: { kind: 'owners' },
        payload: {
          reconciliationId: reconciliation.id,
          checked: reconciliation.checked,
          recorded: reconciliation.recorded,
          mismatches: reconciliation.mismatches.length,
        },
      });
      return reconciliation;
    });
  }
}

function sum(tallies: Map<string, Tally>, field: 'checked' | 'recorded'): number {
  return [...tallies.values()].reduce((total, tally) => total + tally[field], 0);
}
