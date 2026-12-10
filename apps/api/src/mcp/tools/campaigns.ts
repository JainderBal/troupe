import { z } from 'zod';
import { pledgesCloseAt } from '../../domain/campaigns.js';
import type { CampaignView } from '../../services/campaigns.js';
import { defineTool, type AgentTool, type McpServices } from '../registry.js';
import { untrusted } from '../untrusted.js';

/** The campaign as the tool shows it. The rewards' texts, which the owners wrote, come marked. */
function campaignSummary({ campaign, currency, totals, held, referrals }: CampaignView) {
  return {
    projectId: campaign.projectId,
    status: campaign.status,
    goalCents: campaign.goalCents,
    currency,
    deadline: campaign.deadline.toISOString(),
    pledgesCloseAt: pledgesCloseAt(campaign).toISOString(),
    backers: totals.backers,
    pledgedCents: totals.pledgedCents,
    collectedCents: totals.collected.pledgedCents,
    rewards: campaign.rewards.map((reward) => ({
      id: reward.id,
      title: untrusted(reward.title),
      description: untrusted(reward.description),
      minimumCents: reward.minimumCents,
      limit: reward.limit,
      backers: totals.byReward.get(reward.id)?.backers ?? 0,
      pledgedCents: totals.byReward.get(reward.id)?.pledgedCents ?? 0,
      held: held.get(reward.id) ?? 0,
    })),
    referrals: referrals.map(({ refCode, userId, backers, pledgedCents }) => ({
      refCode,
      userId,
      backers,
      pledgedCents,
    })),
    launchedAt: campaign.launchedAt?.toISOString() ?? null,
    collectUntil: campaign.collectUntil?.toISOString() ?? null,
    endedAt: campaign.endedAt?.toISOString() ?? null,
    version: campaign.version,
  };
}

/** The project's campaign (#97), which members' Claude Code may read and never change. */
export function campaignTools({ campaigns }: McpServices): AgentTool[] {
  return [
    defineTool({
      name: 'get_campaign',
      title: "Read the project's campaign",
      description:
        "Reads the project's all-or-nothing campaign: its goal, deadline and rewards, and what " +
        "backers pledged so far, in all, per reward and per member's link that brought them " +
        "(the member's user id, as get_project_context lists the members). Backers' cards are " +
        'charged only if pledges reach the goal by the deadline: then the status is collecting, ' +
        'and funded once collectedCents reaches the goal, or failed; cancelled when the owners ' +
        'cancelled it, or the project was cancelled and its backers refunded. Amounts are in ' +
        'cents. Read ' +
        "only: the owners draft and launch the campaign in the web app, and nobody's Claude " +
        "Code can change it, pledge or move money. It never shows a backer's email or card.",
      input: z
        .object({ projectId: z.uuid().describe('The project, by its id from list_projects.') })
        .strict(),
      readOnly: true,
      async run({ actor }, { projectId }) {
        return campaignSummary(await campaigns.get(actor, projectId));
      },
    }),
  ];
}
