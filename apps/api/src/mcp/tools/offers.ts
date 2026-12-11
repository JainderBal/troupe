import { z } from 'zod';
import type { OfferView } from '../../domain/offers.js';
import { type AgentTool, defineTool, type McpServices } from '../registry.js';
import { untrusted } from '../untrusted.js';

/** An offer as the tool shows it. What the owners wrote, the landing link too, comes marked. */
function offerSummary(offer: OfferView) {
  return {
    id: offer.id,
    status: offer.status,
    title: untrusted(offer.title),
    description: untrusted(offer.description),
    priceCents: offer.priceCents,
    currency: offer.currency,
    limit: offer.limit,
    sold: offer.sold,
    left: offer.left,
    sourceKey: offer.sourceKey,
    thankYouUrl: untrusted(offer.thankYouUrl),
    activatedAt: offer.activatedAt?.toISOString() ?? null,
    archivedAt: offer.archivedAt?.toISOString() ?? null,
    version: offer.version,
  };
}

/** What a project sells from its page (#38, #144), which members' Claude Code may read and never change. */
export function offerTools({ offers }: McpServices): AgentTool[] {
  return [
    defineTool({
      name: 'list_offers',
      title: 'List what the project sells',
      description:
        'Lists what the project sells from its page, such as tickets, merch or the finished ' +
        'thing, oldest first: each offer with its title, description, price in cents, and how ' +
        'many sold and are left of its limit (null without one). ' +
        'A draft is not on sale yet, an active offer is on the page for anyone with its link, ' +
        'and an archived one was taken off it. Buyers pay on the page, and each sale counts for ' +
        'the member whose link brought them, so to help your person sell, read their link with ' +
        'get_my_kit and what sold with get_money_summary. Read only: the owners write offers and ' +
        "put them on sale in the web app, and nobody's Claude Code can change one, sell or move " +
        'money. It never names a buyer.',
      input: z
        .object({ projectId: z.uuid().describe('The project, by its id from list_projects.') })
        .strict(),
      readOnly: true,
      async run({ actor }, { projectId }) {
        return { items: (await offers.list(actor, projectId)).map(offerSummary) };
      },
    }),
  ];
}
