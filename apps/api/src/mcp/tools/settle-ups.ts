import { z } from 'zod';
import { SETTLE_UP_STATUSES } from '../../domain/settle-ups.js';
import type { SettleUpView } from '../../services/settle-ups.js';
import { type AgentTool, defineTool, type McpServices } from '../registry.js';
import { untrusted } from '../untrusted.js';

/** A settle-up as the tool shows it. What its receiver wrote, links and file names too, comes marked. */
function settleUpSummary({ settleUp, files }: SettleUpView) {
  return {
    id: settleUp.id,
    sourceKey: settleUp.sourceKey,
    month: settleUp.month,
    amountCents: settleUp.amountCents,
    currency: settleUp.currency,
    status: settleUp.status,
    declaredBy: settleUp.declaredBy,
    links: settleUp.links.map((link) => untrusted(link)),
    files: files.map((file) => ({ id: file.id, title: untrusted(file.title) })),
    note: untrusted(settleUp.note),
    declaredAt: settleUp.declaredAt.toISOString(),
    paidAt: settleUp.paidAt?.toISOString() ?? null,
    cancelledAt: settleUp.cancelledAt?.toISOString() ?? null,
  };
}

/** What receivers of settled-up sources declared (#100), which Claude Code may read only. */
export function settleUpTools({ settleUps }: McpServices): AgentTool[] {
  return [
    defineTool({
      name: 'list_settle_ups',
      title: 'List the settle-ups',
      description:
        'Lists what the receivers of settled-up sources declared, newest first, a page at a ' +
        'time: income that lands with one member, such as AdSense on a shared upload or a brand ' +
        'deal for the project, which they declare each month with links and files that show it ' +
        'and pay in to be split. Each has its source, month, amount in cents, and whether it is ' +
        'declared (waiting to be paid in), paid, or cancelled. To remind your person of a month ' +
        'they owe, read their sources in the terms. Read only: only the receiver declares, pays ' +
        "in or cancels one, in the web app, and nobody's Claude Code can move money.",
      input: z
        .object({
          projectId: z.uuid().describe('The project, by its id from list_projects.'),
          sourceKey: z.string().max(64).optional().describe('Only those of this source.'),
          status: z.enum(SETTLE_UP_STATUSES).optional(),
          cursor: z.string().max(512).optional().describe("The previous page's nextCursor."),
        })
        .strict(),
      readOnly: true,
      async run({ actor }, { projectId, ...filters }) {
        const page = await settleUps.list(actor, projectId, filters);
        return { items: page.items.map(settleUpSummary), nextCursor: page.nextCursor };
      },
    }),
  ];
}
