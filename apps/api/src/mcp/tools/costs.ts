import { z } from 'zod';
import { COST_STATUSES } from '../../domain/costs.js';
import { type FieldError, Validation } from '../../domain/errors.js';
import { MAX_MEMBERS } from '../../domain/invitations.js';
import { normalizeHandle } from '../../domain/profiles.js';
import { TOTAL_BPS } from '../../domain/split.js';
import type { Actor, User } from '../../domain/users.js';
import type { CostContribution, CostView } from '../../services/costs.js';
import type { ProjectContextService } from '../../services/project-context.js';
import { type AgentTool, defineTool, type McpServices } from '../registry.js';
import { untrusted } from '../untrusted.js';
import { pageInput } from './paging.js';
import { taskPointer } from './tasks.js';

/** How a tool shows someone with a share: their id, and their handle to mention them by. */
type Person = { readonly userId: string; readonly handle: string | null };

/** The people of the project, by id, to show each share's person by their handle. */
async function peopleOf(
  projectContext: ProjectContextService,
  actor: Actor,
  projectId: string,
): Promise<ReadonlyMap<string, User>> {
  const { members } = await projectContext.context(actor, projectId);
  return new Map(members.map(({ user }) => [user.id, user]));
}

function personOf(people: ReadonlyMap<string, User>, userId: string): Person {
  return { userId, handle: people.get(userId)?.handle ?? null };
}

/** A cost as the tools show it. What people wrote comes marked; how anyone paid, never. */
function costSummary({ cost, awaiting }: CostView, people: ReadonlyMap<string, User>) {
  const approved = new Set(cost.approvals.map(({ userId }) => userId));
  return {
    id: cost.id,
    projectId: cost.projectId,
    taskId: cost.taskId,
    purpose: untrusted(cost.purpose),
    status: cost.status,
    version: cost.version,
    totalCents: cost.totalCents,
    currency: cost.currency,
    deadline: cost.deadline.toISOString(),
    proposedBy: personOf(people, cost.proposedBy),
    buyer: personOf(people, cost.buyerId),
    receiptRequired: cost.receiptRequired,
    shares: cost.shares.map(({ userId, amountCents }) => ({
      ...personOf(people, userId),
      amountCents,
      approved: approved.has(userId),
    })),
    awaiting: awaiting.map((userId) => personOf(people, userId)),
    reason: untrusted(cost.reason),
    lapseReason: cost.lapseReason,
    releaseHeldAt: cost.releaseHeldAt?.toISOString() ?? null,
    releasedAt: cost.releasedAt?.toISOString() ?? null,
    receipt:
      cost.receipt === null
        ? null
        : {
            spentCents: cost.receipt.spentCents,
            withFile: cost.receipt.assetId !== null,
            note: untrusted(cost.receipt.note),
            at: cost.receipt.at.toISOString(),
          },
    refundedAt: cost.refundedAt?.toISOString() ?? null,
    createdAt: cost.createdAt.toISOString(),
  };
}

/** What each member was asked for, and whether they paid: amounts and dates only. */
function contributionSummary(contribution: CostContribution, people: ReadonlyMap<string, User>) {
  return {
    ...personOf(people, contribution.userId),
    amountCents: contribution.amountCents,
    status: contribution.status,
    paidAt: contribution.paidAt?.toISOString() ?? null,
    releasedAt: contribution.releasedAt?.toISOString() ?? null,
    refundedAt: contribution.refundedAt?.toISOString() ?? null,
  };
}

/**
 * The user id of each person a share or the buyer names, by handle or by id, among the project's
 * people; a name that matches nobody is reported, all at once, as the cost's own rules are.
 *
 * @throws Validation `cost_invalid`
 */
function resolvePeople(
  people: ReadonlyMap<string, User>,
  named: readonly { readonly path: string; readonly handle?: string; readonly userId?: string }[],
): string[] {
  const byHandle = new Map(
    [...people.values()].flatMap((user) =>
      user.handle === null ? [] : [[normalizeHandle(user.handle), user.id] as const],
    ),
  );
  const errors: FieldError[] = [];
  const ids = named.map(({ path, handle, userId }) => {
    if ((handle === undefined) === (userId === undefined)) {
      errors.push({
        path,
        code: 'person_unnamed',
        message: 'Name each person by their handle or by their user id: one of the two.',
      });
      return '';
    }
    const found = userId ?? byHandle.get(normalizeHandle(handle ?? ''));
    if (found === undefined || !people.has(found)) {
      errors.push({
        path,
        code: 'person_unknown',
        message: `${handle ?? userId ?? ''} works in no role in this project: get_project_context lists who does.`,
      });
      return '';
    }
    return found;
  });
  if (errors.length > 0) {
    throw new Validation(
      'cost_invalid',
      errors.length === 1 ? errors[0]!.message : 'Some people named are not in the project.',
      errors,
    );
  }
  return ids;
}

const costPointer = {
  projectId: z.uuid().describe('The project, by its id from list_projects.'),
  costId: z.uuid().describe('The cost, by its id from list_costs.'),
};

const personName = {
  handle: z
    .string()
    .min(1)
    .max(64)
    .optional()
    .describe('Their handle, as get_project_context lists it, with or without the @.'),
  userId: z.uuid().optional().describe('Or their user id, as get_project_context lists it.'),
};

/**
 * Shared costs (#42–#45), for a member's own Claude Code: read them, propose one for a task its
 * person created, and remind whoever hasn't paid their share. Approving, answering, cancelling,
 * paying and showing a receipt stay with people, by hand in the web app: the policy refuses any
 * agent, and no tool offers them.
 */
export function costTools({ costs, agentWork, projectContext }: McpServices): AgentTool[] {
  return [
    defineTool({
      name: 'list_costs',
      title: "List the project's shared costs",
      description:
        "Lists the project's shared costs, newest first: what each is for, what it costs in all, " +
        "its status, each person's share and whether they approved its version. A cost is open " +
        'while everyone with a share decides, approved once all of them approved the same ' +
        'version, funding while Troupe collects the shares, funded once all are paid, released ' +
        'once the buyer has the money, completed once they showed what they spent; or declined, ' +
        'cancelled, refunding, refunded. Amounts are in cents. When `nextCursor` is not null, ' +
        'pass it as `cursor` for the next page.',
      input: z
        .object({
          projectId: z.uuid().describe('The project, by its id from list_projects.'),
          status: z.enum(COST_STATUSES).optional().describe('Only costs in this status.'),
          ...pageInput,
        })
        .strict(),
      readOnly: true,
      async run({ actor }, { projectId, ...input }) {
        const [page, people] = await Promise.all([
          costs.list(actor, projectId, input),
          peopleOf(projectContext, actor, projectId),
        ]);
        return {
          items: page.items.map((view) => costSummary(view, people)),
          nextCursor: page.nextCursor,
        };
      },
    }),
    defineTool({
      name: 'get_cost_status',
      title: "Read a shared cost's status",
      description:
        'Reads one shared cost: its terms, who has yet to approve its version, and, once it is ' +
        'collecting, what each member was asked for and whether they paid, with the dates: never ' +
        'how they paid. It shows where the money is: held for the buyer while their payout ' +
        "account can't receive it, released to them, the receipt they showed, or refunded. Read " +
        'only.',
      input: z.object(costPointer).strict(),
      readOnly: true,
      async run({ actor }, { projectId, costId }) {
        const [detail, people] = await Promise.all([
          costs.get(actor, projectId, costId),
          peopleOf(projectContext, actor, projectId),
        ]);
        return {
          ...costSummary(detail, people),
          contributions: detail.contributions.map((asked) => contributionSummary(asked, people)),
        };
      },
    }),
    defineTool({
      name: 'propose_cost_split',
      title: 'Propose a shared cost for a task',
      description:
        "Proposes what a task's work costs, and how everyone who works in the project splits it, " +
        "for a task the person created, in the agreed terms' currency. Name every owner and " +
        'member once, by handle or user id, all with amounts in cents that add up to the total, ' +
        `or all with basis points that add up to ${String(TOTAL_BPS)}; a zero share lets one ` +
        'person cover it. The deadline, by when every share is paid, is 1 to 60 days away. The ' +
        'cost is open until everyone with a share, the person included, approves it by hand in ' +
        'the web app: no Claude Code approves, pays, releases or cancels a cost. Every rule ' +
        'broken is reported at once.',
      input: z
        .object({
          ...taskPointer,
          purpose: z
            .string()
            .max(1_000)
            .describe('What the money is for, on one line: 1 to 200 characters.'),
          totalCents: z.number().int().describe('What it costs in all, in cents.'),
          deadline: z.iso.datetime().describe('By when every share is to be paid.'),
          buyer: z
            .object(personName)
            .strict()
            .optional()
            .describe('Who pays the vendor and receives the money: the person, if left out.'),
          receiptRequired: z
            .boolean()
            .optional()
            .describe('Whether the buyer shows a receipt once paid: yes if left out.'),
          shares: z
            .array(
              z
                .object({
                  ...personName,
                  amountCents: z.number().int().optional().describe('Their share, in cents.'),
                  bps: z
                    .number()
                    .int()
                    .optional()
                    .describe(`Or their part, in basis points of ${String(TOTAL_BPS)}.`),
                })
                .strict(),
            )
            .min(1)
            .max(MAX_MEMBERS)
            .describe('One for each owner and member.'),
        })
        .strict(),
      readOnly: false,
      async run({ actor }, input) {
        const task = await agentWork.resolve(actor, input);
        const people = await peopleOf(projectContext, actor, task.projectId);
        const named = input.shares.map((share, index) => ({
          path: `shares.${String(index)}`,
          ...share,
        }));
        const ids = resolvePeople(
          people,
          input.buyer === undefined ? named : [...named, { path: 'buyer', ...input.buyer }],
        );
        const proposed = await costs.propose(actor, task.projectId, {
          taskId: task.id,
          purpose: input.purpose,
          totalCents: input.totalCents,
          deadline: new Date(input.deadline),
          ...(input.buyer === undefined ? {} : { buyerId: ids[named.length] }),
          ...(input.receiptRequired === undefined
            ? {}
            : { receiptRequired: input.receiptRequired }),
          shares: input.shares.map(({ amountCents, bps }, index) => ({
            userId: ids[index]!,
            ...(amountCents === undefined ? {} : { amountCents }),
            ...(bps === undefined ? {} : { bps }),
          })),
        });
        return costSummary(proposed, people);
      },
      projectOf: (output) => output.projectId,
      taskOf: (output) => output.taskId,
    }),
    defineTool({
      name: 'remind_contributors',
      title: "Remind whoever hasn't paid their share",
      description:
        'Reminds each member whose share of a cost Troupe is collecting is still unpaid, in the ' +
        "app and by email as they chose, saying it came from the person's Claude Code. Each " +
        "member hears at most once a day, in the project's time zone, whoever reminds them, " +
        "Troupe's own daily reminder included, and not on the day Troupe asked them. Lists whom " +
        'it reminded, and whom it skipped and why. It never pays for anyone.',
      input: z.object(costPointer).strict(),
      readOnly: false,
      async run({ actor }, { projectId, costId }) {
        const sent = await costs.remind(actor, projectId, costId);
        const people = await peopleOf(projectContext, actor, projectId);
        return {
          projectId,
          costId,
          reminded: sent.reminded.map((userId) => personOf(people, userId)),
          skipped: sent.skipped.map(({ userId, reason }) => ({
            ...personOf(people, userId),
            reason,
          })),
        };
      },
      projectOf: (output) => output.projectId,
    }),
  ];
}
