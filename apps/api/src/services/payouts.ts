import { z } from 'zod';
import { InvalidState } from '../domain/errors.js';
import { type EventActor, systemActor } from '../domain/events.js';
import type { LedgerEntry } from '../domain/ledger.js';
import type { Currency } from '../domain/money.js';
import { type Page, pageRequest, timeCursor, timePosition, toPage } from '../domain/pagination.js';
import { readyToBePaid } from '../domain/payout-accounts.js';
import {
  approvedPayout,
  assertStatementVersion,
  buildStatement,
  carriedBalances,
  type CostOwed,
  declinedPayout,
  doneReversal,
  givenBack,
  newPayout,
  newTransfer,
  nothingToPayOut,
  PAID_OUT_STATUSES,
  type PaidOut,
  paidSoFar,
  type Payout,
  payoutAwaiting,
  payoutGroup,
  payoutNotFound,
  payoutOpen,
  payoutProgress,
  type PayoutUnwind,
  type PayTerms,
  projectNotDone,
  restatedPayout,
  reversalKey,
  sameStatement,
  type Statement,
  statementSuperseded,
  sentStatus,
  type Transfer,
  TRANSFER_METADATA,
  transferKey,
  type TransferReversal,
  type TransferStatus,
  UNSENT_STATUSES,
  unwindsFor,
  withPayoutApproval,
  HELD_REMINDER_MS,
} from '../domain/payouts.js';
import type { Project } from '../domain/projects.js';
import { DEFAULT_CURRENCY } from '../domain/terms.js';
import type { Actor } from '../domain/users.js';
import type { Clock } from '../ports/clock.js';
import type { IdGenerator } from '../ports/ids.js';
import type { JobQueue } from '../ports/jobs.js';
import type { Logger } from '../ports/logger.js';
import type { Payments, TransferRecord, TransferReversalRecord } from '../ports/payments.js';
import type { AgreementRepository } from '../repositories/agreements.js';
import type { CostRepository } from '../repositories/costs.js';
import type { IncomeHeld, LedgerRepository } from '../repositories/ledger.js';
import type { PayoutAccountRepository } from '../repositories/payout-accounts.js';
import type {
  PayoutRepository,
  PayoutUnwindRepository,
  TransferRepository,
} from '../repositories/payouts.js';
import type { MembershipRepository, ProjectRepository } from '../repositories/projects.js';
import type { SubmissionRepository } from '../repositories/submissions.js';
import type { UnitOfWork } from '../repositories/unit-of-work.js';
import { assertWebActor, type Authz } from './authz.js';
import type { EventRecorder } from './events.js';
import type { StripeEventHandler } from './stripe-events.js';

/** The queue that sends an approved payout's transfers (#40). */
export const SEND_PAYOUT_QUEUE = 'payout.send';
/** The queue that takes a member's part of a refund back from their transfer (#40). */
export const REVERSE_TRANSFER_QUEUE = 'payout.reverse';

/** The most each step of the sweep reads at once. */
const SWEEP_LIMIT = 500;

/** A job's key that lets the sweep start it again at most once an hour. */
function hourlyKey(queue: string, id: string, at: Date): string {
  return `${queue}:${id}:${at.toISOString().slice(0, 13)}`;
}

function errorText(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  return text.length === 0 ? 'Stripe refused it.' : text.slice(0, 1_000);
}

/** One member's transfer from a payout, as everyone in the project sees it. */
export interface TransferSummary {
  readonly id: string;
  readonly userId: string;
  readonly amountCents: number;
  readonly status: TransferStatus;
  readonly sentAt: Date | null;
}

export interface PayoutView {
  readonly payout: Payout;
  /** Who has yet to approve the current version, in the order they joined; none once decided. */
  readonly awaiting: readonly string[];
  /** Each member's transfer, once everyone approved it. */
  readonly transfers: readonly TransferSummary[];
}

/** One of a member's own transfers, with the project it came from. */
export interface MyTransferView {
  readonly transfer: Transfer;
  readonly project: { readonly id: string; readonly title: string };
}

export interface PayoutsInput {
  readonly limit?: number;
  readonly cursor?: string | null;
}

export interface PayoutProposalInput {
  /** The terms' currency when left out. */
  readonly currency?: Currency;
}

export interface PayoutVersionInput {
  /** The version answered, as read: a superseded one is a conflict. */
  readonly statementVersion: number;
}

export interface PayoutDeclineInput extends PayoutVersionInput {
  readonly comment: string;
}

/** What one sweep did. */
export interface PayoutSweep {
  /** Sends and reversals started again. */
  readonly restarted: number;
  /** Members reminded that a transfer waits for their payout account. */
  readonly reminded: number;
  readonly failed: number;
}

export interface PayoutServiceDeps {
  readonly unitOfWork: UnitOfWork;
  readonly authz: Authz;
  /** Locked first, before any payout, transfer or reversal of it. */
  readonly projects: Pick<ProjectRepository, 'get' | 'getForUpdate' | 'getMany'>;
  readonly memberships: Pick<MembershipRepository, 'list' | 'getIncludingEnded'>;
  readonly agreements: Pick<AgreementRepository, 'current' | 'get'>;
  /** The approved work that earns each share (#34). */
  readonly submissions: Pick<SubmissionRepository, 'approved'>;
  /** The costs repaid first, when the terms say so (#44). */
  readonly costs: Pick<CostRepository, 'repayable'>;
  readonly ledger: Pick<LedgerRepository, 'append' | 'payable' | 'incomeHeld'>;
  readonly payouts: PayoutRepository;
  readonly transfers: TransferRepository;
  readonly unwinds: PayoutUnwindRepository;
  /** Where each member receives their money (#37). */
  readonly payoutAccounts: Pick<PayoutAccountRepository, 'get' | 'many'>;
  /** Null when Stripe is off. */
  readonly payments: Payments | null;
  readonly jobs: Pick<JobQueue, 'enqueue'>;
  readonly ids: IdGenerator;
  readonly events: EventRecorder;
  readonly clock: Clock;
  readonly logger: Logger;
}

/** The facts every payout event and notice carries. */
function payoutFacts(payout: Payout): Record<string, string | number> {
  return {
    payoutId: payout.id,
    number: payout.number,
    statementVersion: payout.statementVersion,
    heldCents: payout.statement.heldCents,
    currency: payout.currency,
  };
}

function transferFacts(transfer: Transfer): Record<string, string | number> {
  return {
    payoutId: transfer.payoutId,
    transferId: transfer.id,
    userId: transfer.userId,
    amountCents: transfer.amountCents,
    currency: transfer.currency,
  };
}

/**
 * Paying everyone's cut (#40). Once a project is done, a payout's statement says where everything
 * it holds goes, by the terms everyone agreed; every owner and member approves it by hand in the
 * web app, and only then does Troupe send each member their transfer. No person or agent moves
 * money any other way. Stripe is never called inside a unit of work, and every call to it is safe
 * to make again.
 */
export class PayoutService {
  readonly #deps: PayoutServiceDeps;

  constructor(deps: PayoutServiceDeps) {
    this.#deps = deps;
  }

  /** The project's payouts, newest first. */
  async list(actor: Actor, projectId: string, input: PayoutsInput = {}): Promise<Page<PayoutView>> {
    const { authz, payouts } = this.#deps;
    await authz.require(actor, projectId, 'payout.read');
    const page = pageRequest(input);
    const rows = await payouts.list(projectId, {
      before: page.after === null ? null : timePosition(page.after),
      limit: page.limit,
    });
    const listed = toPage(rows, page.limit, timeCursor);
    const items: PayoutView[] = [];
    for (const payout of listed.items) items.push(await this.#view(payout));
    return { ...listed, items };
  }

  /**
   * The payout, with its statement line by line.
   *
   * @throws NotFound `payout_not_found`
   */
  async get(actor: Actor, projectId: string, payoutId: string): Promise<PayoutView> {
    const { authz, payouts } = this.#deps;
    await authz.require(actor, projectId, 'payout.read');
    const payout = await payouts.get(projectId, payoutId);
    if (payout === null) throw payoutNotFound();
    return this.#view(payout);
  }

  /**
   * Proposes a payout of what the project holds in a currency, the terms' own unless named. An
   * owner proposes one once income arrives after the first, which Troupe proposed as the project
   * was completed.
   *
   * @throws InvalidState `project_not_done`, `nothing_to_pay_out`; Conflict `payout_open`
   */
  async propose(
    actor: Actor,
    projectId: string,
    input: PayoutProposalInput = {},
  ): Promise<PayoutView> {
    const { unitOfWork, authz, agreements, logger } = this.#deps;
    const payout = await unitOfWork.run(async () => {
      const { project } = await authz.require(actor, projectId, 'payout.propose', {
        forUpdate: true,
      });
      if (project.status !== 'done') throw projectNotDone(project.status);
      const currency =
        input.currency ?? (await agreements.current(projectId))?.currency ?? DEFAULT_CURRENCY;
      const proposed = await this.#propose(project, currency, actor, actor.userId);
      if (proposed === null) throw nothingToPayOut(currency);
      return proposed;
    });
    logger.info({ projectId, payoutId: payout.id, via: actor.via }, 'payout proposed');
    return this.#view(payout);
  }

  /**
   * Proposes a payout in each currency the project holds money in, as it is completed (#17).
   * Returns how many it proposed.
   */
  async proposeOnCompletion(projectId: string): Promise<number> {
    const { unitOfWork, projects, ledger, logger } = this.#deps;
    const proposed = await unitOfWork.run(async () => {
      const project = await projects.getForUpdate(projectId);
      if (project?.status !== 'done') return 0;
      let count = 0;
      for (const { currency, cents } of await ledger.payable(projectId)) {
        if (cents <= 0) continue;
        const actor = systemActor(project.createdBy);
        const payout = await this.#propose(project, currency, actor, null, { skipOpen: true });
        if (payout !== null) count += 1;
      }
      return count;
    });
    if (proposed > 0)
      logger.info({ projectId, proposed }, 'payouts proposed as the project was completed');
    return proposed;
  }

  /**
   * Approves the statement's version, by hand. The statement is worked out again first: if what
   * the project holds or owes changed since, the new version goes to everyone to approve again,
   * and this answer is a conflict. The last approval approves the payout and makes each member's
   * transfer, in the same unit; Troupe sends them right after.
   *
   * @throws NotFound `payout_not_found`; InvalidState `project_not_done`, `payout_not_open`
   * @throws Conflict `payout_statement_superseded`
   */
  async approve(
    actor: Actor,
    projectId: string,
    payoutId: string,
    input: PayoutVersionInput,
  ): Promise<PayoutView> {
    const { unitOfWork, authz, payouts, events, jobs, clock, logger } = this.#deps;
    const outcome = await unitOfWork.run(async () => {
      const { project } = await authz.require(actor, projectId, 'payout.respond', {
        forUpdate: true,
      });
      if (project.status !== 'done') throw projectNotDone(project.status);
      const payout = await payouts.get(projectId, payoutId, { forUpdate: true });
      if (payout === null) throw payoutNotFound();
      assertStatementVersion(payout, input.statementVersion);
      const now = clock.now();
      const fresh = await this.#statement(projectId, payout.currency);
      if (!sameStatement(fresh, payout.statement)) {
        return { superseded: true, payout: await this.#restate(project, payout, fresh, now) };
      }
      let next = withPayoutApproval(payout, actor.userId, now);
      if (next !== payout) {
        await events.record({
          type: 'payout.member_approved',
          projectId,
          actor,
          audience: { kind: 'members' },
          payload: payoutFacts(next),
        });
      }
      if (payoutAwaiting(next, await this.#deciders(projectId)).length > 0) {
        if (next !== payout) await payouts.update(next);
        return { superseded: false, payout: next };
      }
      next = approvedPayout(next, now);
      const made = await this.#transfersFor(project, next, now);
      const progressed = payoutProgress(next, made, now) ?? next;
      await payouts.update(progressed);
      await events.record({
        type: 'payout.approved',
        projectId,
        actor,
        audience: { kind: 'members' },
        payload: { ...payoutFacts(progressed), transfers: made.length },
      });
      if (progressed.status === 'paid') await this.#paid(project, progressed);
      if (made.some(({ status }) => status === 'pending')) {
        await jobs.enqueue(
          SEND_PAYOUT_QUEUE,
          { projectId, payoutId },
          { key: `payout-send:${payoutId}:approved` },
        );
      }
      return { superseded: false, payout: progressed };
    });
    if (outcome.superseded) throw statementSuperseded(outcome.payout);
    logger.info(
      { projectId, payoutId, status: outcome.payout.status, via: actor.via },
      'payout approved by a member',
    );
    return this.#view(outcome.payout);
  }

  /**
   * Declines the statement's version, by hand, saying why. An owner proposes another once it is
   * sorted out.
   *
   * @throws NotFound `payout_not_found`; InvalidState `project_not_done`, `payout_not_open`
   * @throws Conflict `payout_statement_superseded`; Validation `payout_comment_invalid`
   */
  async decline(
    actor: Actor,
    projectId: string,
    payoutId: string,
    input: PayoutDeclineInput,
  ): Promise<PayoutView> {
    const { unitOfWork, authz, payouts, events, clock, logger } = this.#deps;
    const declined = await unitOfWork.run(async () => {
      const { project } = await authz.require(actor, projectId, 'payout.respond', {
        forUpdate: true,
      });
      if (project.status !== 'done') throw projectNotDone(project.status);
      const payout = await payouts.get(projectId, payoutId, { forUpdate: true });
      if (payout === null) throw payoutNotFound();
      assertStatementVersion(payout, input.statementVersion);
      const next = declinedPayout(payout, actor.userId, input.comment, clock.now());
      await payouts.update(next);
      await events.record({
        type: 'payout.declined',
        projectId,
        actor,
        audience: { kind: 'members' },
        payload: payoutFacts(next),
      });
      return next;
    });
    logger.info({ projectId, payoutId, via: actor.via }, 'payout declined');
    return this.#view(declined);
  }

  /**
   * What a payout in `currency` would pay now (#41): the statement Troupe would propose, worked
   * out the same way, without proposing anything. Null when the project has no agreement yet, or
   * nothing to pay out in that currency. Whoever asks has been allowed to see the project's money.
   */
  async preview(projectId: string, currency: Currency): Promise<Statement | null> {
    if ((await this.#deps.agreements.current(projectId)) === null) return null;
    const statement = await this.#statement(projectId, currency);
    return statement.heldCents > 0 ? statement : null;
  }

  /** The person's own transfers, across projects, newest first. Never for an agent. */
  async myTransfers(actor: Actor, input: PayoutsInput = {}): Promise<Page<MyTransferView>> {
    assertWebActor(actor);
    const { transfers, projects } = this.#deps;
    const page = pageRequest(input);
    const rows = await transfers.ofUser(actor.userId, {
      before: page.after === null ? null : timePosition(page.after),
      limit: page.limit,
    });
    const listed = toPage(rows, page.limit, timeCursor);
    const titled = await projects.getMany([...new Set(listed.items.map((t) => t.projectId))]);
    const titles = new Map(titled.map(({ id, title }) => [id, title]));
    return {
      ...listed,
      items: listed.items.map((transfer) => ({
        transfer,
        project: { id: transfer.projectId, title: titles.get(transfer.projectId) ?? '' },
      })),
    };
  }

  /**
   * What an income line's change means for payouts, after a payment, a refund or a dispute: if
   * payouts paid out more of it than it holds now, they give the difference back, newest first,
   * and each member's part is taken back from their transfer; and an open payout's statement is
   * worked out again, a new version everyone approves again if it changed. In the unit of the
   * consumer that heard of the change.
   */
  async incomeChanged(projectId: string, incomeId: string): Promise<void> {
    const { unitOfWork, projects, ledger, payouts, clock } = this.#deps;
    await unitOfWork.run(async () => {
      const project = await projects.getForUpdate(projectId);
      if (project === null) return;
      const line = (await ledger.incomeHeld(projectId)).find((held) => held.incomeId === incomeId);
      if (line === undefined) return;
      await this.#unwind(project, line);
      if (project.status !== 'done') return;
      const open = await payouts.open(projectId, line.currency, { forUpdate: true });
      if (open === null) return;
      const fresh = await this.#statement(projectId, open.currency);
      if (!sameStatement(fresh, open.statement)) {
        await this.#restate(project, open, fresh, clock.now());
      }
    });
  }

  /**
   * Sends each transfer of an approved payout that hasn't gone yet, and records it. Stripe forgets
   * an idempotency key after a day, so the transfers already made for the payout are read first,
   * and none is made twice. A held transfer goes once its member's account can receive money.
   *
   * @throws when a transfer fails, so that the job runs again; it stays `failed` until then
   */
  async send(projectId: string, payoutId: string): Promise<void> {
    this.#outsideUnit('send');
    const { payouts, transfers, logger } = this.#deps;
    const payout = await payouts.get(projectId, payoutId);
    if (payout === null || (payout.status !== 'approved' && payout.status !== 'paying')) return;
    const due = (await transfers.ofPayout(payoutId)).filter(
      ({ status, amountCents }) => UNSENT_STATUSES.includes(status) && amountCents > 0,
    );
    let failed = 0;
    if (due.length > 0) {
      const made = await this.#made(payoutId);
      for (const transfer of due) {
        if (!(await this.#sendOne(transfer, made.get(transfer.id) ?? null))) failed += 1;
      }
    }
    await this.#progress(projectId, payoutId);
    if (failed > 0) {
      logger.warn({ projectId, payoutId, failed }, 'payout transfers failed');
      throw new Error(`${String(failed)} of payout ${payoutId}'s transfers failed.`);
    }
  }

  /**
   * Starts sending what was held for a member, once their payout account can receive money (#37).
   * In the unit of the consumer that heard the account changed; `key` makes each start once per
   * change.
   */
  async releaseHeld(userId: string, key: string): Promise<number> {
    const { transfers, jobs } = this.#deps;
    const held = await transfers.heldFor(userId);
    const payouts = new Map(held.map((transfer) => [transfer.payoutId, transfer.projectId]));
    for (const [payoutId, projectId] of payouts) {
      await jobs.enqueue(
        SEND_PAYOUT_QUEUE,
        { projectId, payoutId },
        { key: `payout-send:${payoutId}:${key}` },
      );
    }
    return held.length;
  }

  /**
   * Takes a member's part of a refund back from their transfer: off it, if it hasn't been sent
   * yet, or back from their account at Stripe, as far as Stripe can. What it can't take back they
   * owe the project, and their next transfers in it pay that down. Safe to run twice.
   *
   * @throws while their transfer is being sent, so that it runs again
   */
  async reverse(reversalId: string): Promise<void> {
    this.#outsideUnit('reverse');
    const { transfers, unwinds, clock } = this.#deps;
    const reversal = await unwinds.reversal(reversalId);
    if (reversal?.status !== 'pending') return;
    let transfer = reversal.transferId === null ? null : await transfers.get(reversal.transferId);
    if (transfer === null) {
      await this.#finishReversal(reversalId, 0, null);
      return;
    }
    if (transfer.sendingAt !== null) {
      throw new Error(`Transfer ${transfer.id} is being sent: its reversal waits for it.`);
    }
    if (UNSENT_STATUSES.includes(transfer.status)) {
      const made =
        this.#deps.payments === null
          ? null
          : ((await this.#made(transfer.payoutId)).get(transfer.id) ?? null);
      if (made === null) {
        await this.#takeOff(reversalId, transfer.id);
        await this.#progress(transfer.projectId, transfer.payoutId);
        return;
      }
      transfer = await this.#record(transfer.id, made);
      if (transfer === null) return;
    }
    const stripeId = transfer.stripeTransferId;
    if (stripeId === null) throw new Error(`Transfer ${transfer.id} was sent without an id.`);
    const payments = this.#payments();
    const current = await payments.retrieveTransfer(stripeId);
    if (current === null) throw new Error(`Stripe has no transfer ${stripeId}.`);
    let taken: TransferReversalRecord | null =
      current.reversals.find(
        ({ metadata }) => metadata[TRANSFER_METADATA.reversalId] === reversal.id,
      ) ?? null;
    const left = current.amountCents - current.amountReversedCents;
    const amountCents = Math.min(reversal.cents, left);
    if (taken === null && amountCents > 0) {
      taken = await payments.reverseTransfer({
        transferId: stripeId,
        amountCents,
        metadata: {
          [TRANSFER_METADATA.projectId]: reversal.projectId,
          [TRANSFER_METADATA.payoutId]: reversal.payoutId,
          [TRANSFER_METADATA.transferId]: transfer.id,
          [TRANSFER_METADATA.reversalId]: reversal.id,
        },
        idempotencyKey: reversalKey(reversal),
      });
    }
    const after = await payments.retrieveTransfer(stripeId);
    if (after !== null) await this.#syncReversals(transfer.id, after);
    await this.#finishReversal(reversalId, taken?.amountCents ?? 0, taken?.id ?? null);
    this.#deps.logger.info(
      {
        projectId: reversal.projectId,
        reversalId,
        cents: reversal.cents,
        reversedCents: taken?.amountCents ?? 0,
        at: clock.now().toISOString(),
      },
      'transfer reversed',
    );
  }

  /**
   * Brings a transfer up to date with Stripe, from its webhooks: one sent but not yet recorded,
   * and what came back of it. Transfers that aren't a payout's are left alone.
   */
  async syncTransfer(stripeTransferId: string): Promise<void> {
    this.#outsideUnit('syncTransfer');
    const record = await this.#payments().retrieveTransfer(stripeTransferId);
    if (record === null) return;
    const transferId = record.metadata[TRANSFER_METADATA.transferId];
    if (transferId === undefined) return;
    const transfer = await this.#deps.transfers.get(transferId);
    if (transfer === null) return;
    if (UNSENT_STATUSES.includes(transfer.status)) await this.#record(transfer.id, record);
    else await this.#syncReversals(transfer.id, record);
    await this.#progress(transfer.projectId, transfer.payoutId);
  }

  /**
   * Every hour: starts again, at most once an hour each, the sending of every approved payout with
   * money still to send, held money included, and every reversal still to take; then reminds each
   * member whose transfer has waited two weeks for their payout account, once. Never calls Stripe
   * itself.
   */
  async sweep(): Promise<PayoutSweep> {
    const { payouts, transfers, unwinds, jobs, clock, logger } = this.#deps;
    const now = clock.now();
    let restarted = 0;
    for (const payout of await payouts.withStatus(['approved', 'paying'], SWEEP_LIMIT)) {
      const key = hourlyKey(SEND_PAYOUT_QUEUE, payout.id, now);
      const payload = { projectId: payout.projectId, payoutId: payout.id };
      if ((await jobs.enqueue(SEND_PAYOUT_QUEUE, payload, { key })) !== null) restarted += 1;
    }
    for (const reversal of await unwinds.pending(SWEEP_LIMIT)) {
      const key = hourlyKey(REVERSE_TRANSFER_QUEUE, reversal.id, now);
      const payload = { reversalId: reversal.id };
      if ((await jobs.enqueue(REVERSE_TRANSFER_QUEUE, payload, { key })) !== null) restarted += 1;
    }
    let reminded = 0;
    let failed = 0;
    const since = new Date(now.getTime() - HELD_REMINDER_MS);
    for (const transfer of await transfers.heldSince(since, SWEEP_LIMIT)) {
      try {
        if (await this.#remindHeld(transfer.id)) reminded += 1;
      } catch (error) {
        failed += 1;
        logger.warn(
          { transferId: transfer.id, err: errorText(error) },
          'held transfer not reminded',
        );
      }
    }
    const swept = { restarted, reminded, failed };
    if (restarted + reminded + failed > 0) logger.info(swept, 'payouts swept');
    return swept;
  }

  /**
   * What the project holds for paying out in a currency, and where it goes, by the terms in
   * force: worked out from the ledger, earlier payouts and what refunds took back of them, the
   * costs to repay, and the approved work that earns each share.
   */
  async #statement(projectId: string, currency: Currency): Promise<Statement> {
    const { agreements, memberships, submissions, costs, ledger, payouts, transfers, unwinds } =
      this.#deps;
    const rules = await agreements.current(projectId);
    if (rules === null) {
      throw new InvalidState('agreement_missing', 'The project has no agreement to pay out by.');
    }
    const paid = await payouts.paidOut(projectId, currency);
    const paidOut = await this.#paidOut(projectId, currency, paid);
    const so = paidSoFar(paidOut);
    const payable = (await ledger.payable(projectId)).find((held) => held.currency === currency);
    const unsent = (await transfers.unsent(projectId))
      .filter((transfer) => transfer.currency === currency)
      .reduce((total, { amountCents }) => total + amountCents, 0);
    const uncovered = (await ledger.incomeHeld(projectId))
      .filter((line) => line.currency === currency)
      .map((line) => ({
        incomeId: line.incomeId,
        agreementVersion: line.agreementVersion,
        cents: line.cents - (so.income.get(line.incomeId) ?? 0),
      }))
      .filter(({ cents }) => cents > 0);
    const versions = new Map<number, PayTerms>();
    for (const { agreementVersion } of uncovered) {
      if (agreementVersion === null || agreementVersion === rules.version) continue;
      if (versions.has(agreementVersion)) continue;
      const agreement = await agreements.get(projectId, agreementVersion);
      if (agreement !== null) versions.set(agreementVersion, agreement);
    }
    const owed: CostOwed[] = (await costs.repayable(projectId))
      .filter((cost) => cost.currency === currency)
      .map((cost) => ({
        costId: cost.id,
        shares: cost.shares.map(({ userId, amountCents }) => ({
          userId,
          cents: amountCents - (so.costs.get(`${cost.id}:${userId}`) ?? 0),
        })),
      }));
    const approved = await submissions.approved(projectId);
    const current = new Set(
      (await memberships.list(projectId)).map(({ membership }) => membership.userId),
    );
    const named = new Set<string>();
    for (const terms of [rules, ...versions.values()]) {
      for (const { userId } of terms.split) named.add(userId);
    }
    for (const { submission } of approved) named.add(submission.submittedBy);
    const leavers = new Set([...named].filter((userId) => !current.has(userId)));
    return buildStatement({
      currency,
      heldCents: Math.max(0, (payable?.cents ?? 0) - unsent),
      rules,
      versions,
      uncovered,
      costs: owed,
      fixedPaid: so.fixed,
      approved,
      leavers,
      carried: carriedBalances(await unwinds.reversalsOf(projectId, currency), paid),
    });
  }

  /** Payouts that paid money out, each with what refunds took back of it since. */
  async #paidOut(
    projectId: string,
    currency: Currency,
    paid: readonly Payout[],
  ): Promise<PaidOut[]> {
    const undone = await this.#deps.unwinds.ofProject(projectId, currency);
    return paid.map((payout) => ({
      payout,
      unwinds: undone.filter((unwind) => unwind.payoutId === payout.id),
    }));
  }

  /** Proposes a payout in a currency, under the project's lock; null when nothing is held. */
  async #propose(
    project: Project,
    currency: Currency,
    actor: EventActor,
    proposedBy: string | null,
    options: { readonly skipOpen?: boolean } = {},
  ): Promise<Payout | null> {
    const { payouts, ids, events, clock } = this.#deps;
    const open = await payouts.open(project.id, currency, { forUpdate: true });
    if (open !== null) {
      if (options.skipOpen === true) return null;
      throw payoutOpen(open);
    }
    const statement = await this.#statement(project.id, currency);
    if (statement.heldCents === 0) return null;
    const payout = newPayout({
      id: ids.next(),
      projectId: project.id,
      number: (await payouts.count(project.id)) + 1,
      statement,
      proposedBy,
      now: clock.now(),
    });
    await payouts.insert(payout);
    await events.record({
      type: 'payout.proposed',
      projectId: project.id,
      actor,
      audience: { kind: 'members' },
      payload: payoutFacts(payout),
    });
    return payout;
  }

  /** The statement's next version, which everyone approves again. */
  async #restate(
    project: Project,
    payout: Payout,
    statement: Statement,
    now: Date,
  ): Promise<Payout> {
    const { payouts, events } = this.#deps;
    const restated = restatedPayout(payout, statement, now);
    await payouts.update(restated);
    await events.record({
      type: 'payout.restated',
      projectId: project.id,
      actor: systemActor(project.createdBy),
      audience: { kind: 'members' },
      payload: payoutFacts(restated),
    });
    return restated;
  }

  /** Everyone who works in the project, in the order they joined: who approves a payout. */
  async #deciders(projectId: string): Promise<string[]> {
    return (await this.#deps.memberships.list(projectId))
      .filter(({ membership }) => membership.role !== 'joining')
      .map(({ membership }) => membership.userId);
  }

  /** Makes each member's transfer of an approved payout: held for whoever can't receive it yet. */
  async #transfersFor(project: Project, payout: Payout, now: Date): Promise<Transfer[]> {
    const { memberships, payoutAccounts, transfers, ids, events } = this.#deps;
    const payees = payout.statement.payees.filter(({ transferCents }) => transferCents > 0);
    const accounts = await payoutAccounts.many(payees.map(({ userId }) => userId));
    const made: Transfer[] = [];
    for (const payee of payees) {
      const membership = await memberships.getIncludingEnded(project.id, payee.userId);
      if (membership === null) {
        throw new Error(`Payout ${payout.id} pays ${payee.userId}, who was never in the project.`);
      }
      const account = accounts.find(({ userId }) => userId === payee.userId) ?? null;
      made.push(
        newTransfer({
          id: ids.next(),
          payout,
          payee,
          membershipId: membership.id,
          ready: readyToBePaid(account),
          now,
        }),
      );
    }
    await transfers.insert(made);
    for (const transfer of made) {
      if (transfer.status !== 'held') continue;
      await events.record({
        type: 'transfer.held',
        projectId: project.id,
        actor: systemActor(project.createdBy),
        audience: { kind: 'users', userIds: [transfer.userId] },
        payload: transferFacts(transfer),
      });
    }
    return made;
  }

  async #paid(project: Project, payout: Payout): Promise<void> {
    await this.#deps.events.record({
      type: 'payout.paid',
      projectId: project.id,
      actor: systemActor(project.createdBy),
      audience: { kind: 'members' },
      payload: payoutFacts(payout),
    });
  }

  /** The payout's transfers Stripe has made already, by Troupe's id. */
  async #made(payoutId: string): Promise<Map<string, TransferRecord>> {
    const made = new Map<string, TransferRecord>();
    for (const record of await this.#payments().listTransfers(payoutGroup(payoutId))) {
      const transferId = record.metadata[TRANSFER_METADATA.transferId];
      if (transferId !== undefined && !made.has(transferId)) made.set(transferId, record);
    }
    return made;
  }

  /**
   * Sends one transfer, claimed first so nothing else changes it meanwhile; or records the one
   * Stripe made already. Holds it while its member's account can't receive money. False when
   * Stripe refused it.
   */
  async #sendOne(transfer: Transfer, made: TransferRecord | null): Promise<boolean> {
    const { unitOfWork, transfers, payoutAccounts, events, clock, logger } = this.#deps;
    if (made !== null) {
      await this.#record(transfer.id, made);
      return true;
    }
    const claim = await unitOfWork.run(async () => {
      const current = await transfers.get(transfer.id, { forUpdate: true });
      if (current === null || !UNSENT_STATUSES.includes(current.status)) return null;
      if (current.amountCents === 0) return null;
      const account = await payoutAccounts.get(current.userId);
      const now = clock.now();
      if (account === null || !readyToBePaid(account)) {
        if (current.status === 'held') return null;
        const held: Transfer = { ...current, status: 'held', updatedAt: now };
        await transfers.update(held);
        const project = await this.#deps.projects.get(current.projectId);
        await events.record({
          type: 'transfer.held',
          projectId: current.projectId,
          actor: systemActor(project?.createdBy ?? current.userId),
          audience: { kind: 'users', userIds: [current.userId] },
          payload: transferFacts(held),
        });
        return null;
      }
      const claimed: Transfer = {
        ...current,
        status: current.status === 'held' ? 'pending' : current.status,
        sendingAt: now,
        updatedAt: now,
      };
      await transfers.update(claimed);
      return { transfer: claimed, destination: account.stripeAccountId };
    });
    if (claim === null) return true;
    const { transfer: claimed, destination } = claim;
    let record: TransferRecord;
    try {
      record = await this.#payments().createTransfer({
        destination,
        amountCents: claimed.amountCents,
        currency: claimed.currency,
        group: payoutGroup(claimed.payoutId),
        metadata: {
          [TRANSFER_METADATA.projectId]: claimed.projectId,
          [TRANSFER_METADATA.payoutId]: claimed.payoutId,
          [TRANSFER_METADATA.transferId]: claimed.id,
        },
        idempotencyKey: transferKey(claimed),
      });
    } catch (error) {
      await unitOfWork.run(async () => {
        const current = await transfers.get(claimed.id, { forUpdate: true });
        if (current === null || !UNSENT_STATUSES.includes(current.status)) return;
        await transfers.update({
          ...current,
          status: 'failed',
          lastError: errorText(error),
          sendingAt: null,
          updatedAt: clock.now(),
        });
      });
      logger.warn({ transferId: claimed.id, err: errorText(error) }, 'transfer failed');
      return false;
    }
    await this.#record(claimed.id, record);
    return true;
  }

  /**
   * Records a transfer Stripe made as sent, with its money in the ledger: what it repays of costs
   * as `cost_repaid`, the rest as `transfer`. Then what came back of it. Returns it as it stands.
   */
  async #record(transferId: string, record: TransferRecord): Promise<Transfer | null> {
    const { unitOfWork, transfers, ledger, ids, events, clock, logger } = this.#deps;
    const recorded = await unitOfWork.run(async () => {
      const current = await transfers.get(transferId, { forUpdate: true });
      if (current === null) return null;
      if (!UNSENT_STATUSES.includes(current.status)) return current;
      const now = clock.now();
      if (record.amountCents !== current.amountCents) {
        logger.warn(
          { transferId, recorded: current.amountCents, sent: record.amountCents },
          'Stripe sent another amount than the transfer holds',
        );
      }
      const amountCents = record.amountCents;
      const repaid = Math.min(current.costRepaidCents, amountCents);
      const sent: Transfer = {
        ...current,
        amountCents,
        costRepaidCents: repaid,
        status: 'sent',
        stripeTransferId: record.id,
        reversedCents: 0,
        lastError: null,
        sendingAt: null,
        sentAt: now,
        updatedAt: now,
      };
      await transfers.update(sent);
      const entry = (kind: 'cost_repaid' | 'transfer', cents: number): LedgerEntry => ({
        id: ids.next(),
        projectId: current.projectId,
        kind,
        cents: -cents,
        currency: current.currency,
        incomeId: null,
        memberId: current.userId,
        balanceTransactionId: record.balanceTransactionId,
        occurredAt: record.createdAt,
        recordedAt: now,
      });
      const entries: LedgerEntry[] = [];
      if (repaid > 0) entries.push(entry('cost_repaid', repaid));
      if (amountCents - repaid > 0) entries.push(entry('transfer', amountCents - repaid));
      await ledger.append(entries);
      const project = await this.#deps.projects.get(current.projectId);
      await events.record({
        type: 'transfer.sent',
        projectId: current.projectId,
        actor: systemActor(project?.createdBy ?? current.userId),
        audience: { kind: 'members' },
        payload: transferFacts(sent),
      });
      return sent;
    });
    if (recorded === null) return null;
    return (await this.#syncReversals(transferId, record)) ?? recorded;
  }

  /** What came back of a sent transfer, as Stripe says, and its money in the ledger. */
  async #syncReversals(transferId: string, record: TransferRecord): Promise<Transfer | null> {
    const { unitOfWork, transfers, ledger, ids, clock } = this.#deps;
    return unitOfWork.run(async () => {
      const current = await transfers.get(transferId, { forUpdate: true });
      if (current === null || current.stripeTransferId !== record.id) return current;
      const now = clock.now();
      const reversedCents = Math.min(record.amountReversedCents, current.amountCents);
      const status = sentStatus(current.amountCents, reversedCents);
      const next: Transfer =
        reversedCents === current.reversedCents && status === current.status
          ? current
          : { ...current, reversedCents, status, updatedAt: now };
      if (next !== current) await transfers.update(next);
      await ledger.append(
        record.reversals.flatMap((reversal): LedgerEntry[] =>
          reversal.balanceTransactionId === null || reversal.amountCents <= 0
            ? []
            : [
                {
                  id: ids.next(),
                  projectId: current.projectId,
                  kind: 'transfer_reversal',
                  cents: reversal.amountCents,
                  currency: current.currency,
                  incomeId: null,
                  memberId: current.userId,
                  balanceTransactionId: reversal.balanceTransactionId,
                  occurredAt: reversal.createdAt,
                  recordedAt: now,
                },
              ],
        ),
      );
      return next;
    });
  }

  /** An approved payout as its transfers stand: paying, or paid once none is left to send. */
  async #progress(projectId: string, payoutId: string): Promise<void> {
    const { unitOfWork, projects, payouts, transfers, clock } = this.#deps;
    await unitOfWork.run(async () => {
      const project = await projects.getForUpdate(projectId);
      const payout = await payouts.get(projectId, payoutId, { forUpdate: true });
      if (project === null || payout === null) return;
      const next = payoutProgress(payout, await transfers.ofPayout(payoutId), clock.now());
      if (next === null) return;
      await payouts.update(next);
      if (next.status === 'paid') await this.#paid(project, next);
    });
  }

  /**
   * Gives back what payouts paid out of an income line that now holds less: the newest payout
   * first, each from the bottom of its statement up, and each member's part of it taken back from
   * their transfer by a job.
   */
  async #unwind(project: Project, line: IncomeHeld): Promise<void> {
    const { payouts, transfers, unwinds, jobs, ids, events, clock } = this.#deps;
    const paid = await payouts.paidOut(project.id, line.currency);
    if (paid.length === 0) return;
    const paidOut = await this.#paidOut(project.id, line.currency, paid);
    const covered = paidSoFar(paidOut).income.get(line.incomeId) ?? 0;
    const short = covered - Math.max(line.cents, 0);
    if (short <= 0) return;
    const now = clock.now();
    for (const plan of unwindsFor(line.incomeId, short, paidOut)) {
      const payout = paid.find(({ id }) => id === plan.payoutId);
      if (payout === undefined) continue;
      const unwind: PayoutUnwind = {
        id: ids.next(),
        payoutId: payout.id,
        projectId: project.id,
        incomeId: line.incomeId,
        currency: line.currency,
        cents: plan.cents,
        lines: plan.lines,
        createdAt: now,
      };
      const theirs = await transfers.ofPayout(payout.id);
      const reversals: TransferReversal[] = [...givenBack(payout.statement.lines, plan.lines)].map(
        ([userId, cents]) => ({
          id: ids.next(),
          unwindId: unwind.id,
          payoutId: payout.id,
          projectId: project.id,
          userId,
          transferId: theirs.find((transfer) => transfer.userId === userId)?.id ?? null,
          currency: line.currency,
          cents,
          reversedCents: 0,
          carriedCents: 0,
          stripeReversalId: null,
          status: 'pending',
          createdAt: now,
          updatedAt: now,
        }),
      );
      await unwinds.insert(unwind, reversals);
      for (const reversal of reversals) {
        await jobs.enqueue(
          REVERSE_TRANSFER_QUEUE,
          { reversalId: reversal.id },
          { key: `reversal:${reversal.id}` },
        );
      }
      await events.record({
        type: 'payout.unwound',
        projectId: project.id,
        actor: systemActor(project.createdBy),
        audience: { kind: 'members' },
        payload: {
          payoutId: payout.id,
          number: payout.number,
          incomeId: line.incomeId,
          cents: plan.cents,
          currency: line.currency,
        },
      });
    }
  }

  /** Takes a reversal off a transfer that hasn't been sent, under their locks. */
  async #takeOff(reversalId: string, transferId: string): Promise<void> {
    const { unitOfWork, transfers, unwinds, clock } = this.#deps;
    const done = await unitOfWork.run(async () => {
      const transfer = await transfers.get(transferId, { forUpdate: true });
      const reversal = await unwinds.reversal(reversalId, { forUpdate: true });
      if (reversal?.status !== 'pending' || transfer === null) return true;
      if (transfer.sendingAt !== null || !UNSENT_STATUSES.includes(transfer.status)) return false;
      const now = clock.now();
      const taken = Math.min(reversal.cents, transfer.amountCents);
      const amountCents = transfer.amountCents - taken;
      await transfers.update({
        ...transfer,
        amountCents,
        costRepaidCents: Math.min(transfer.costRepaidCents, amountCents),
        updatedAt: now,
      });
      await this.#reversed(doneReversal(reversal, taken, null, now));
      return true;
    });
    if (!done) throw new Error(`Transfer ${transferId} changed: its reversal runs again.`);
  }

  /** Marks a reversal done, under its lock: what came back, and what is carried. */
  async #finishReversal(
    reversalId: string,
    reversedCents: number,
    stripeReversalId: string | null,
  ): Promise<void> {
    const { unitOfWork, unwinds, clock } = this.#deps;
    await unitOfWork.run(async () => {
      const reversal = await unwinds.reversal(reversalId, { forUpdate: true });
      if (reversal?.status !== 'pending') return;
      await this.#reversed(doneReversal(reversal, reversedCents, stripeReversalId, clock.now()));
    });
  }

  async #reversed(reversal: TransferReversal): Promise<void> {
    const { unwinds, projects, events } = this.#deps;
    await unwinds.updateReversal(reversal);
    const project = await projects.get(reversal.projectId);
    await events.record({
      type: 'transfer.reversed',
      projectId: reversal.projectId,
      actor: systemActor(project?.createdBy ?? reversal.userId),
      audience: { kind: 'users', userIds: [reversal.userId] },
      payload: {
        reversalId: reversal.id,
        payoutId: reversal.payoutId,
        ...(reversal.transferId === null ? {} : { transferId: reversal.transferId }),
        userId: reversal.userId,
        cents: reversal.cents,
        reversedCents: reversal.reversedCents,
        carriedCents: reversal.carriedCents,
        currency: reversal.currency,
      },
    });
  }

  /** Reminds a member, once, that a transfer still waits for their payout account. */
  async #remindHeld(transferId: string): Promise<boolean> {
    const { unitOfWork, transfers, projects, events, clock } = this.#deps;
    return unitOfWork.run(async () => {
      const transfer = await transfers.get(transferId, { forUpdate: true });
      if (transfer?.status !== 'held' || transfer.heldRemindedAt !== null) return false;
      const now = clock.now();
      const reminded: Transfer = { ...transfer, heldRemindedAt: now, updatedAt: now };
      await transfers.update(reminded);
      const project = await projects.get(transfer.projectId);
      await events.record({
        type: 'transfer.still_held',
        projectId: transfer.projectId,
        actor: systemActor(project?.createdBy ?? transfer.userId),
        audience: { kind: 'users', userIds: [transfer.userId] },
        payload: transferFacts(reminded),
      });
      return true;
    });
  }

  async #view(payout: Payout): Promise<PayoutView> {
    const open = payout.status === 'proposed';
    const awaiting = open ? payoutAwaiting(payout, await this.#deciders(payout.projectId)) : [];
    const made = PAID_OUT_STATUSES.includes(payout.status)
      ? await this.#deps.transfers.ofPayout(payout.id)
      : [];
    return {
      payout,
      awaiting,
      transfers: made.map(({ id, userId, amountCents, status, sentAt }) => ({
        id,
        userId,
        amountCents,
        status,
        sentAt,
      })),
    };
  }

  #payments(): Payments {
    if (this.#deps.payments === null) {
      throw new Error('Payments are off: STRIPE_SECRET_KEY is not set, so no money moves.');
    }
    return this.#deps.payments;
  }

  #outsideUnit(method: string): void {
    if (this.#deps.unitOfWork.isActive()) {
      throw new Error(`PayoutService.${method} calls Stripe, so it runs outside a unit.`);
    }
  }
}

/**
 * What payouts do with Stripe's events (#40): a transfer made, changed or reversed is read again.
 * Only for events on Troupe's own account, where it makes them.
 */
export function payoutEventHandlers(service: PayoutService): StripeEventHandler[] {
  return [
    {
      name: 'payouts.transfers',
      types: ['transfer.created', 'transfer.updated', 'transfer.reversed'],
      handle: async (event) => {
        if (event.endpoint !== 'platform') return;
        const transfer = transferObject.parse(event.payload).data.object;
        await service.syncTransfer(transfer.id);
      },
    },
  ];
}

const transferObject = z.looseObject({
  data: z.looseObject({ object: z.looseObject({ id: z.string().regex(/^tr_[A-Za-z0-9_]+$/) }) }),
});
