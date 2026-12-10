import { createRoute, type OpenAPIHono, z } from '@hono/zod-openapi';
import {
  CAMPAIGN_STATUSES,
  MAX_REWARDS,
  type PledgeTally,
  pledgesCloseAt,
} from '../../domain/campaigns.js';
import { SUPPORTED_CURRENCIES } from '../../domain/money.js';
import type { CampaignService, CampaignView } from '../../services/campaigns.js';
import { actorOf } from '../middleware/authentication.js';
import { problemResponses } from '../schemas.js';
import type { AppEnv } from '../types.js';
import {
  ETagHeaderSchema,
  IfMatchHeaderSchema,
  setETag,
  versionFromIfMatch,
} from '../versioning.js';

const CurrencySchema = z.enum(SUPPORTED_CURRENCIES).openapi({ example: 'usd' });

const RewardInputSchema = z
  .strictObject({
    id: z.uuid().optional().openapi({
      description: "One of the draft's rewards, to keep it; leave it out for a new one.",
    }),
    title: z.string().openapi({ example: 'Your name in the credits' }),
    description: z.string().nullable().optional(),
    minimumCents: z.number().int().openapi({
      description: 'The least a pledge for it takes, in cents: from $1 to $10,000.',
      example: 2500,
    }),
    limit: z.number().int().nullable().optional().openapi({
      description: 'How many backers it takes at most; leave it out for no limit.',
    }),
  })
  .openapi('RewardInput');

const CampaignInputSchema = z
  .strictObject({
    goalCents: z.number().int().openapi({
      description: 'What pledges must reach by the deadline for any card to be charged.',
      example: 500_000,
    }),
    deadline: z.iso.datetime().openapi({
      description:
        'When the campaign ends: at least a day after it launches, and at most 60 days after.',
      example: '2027-01-15T18:00:00Z',
    }),
    sourceKey: z
      .string()
      .nullable()
      .optional()
      .openapi({
        description:
          "The key of the agreement's source that backing is, paid through Troupe. Leave it out " +
          'when the agreement has one such source: the launch takes it.',
      }),
    rewards: z.array(RewardInputSchema).openapi({
      description: `Every reward, in order, up to ${String(MAX_REWARDS)}: one left out is gone.`,
    }),
  })
  .openapi('CampaignInput');

const tally = {
  backers: z.number().int().openapi({
    description: 'Pledges that stand: active ones, and once charging began, those not given up.',
  }),
  pledgedCents: z.number().int().openapi({ description: 'What they add up to.' }),
};

const RewardSchema = z
  .object({
    id: z.uuid(),
    title: z.string(),
    description: z.string().nullable(),
    minimumCents: z.number().int(),
    limit: z.number().int().nullable().openapi({ description: 'Null for no limit.' }),
    ...tally,
    held: z
      .number()
      .int()
      .openapi({
        description:
          'Pledges that hold it now, against its limit: active ones, and ones whose Checkout is ' +
          'still open.',
      }),
  })
  .openapi('Reward');

const ReferralSchema = z
  .object({
    refCode: z.string().nullable().openapi({
      description: "The referral code that brought them; null for pledges no member's link did.",
    }),
    userId: z.uuid().nullable().openapi({
      description: 'The member who holds the code now; null for none.',
    }),
    ...tally,
  })
  .openapi('CampaignReferral', { description: "The pledges one member's link brought." });

const CampaignSchema = z
  .object({
    id: z.uuid(),
    projectId: z.uuid(),
    status: z.enum(CAMPAIGN_STATUSES).openapi({
      description:
        '`draft` while the owners write it; `live` once launched. At the deadline it `failed` ' +
        'under its goal, and is `collecting` at or over it, while each card is charged; `funded` ' +
        'once what it collected reaches the goal, or `failed` if that never happens within the ' +
        'week backers have to pay a failed charge. `cancelled` when owners cancelled it while live, ' +
        'or with the project after it collected (#99), when every backer who paid is refunded.',
    }),
    goalCents: z.number().int(),
    currency: CurrencySchema.nullable().openapi({
      description:
        "What pledges are in: the campaign's once live; while a draft, the agreement's, or null " +
        'without one.',
    }),
    deadline: z.iso.datetime(),
    pledgesCloseAt: z.iso.datetime().openapi({
      description: 'When new pledges stop: an hour before the deadline.',
    }),
    sourceKey: z.string().nullable().openapi({
      description: "The agreement's source that backing is; set at launch when the draft has none.",
    }),
    rewards: z.array(RewardSchema),
    ...tally,
    collectedCents: z.number().int().openapi({
      description: 'What charging pledges brought in so far: the paid ones (#98).',
    }),
    referrals: z.array(ReferralSchema).openapi({
      description:
        'Who brought the pledges, most money first. A link that brought none is not here.',
    }),
    launchedAt: z.iso.datetime().nullable(),
    launchedBy: z.uuid().nullable(),
    collectUntil: z.iso
      .datetime()
      .nullable()
      .openapi({
        description:
          'Until when backers whose charge failed can still pay: a week after the deadline, once ' +
          'charging began; null before.',
      }),
    endedAt: z.iso.datetime().nullable().openapi({
      description: 'When it was funded, failed or cancelled.',
    }),
    endedBy: z
      .uuid()
      .nullable()
      .openapi({
        description:
          'Who cancelled it: an owner while it was live, or the last member to approve cancelling ' +
          'the project (#99). Null when Troupe ended it, the 90-day rule included.',
      }),
    settledAt: z.iso
      .datetime()
      .nullable()
      .openapi({
        description:
          'When it settled: once the week to pay was over, with unpaid pledges dropped and the ' +
          'ending final; or, after its project was cancelled (#99), with every pledge let go or ' +
          'its refund under way. Null again when a project is cancelled, until Troupe settles ' +
          'its campaign, within minutes.',
      }),
    createdBy: z.uuid(),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
    version: z.number().int().openapi({
      description: 'Also sent as the ETag: send it back in If-Match to change or launch it.',
      example: 1,
    }),
  })
  .openapi('Campaign', {
    description:
      "The project's campaign (#97): all or nothing, so backers' cards are charged only if " +
      "pledges reach the goal by the deadline. Never a backer's email or card.",
  });

const ProjectParamsSchema = z.object({
  projectId: z.uuid().openapi({ param: { name: 'projectId', in: 'path' } }),
});

const PATH = '/api/v1/projects/{projectId}/campaign';

const campaignResponse = (description: string) => ({
  description,
  headers: ETagHeaderSchema,
  content: { 'application/json': { schema: CampaignSchema } },
});

const inputBody = {
  required: true,
  content: { 'application/json': { schema: CampaignInputSchema } },
};

const getCampaign = createRoute({
  method: 'get',
  path: PATH,
  tags: ['Backing'],
  summary: "The project's campaign",
  description:
    'Its goal, deadline and rewards, and what its pledges add up to: in all, per reward, and per ' +
    "member's link that brought them. Everyone who works in the project reads it, through " +
    'Claude Code too; those still joining it don’t. 404 `campaign_not_found` while it has none.',
  request: { params: ProjectParamsSchema },
  responses: {
    200: campaignResponse('The campaign.'),
    ...problemResponses(400, 401, 403, 404, 429, 502),
  },
});

const createCampaign = createRoute({
  method: 'post',
  path: PATH,
  tags: ['Backing'],
  summary: 'Draft the campaign',
  description:
    'Owners only, in the web app. A project has one campaign: 409 `campaign_exists` once it has ' +
    'it. Every rule broken is reported at once (422 `campaign_invalid`).',
  request: { params: ProjectParamsSchema, body: inputBody },
  responses: {
    201: campaignResponse('The draft.'),
    ...problemResponses(400, 401, 403, 404, 409, 422, 429, 502),
  },
});

const updateCampaign = createRoute({
  method: 'put',
  path: PATH,
  tags: ['Backing'],
  summary: "Change the campaign's draft",
  description:
    'Owners only, in the web app, as of the version in If-Match, until it launches (409 ' +
    '`campaign_live`). A reward left out is gone. Every rule broken is reported at once (422 ' +
    '`campaign_invalid`). The same draft again changes nothing.',
  request: { params: ProjectParamsSchema, headers: IfMatchHeaderSchema, body: inputBody },
  responses: {
    200: campaignResponse('The draft.'),
    ...problemResponses(400, 401, 403, 404, 409, 412, 422, 429, 502),
  },
});

const launchCampaign = createRoute({
  method: 'post',
  path: `${PATH}/launch`,
  tags: ['Backing'],
  summary: 'Launch the campaign',
  description:
    'Owners only, in the web app, as of the version in If-Match. From then on backers can ' +
    'pledge, and its goal, deadline and rewards stay as they are. It takes an active project ' +
    'whose agreement says backing is paid through Troupe (409 `backing_not_agreed`, or ' +
    '`backing_source_unclear` when several sources are and the draft names none), a release ' +
    'date in the agreement (`release_date_missing`: backers are refunded if the project has not ' +
    'shipped 90 days after it), a deadline from a day to 60 days away (`deadline_too_soon`, ' +
    '`deadline_too_late`), and no open terms that would change the currency or that source, or ' +
    'drop the release date (`open_terms_conflict`). Without a Stripe key, 409 `stripe_off`.',
  request: { params: ProjectParamsSchema, headers: IfMatchHeaderSchema },
  responses: {
    200: campaignResponse('The live campaign.'),
    ...problemResponses(400, 401, 403, 404, 409, 412, 429, 502),
  },
});

const cancelCampaign = createRoute({
  method: 'post',
  path: `${PATH}/cancel`,
  tags: ['Backing'],
  summary: 'Cancel the campaign',
  description:
    'Owners only, in the web app, as of the version in If-Match, while it is live and before ' +
    'its deadline (409 `campaign_not_live`). Nothing is charged: every pledge is released, its ' +
    'card taken off in Stripe, and its backer emailed.',
  request: { params: ProjectParamsSchema, headers: IfMatchHeaderSchema },
  responses: {
    200: campaignResponse('The cancelled campaign.'),
    ...problemResponses(400, 401, 403, 404, 409, 412, 429, 502),
  },
});

function iso(at: Date | null): string | null {
  return at?.toISOString() ?? null;
}

function toCampaign(view: CampaignView): z.infer<typeof CampaignSchema> {
  const { campaign, currency, totals, held, referrals } = view;
  const none: PledgeTally = { backers: 0, pledgedCents: 0 };
  return {
    id: campaign.id,
    projectId: campaign.projectId,
    status: campaign.status,
    goalCents: campaign.goalCents,
    currency,
    deadline: campaign.deadline.toISOString(),
    pledgesCloseAt: pledgesCloseAt(campaign).toISOString(),
    sourceKey: campaign.sourceKey,
    rewards: campaign.rewards.map((reward) => ({
      ...reward,
      ...(totals.byReward.get(reward.id) ?? none),
      held: held.get(reward.id) ?? 0,
    })),
    backers: totals.backers,
    pledgedCents: totals.pledgedCents,
    collectedCents: totals.collected.pledgedCents,
    referrals: referrals.map(({ refCode, userId, backers, pledgedCents }) => ({
      refCode,
      userId,
      backers,
      pledgedCents,
    })),
    launchedAt: iso(campaign.launchedAt),
    launchedBy: campaign.launchedBy,
    collectUntil: iso(campaign.collectUntil),
    endedAt: iso(campaign.endedAt),
    endedBy: campaign.endedBy,
    settledAt: iso(campaign.settledAt),
    createdBy: campaign.createdBy,
    createdAt: campaign.createdAt.toISOString(),
    updatedAt: campaign.updatedAt.toISOString(),
    version: campaign.version,
  };
}

type CampaignBody = z.infer<typeof CampaignInputSchema>;

function inputOf({ deadline, ...rest }: CampaignBody) {
  return { ...rest, deadline: new Date(deadline) };
}

/** The project's all-or-nothing campaign (#97, #98), for the people in it. */
export function registerCampaignRoutes(app: OpenAPIHono<AppEnv>, campaigns: CampaignService): void {
  app.openapi(getCampaign, async (c) => {
    const view = await campaigns.get(actorOf(c), c.req.valid('param').projectId);
    setETag(c, view.campaign.version);
    return c.json(toCampaign(view), 200);
  });

  app.openapi(createCampaign, async (c) => {
    const { projectId } = c.req.valid('param');
    const { view } = await campaigns.save(
      actorOf(c),
      projectId,
      inputOf(c.req.valid('json')),
      null,
    );
    setETag(c, view.campaign.version);
    return c.json(toCampaign(view), 201);
  });

  app.openapi(updateCampaign, async (c) => {
    const { projectId } = c.req.valid('param');
    const version = versionFromIfMatch(c.req.valid('header')['if-match']);
    const { view } = await campaigns.save(
      actorOf(c),
      projectId,
      inputOf(c.req.valid('json')),
      version,
    );
    setETag(c, view.campaign.version);
    return c.json(toCampaign(view), 200);
  });

  app.openapi(launchCampaign, async (c) => {
    const { projectId } = c.req.valid('param');
    const version = versionFromIfMatch(c.req.valid('header')['if-match']);
    const view = await campaigns.launch(actorOf(c), projectId, version);
    setETag(c, view.campaign.version);
    return c.json(toCampaign(view), 200);
  });

  app.openapi(cancelCampaign, async (c) => {
    const { projectId } = c.req.valid('param');
    const version = versionFromIfMatch(c.req.valid('header')['if-match']);
    const view = await campaigns.cancel(actorOf(c), projectId, version);
    setETag(c, view.campaign.version);
    return c.json(toCampaign(view), 200);
  });
}
