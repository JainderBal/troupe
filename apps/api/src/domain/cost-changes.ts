import { COST_LAPSE_REASONS, type Cost, type CostStatus } from './costs.js';
import type { Actor, ActorChannel } from './users.js';

/**
 * A cost's history (#44): every change to it, from one status to the next, and who made it, or
 * which of Troupe's rules did. People propose, counter, approve the last, decline, cancel and show
 * receipts; rules ask for shares, fund, hold and release the money, cancel, and give money back.
 * Nobody, person or agent, moves a cost's money by hand, so the history is how the team sees
 * where it went, and why.
 */
export const COST_RULES = [
  /** Approved: Troupe asked each member but the buyer for their share (#43). */
  'shares_asked',
  /** Approved with nobody but the buyer owing anything: funded at once (#43). */
  'nothing_owed',
  /** The last share asked for was paid (#43). */
  'all_paid',
  /** Funded, but the buyer's payout account can't receive the money yet. */
  'release_held',
  /** Troupe sent what members paid, less Stripe's fees, to the buyer. */
  'released',
  /** The buyer hadn't shown what they spent two weeks after the release. */
  'receipt_overdue',
  /** Cancelled after members paid: Troupe gives back what they paid. */
  'refunds_started',
  /** Everything members paid was given back. */
  'all_refunded',
  /** Troupe cancelled it: the team changed, the project ended, or its time ran out. */
  ...COST_LAPSE_REASONS,
] as const;
export type CostRule = (typeof COST_RULES)[number];

/** The small facts a change keeps: amounts, ids, a reason. */
export type CostChangeDetails = Readonly<Record<string, string | number | boolean | null>>;

/** Who changed a cost by hand. */
export interface CostChanger {
  readonly userId: string;
  readonly via: ActorChannel;
}

/** One change in a cost's history: by a person, or by one of Troupe's rules, never both. */
export interface CostChange {
  readonly id: string;
  readonly costId: string;
  /** What it was before; null for its first, when it was proposed. */
  readonly from: CostStatus | null;
  readonly to: CostStatus;
  /** Its version after the change. */
  readonly version: number;
  /** Who changed it by hand; null when a rule did. */
  readonly by: CostChanger | null;
  readonly rule: CostRule | null;
  readonly details: CostChangeDetails;
  readonly at: Date;
}

/** What caused a change: a person's request, or a rule. */
export type CostChangeCause = { readonly actor: Actor } | { readonly rule: CostRule };

/** The change that took a cost from `before` (null when it is new) to `after`, at its update. */
export function costChange(input: {
  readonly id: string;
  readonly before: Pick<Cost, 'status'> | null;
  readonly after: Pick<Cost, 'id' | 'status' | 'version' | 'updatedAt'>;
  readonly cause: CostChangeCause;
  readonly details?: CostChangeDetails;
}): CostChange {
  const { cause } = input;
  return {
    id: input.id,
    costId: input.after.id,
    from: input.before?.status ?? null,
    to: input.after.status,
    version: input.after.version,
    by: 'actor' in cause ? { userId: cause.actor.userId, via: cause.actor.via } : null,
    rule: 'rule' in cause ? cause.rule : null,
    details: input.details ?? {},
    at: input.after.updatedAt,
  };
}
