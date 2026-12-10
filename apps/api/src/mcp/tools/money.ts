import { z } from 'zod';
import type { Flow, MemberMoney } from '../../domain/money-summary.js';
import { type AgentTool, defineTool, type McpServices } from '../registry.js';
import { untrusted } from '../untrusted.js';

function flow({ payments, grossCents, feeCents, refundedCents, disputedCents, netCents }: Flow) {
  return { payments, grossCents, feeCents, refundedCents, disputedCents, netCents };
}

/** The person's own row, as the tool shows it: what the terms pay them, and their money. */
function own(member: MemberMoney | undefined) {
  if (member === undefined) return null;
  return {
    pay: member.pay,
    earnedCents: member.earnedCents,
    costsRepaidCents: member.costsRepaidCents,
    sentCents: member.sentCents,
    reversedCents: member.reversedCents,
    waitingCents: member.waitingCents,
    owedCents: member.owedCents,
    costsPaidCents: member.costsPaidCents,
    backers: member.backers,
    backedCents: member.backedCents,
    buyers: member.buyers,
    boughtCents: member.boughtCents,
  };
}

/** The project's money page (#41), which members' Claude Code may read and never act on. */
export function moneyTools({ money }: McpServices): AgentTool[] {
  return [
    defineTool({
      name: 'get_money_summary',
      title: "Read the project's money",
      description:
        "Reads the project's money, worked out from its ledger: what came in, in all, by kind " +
        '(pledge, sale, settle_up) and by the source of the terms each payment counts under, ' +
        "with Stripe's fees, refunds and disputes; its shared costs; what it holds now and what " +
        "for; what payouts paid out; what the next payout would pay in all; and your person's " +
        'own numbers: what the terms pay them, what they earned, what was sent them or waits ' +
        'for them, what they owe after refunds, their shares of costs, and the backers and ' +
        'buyers their link brought. Amounts are in cents, by currency. Read only: payouts and ' +
        "costs are approved by people in the web app, and nobody's Claude Code moves money. It " +
        "never names a backer or a buyer, nor shows other members' numbers.",
      input: z
        .object({ projectId: z.uuid().describe('The project, by its id from list_projects.') })
        .strict(),
      readOnly: true,
      async run({ actor }, { projectId }) {
        const page = await money.summary(actor, projectId);
        const labels = new Map(page.sources.map((source) => [source.key, source]));
        return {
          projectId,
          currencies: page.currencies.map((one) => ({
            currency: one.currency,
            income: {
              total: flow(one.income.total),
              byKind: {
                pledge: flow(one.income.byKind.pledge),
                sale: flow(one.income.byKind.sale),
                settle_up: flow(one.income.byKind.settle_up),
              },
              bySource: one.income.bySource.map((source) => ({
                key: source.key,
                label: untrusted(labels.get(source.key)?.label ?? source.key),
                kind: labels.get(source.key)?.kind ?? null,
                ...flow(source),
              })),
            },
            backing: one.backing,
            costs: {
              approved: one.costs.approved,
              approvedCents: one.costs.approvedCents,
              paidIn: flow(one.costs.paidIn),
              releasedCents: one.costs.releasedCents,
              repaidCents: one.costs.repaidCents,
              heldCents: one.costs.heldCents,
            },
            held: one.held,
            paidOutCents: one.paidOutCents,
            payouts: one.payouts.length,
            nextPayoutCents: one.preview?.heldCents ?? 0,
            yourNextPayout:
              one.preview?.payees.find((payee) => payee.userId === actor.userId) ?? null,
            yours: own(one.members.find((member) => member.userId === actor.userId)),
          })),
        };
      },
    }),
  ];
}
