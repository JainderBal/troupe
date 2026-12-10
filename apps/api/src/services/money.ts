import type { Agreement } from '../domain/agreements.js';
import { Validation } from '../domain/errors.js';
import type { Currency } from '../domain/money.js';
import {
  ALL_TIME,
  costMoney,
  type CurrencyMoney,
  type EntryTotal,
  incomeMoney,
  inRange,
  type MemberMoney,
  membersMoney,
  moneyCsv,
  type MoneyRange,
  type MoneySource,
  type MoneySummary,
  payoutParts,
  settleUpMonths,
  unknownSources,
} from '../domain/money-summary.js';
import {
  carriedBalances,
  PAID_OUT_STATUSES,
  type Payout,
  type Transfer,
  UNSENT_STATUSES,
} from '../domain/payouts.js';
import { DEFAULT_SOURCE_KEY, DEFAULT_SOURCE_LABEL, type MemberPay } from '../domain/terms.js';
import type { Actor, User } from '../domain/users.js';
import type { AgreementRepository } from '../repositories/agreements.js';
import type { CampaignRepository } from '../repositories/campaigns.js';
import type { CostRepository } from '../repositories/costs.js';
import type { LedgerRepository } from '../repositories/ledger.js';
import type {
  PayoutRepository,
  PayoutUnwindRepository,
  TransferRepository,
} from '../repositories/payouts.js';
import type { PledgeRepository } from '../repositories/pledges.js';
import type { MembershipRepository, ProjectRepository } from '../repositories/projects.js';
import type { SettleUpRepository } from '../repositories/settle-ups.js';
import type { UserRepository } from '../repositories/users.js';
import { assertWebActor, type Authz } from './authz.js';
import type { PayoutService } from './payouts.js';

/** More than any project has: its agreements' versions, costs and payouts are each read whole. */
const MAX_READ = 1_000;

export interface MoneyDeps {
  readonly authz: Authz;
  readonly projects: ProjectRepository;
  readonly memberships: MembershipRepository;
  readonly users: UserRepository;
  readonly agreements: AgreementRepository;
  readonly ledger: LedgerRepository;
  readonly costs: CostRepository;
  readonly campaigns: CampaignRepository;
  readonly pledges: PledgeRepository;
  readonly payouts: PayoutRepository;
  readonly transfers: TransferRepository;
  readonly unwinds: PayoutUnwindRepository;
  /** What receivers declared of settled-up sources (#100). */
  readonly settleUps: SettleUpRepository;
  /** The next payout, worked out as #40 proposes it. */
  readonly previews: Pick<PayoutService, 'preview'>;
}

/** The money page, with everyone it names. */
export interface MoneyPage extends MoneySummary {
  readonly people: ReadonlyMap<string, User>;
}

/** One person's own money, in one currency. */
export type OwnMoney = Pick<
  MemberMoney,
  'earnedCents' | 'costsRepaidCents' | 'sentCents' | 'reversedCents' | 'waitingCents' | 'owedCents'
> & { readonly currency: Currency };

/** A person's own money across the projects that paid them (#41). */
export interface Earnings {
  /** By currency, in all. */
  readonly totals: readonly OwnMoney[];
  /** Each project that paid them, newest project first, with its title. */
  readonly projects: readonly {
    readonly project: { readonly id: string; readonly title: string };
    readonly money: readonly OwnMoney[];
  }[];
}

function invalidFilter(path: string, message: string): Validation {
  return new Validation('invalid_filter', 'The filter is not valid.', [{ path, message }]);
}

/**
 * The money page (#41): what came in from each source, what it cost, what each member has
 * earned, what was sent and what is still held. It is worked out from the ledger, the payouts and
 * the costs on every read, so it always matches them. Everyone who works in the project sees the
 * same numbers, and none of them names a backer or a buyer. Nothing here moves money.
 */
export class MoneyService {
  readonly #deps: MoneyDeps;

  constructor(deps: MoneyDeps) {
    this.#deps = deps;
  }

  /**
   * The project's money: what moved money in the range, and what is held, owed and pledged now.
   *
   * @throws Validation `invalid_filter` when `to` isn't after `from`
   */
  async summary(actor: Actor, projectId: string, range: MoneyRange = ALL_TIME): Promise<MoneyPage> {
    if (range.from !== null && range.to !== null && range.from.getTime() >= range.to.getTime()) {
      throw invalidFilter('to', 'Use a time after `from`.');
    }
    await this.#deps.authz.require(actor, projectId, 'money.read');
    return this.#summary(projectId, range);
  }

  /** The project's money as a CSV file, safe to open in a spreadsheet. */
  async csv(actor: Actor, projectId: string, range: MoneyRange = ALL_TIME): Promise<string> {
    const page = await this.summary(actor, projectId, range);
    return moneyCsv(page, page.people);
  }

  /**
   * The person's own money in every project whose payouts paid them, current or left, and in all.
   * Never for an agent.
   */
  async earnings(actor: Actor): Promise<Earnings> {
    assertWebActor(actor);
    return this.earningsOf(actor.userId);
  }

  /** What `earnings` shows a person, for their export too (#58). */
  async earningsOf(userId: string): Promise<Earnings> {
    const { transfers, projects } = this.#deps;
    const ids = await transfers.projectsOf(userId);
    const titles = new Map(
      (await projects.getMany(ids)).map((project) => [project.id, project.title]),
    );
    const each = [];
    for (const projectId of ids) {
      const money = await this.#own(projectId, userId);
      if (money.length > 0) {
        each.push({ project: { id: projectId, title: titles.get(projectId) ?? '' }, money });
      }
    }
    const totals = new Map<Currency, OwnMoney>();
    for (const { money } of each) {
      for (const one of money) {
        const total = totals.get(one.currency);
        totals.set(one.currency, total === undefined ? one : addOwn(total, one));
      }
    }
    return {
      totals: [...totals.values()].sort((a, b) => (a.currency < b.currency ? -1 : 1)),
      projects: each.reverse(),
    };
  }

  /** One person's own money in a project, by currency, over all time. */
  async #own(projectId: string, userId: string): Promise<OwnMoney[]> {
    const { ledger, payouts, unwinds } = this.#deps;
    const totals = (await ledger.totals(projectId, ALL_TIME)).filter(
      (total) => total.memberId === userId,
    );
    const all = await payouts.list(projectId, { before: null, limit: MAX_READ });
    const paid = all.filter((payout) => PAID_OUT_STATUSES.includes(payout.status));
    const transfers = await this.#transfersOf(paid);
    const currencies = new Set<Currency>([
      ...paid.map(({ currency }) => currency),
      ...totals.map(({ currency }) => currency),
    ]);
    const money: OwnMoney[] = [];
    for (const currency of [...currencies].sort()) {
      const inCurrency = paid.filter((payout) => payout.currency === currency);
      const [row] = membersMoney({
        totals: totals.filter((total) => total.currency === currency),
        payouts: inCurrency,
        unwinds: await unwinds.ofProject(projectId, currency),
        transfers: transfers.filter((transfer) => transfer.currency === currency),
        owed: carriedBalances(await unwinds.reversalsOf(projectId, currency), inCurrency),
        released: [],
        byRefCode: new Map(),
        pay: new Map(),
        current: [userId],
        range: ALL_TIME,
      });
      if (row === undefined || !hasOwn(row)) continue;
      money.push({
        currency,
        earnedCents: row.earnedCents,
        costsRepaidCents: row.costsRepaidCents,
        sentCents: row.sentCents,
        reversedCents: row.reversedCents,
        waitingCents: row.waitingCents,
        owedCents: row.owedCents,
      });
    }
    return money;
  }

  async #transfersOf(paid: readonly Payout[]): Promise<Transfer[]> {
    const all: Transfer[] = [];
    for (const payout of paid) all.push(...(await this.#deps.transfers.ofPayout(payout.id)));
    return all;
  }

  async #summary(projectId: string, range: MoneyRange): Promise<MoneyPage> {
    const { memberships, agreements, ledger, costs, campaigns, pledges, payouts, unwinds } =
      this.#deps;
    const declared = (await this.#deps.settleUps.ofProject(projectId)).filter(
      ({ status }) => status !== 'cancelled',
    );
    const listed = await memberships.list(projectId);
    const current = listed
      .filter(({ membership }) => membership.role !== 'joining')
      .map(({ membership }) => membership.userId);
    const versions = await agreements.list(projectId, { before: null, limit: MAX_READ });
    const terms = versions[0] ?? null;
    const totals = await ledger.totals(projectId, range);
    const sources = sourcesOf(versions, totals);
    const holdings = await ledger.holdings(projectId);
    const payable = await ledger.payable(projectId);
    const allCosts = await costs.list(projectId, { status: null, before: null, limit: MAX_READ });
    const campaign = await campaigns.byProject(projectId);
    const standing = campaign === null ? null : await pledges.totals(campaign.id);
    const allPayouts = await payouts.list(projectId, { before: null, limit: MAX_READ });
    const paid = allPayouts.filter((payout) => PAID_OUT_STATUSES.includes(payout.status));
    const transfers = await this.#transfersOf(paid);
    const unsent = transfers.filter((transfer) => UNSENT_STATUSES.includes(transfer.status));

    const pay = new Map<string, MemberPay>(
      (terms?.split ?? []).map(({ userId, ...line }) => [userId, line]),
    );
    // A campaign takes the terms' currency as it launches (#95): pledges are in it.
    const backingIn = campaign === null ? null : (campaign.currency ?? terms?.currency ?? null);
    const currencies = new Set<Currency>([
      ...(terms === null ? [] : [terms.currency]),
      ...holdings.map(({ currency }) => currency),
      ...totals.map(({ currency }) => currency),
      ...allPayouts.map(({ currency }) => currency),
      ...allCosts.map(({ currency }) => currency),
      ...declared.map(({ currency }) => currency),
      ...(backingIn === null ? [] : [backingIn]),
    ]);
    const ordered = [...currencies].sort((a, b) => {
      if (a === terms?.currency) return -1;
      if (b === terms?.currency) return 1;
      return a < b ? -1 : 1;
    });

    const byRefCode = await this.#refCodes(projectId, listed, totals);
    const blocks: CurrencyMoney[] = [];
    const named = new Set<string>(current);
    for (const currency of ordered) {
      const inCurrency = totals.filter((total) => total.currency === currency);
      const held = holdings.find((holding) => holding.currency === currency)?.cents ?? 0;
      const forPayouts = payable.find((holding) => holding.currency === currency)?.cents ?? 0;
      const waiting = unsent
        .filter((transfer) => transfer.currency === currency)
        .reduce((cents, { amountCents }) => cents + amountCents, 0);
      const costsInCurrency = allCosts.filter((cost) => cost.currency === currency);
      const paidInCurrency = paid.filter((payout) => payout.currency === currency);
      const unwound = await unwinds.ofProject(projectId, currency);
      const open = allPayouts.some(
        (payout) => payout.currency === currency && payout.status === 'proposed',
      );
      const preview = open ? null : await this.#deps.previews.preview(projectId, currency);
      const members = membersMoney({
        totals: inCurrency,
        payouts: paidInCurrency,
        unwinds: unwound,
        transfers: transfers.filter((transfer) => transfer.currency === currency),
        owed: carriedBalances(await unwinds.reversalsOf(projectId, currency), paidInCurrency),
        released: costsInCurrency,
        byRefCode,
        pay,
        current,
        range,
      });
      const shown = allPayouts.filter(
        (payout) => payout.currency === currency && inRange(payout.createdAt, range),
      );
      const settleUps = settleUpMonths(
        declared.filter((settleUp) => settleUp.currency === currency),
        sources,
        range,
      );
      for (const { userId } of members) named.add(userId);
      for (const { userId } of settleUps) named.add(userId);
      for (const payee of preview?.payees ?? []) named.add(payee.userId);
      for (const payout of shown) {
        if (payout.proposedBy !== null) named.add(payout.proposedBy);
        for (const payee of payout.statement.payees) named.add(payee.userId);
      }
      blocks.push({
        currency,
        income: incomeMoney(inCurrency, sources),
        backing:
          standing !== null && backingIn === currency
            ? { backers: standing.backers, pledgedCents: standing.pledgedCents }
            : null,
        costs: costMoney(inCurrency, costsInCurrency, range, held - forPayouts),
        held: {
          totalCents: held,
          costsCents: held - forPayouts,
          waitingCents: waiting,
          toPayOutCents: preview?.heldCents ?? Math.max(0, forPayouts - waiting),
        },
        paidOutCents: [...payoutParts(paidInCurrency, unwound, range).values()].reduce(
          (cents, part) => cents + part.earned,
          0,
        ),
        payouts: shown,
        preview,
        members,
        settleUps,
      });
    }
    const users = await this.#deps.users.getMany([...named]);
    return {
      projectId,
      range,
      sources,
      currencies: blocks,
      people: new Map(users.map((user) => [user.id, user])),
    };
  }

  /**
   * Whose link each ref code in the totals is: every member's now, and the codes of those who
   * left, found by the people the ledger names.
   */
  async #refCodes(
    projectId: string,
    listed: Awaited<ReturnType<MembershipRepository['list']>>,
    totals: readonly EntryTotal[],
  ): Promise<Map<string, string>> {
    const codes = new Map(
      listed.map(({ membership }) => [membership.refCode, membership.userId] as const),
    );
    const wanted = new Set(
      totals.flatMap(({ refCode }) => (refCode === null || codes.has(refCode) ? [] : [refCode])),
    );
    for (const refCode of wanted) {
      const membership = await this.#deps.memberships.getByRefCode(projectId, refCode);
      if (membership !== null) codes.set(refCode, membership.userId);
    }
    return codes;
  }
}

/**
 * The sources of the terms in force, then those only older versions name, newest first, then any
 * key income counts under that no version names, by its key: the default source's by its label.
 */
function sourcesOf(
  versions: readonly Pick<Agreement, 'sources'>[],
  totals: readonly EntryTotal[],
): MoneySource[] {
  const sources: MoneySource[] = [];
  const seen = new Set<string>();
  for (const version of versions) {
    for (const source of version.sources) {
      if (seen.has(source.key)) continue;
      seen.add(source.key);
      sources.push({ key: source.key, label: source.label, kind: source.kind });
    }
  }
  for (const key of unknownSources(totals, sources)) {
    sources.push({
      key,
      label: key === DEFAULT_SOURCE_KEY ? DEFAULT_SOURCE_LABEL : key,
      kind: null,
    });
  }
  return sources;
}

function hasOwn(row: MemberMoney): boolean {
  return (
    row.earnedCents !== 0 ||
    row.costsRepaidCents !== 0 ||
    row.sentCents !== 0 ||
    row.reversedCents !== 0 ||
    row.waitingCents !== 0 ||
    row.owedCents !== 0
  );
}

function addOwn(a: OwnMoney, b: OwnMoney): OwnMoney {
  return {
    currency: a.currency,
    earnedCents: a.earnedCents + b.earnedCents,
    costsRepaidCents: a.costsRepaidCents + b.costsRepaidCents,
    sentCents: a.sentCents + b.sentCents,
    reversedCents: a.reversedCents + b.reversedCents,
    waitingCents: a.waitingCents + b.waitingCents,
    owedCents: a.owedCents + b.owedCents,
  };
}
