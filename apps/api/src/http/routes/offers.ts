import { createRoute, type OpenAPIHono, z } from '@hono/zod-openapi';
import type { MiddlewareHandler } from 'hono';
import { SUPPORTED_CURRENCIES } from '../../domain/money.js';
import {
  MAX_OFFER_DESCRIPTION_LENGTH,
  MAX_OFFER_LIMIT,
  MAX_OFFER_TITLE_LENGTH,
  MAX_OFFERS,
  OFFER_STATUSES,
  type OfferView,
} from '../../domain/offers.js';
import { MAX_PURCHASE_QUANTITY } from '../../domain/purchases.js';
import type { OfferService } from '../../services/offers.js';
import { actorOf } from '../middleware/authentication.js';
import { PUBLIC } from '../openapi.js';
import { problemResponses } from '../schemas.js';
import type { AppEnv } from '../types.js';
import {
  ETagHeaderSchema,
  IfMatchHeaderSchema,
  setETag,
  versionFromIfMatch,
} from '../versioning.js';
import { PageParamsSchema, PUBLIC_PAGES_PATH } from './public-pages.js';

const title = z.string().openapi({
  description: `One line, up to ${String(MAX_OFFER_TITLE_LENGTH)} characters.`,
  example: 'The editing course',
});
const description = z
  .string()
  .nullable()
  .openapi({
    description: `Up to ${MAX_OFFER_DESCRIPTION_LENGTH.toLocaleString('en-US')} characters; empty or null for none.`,
  });
const priceCents = z.number().int().openapi({
  description: "What a buyer pays, in cents of the terms' currency: from $1 to $10,000.",
  example: 4900,
});
const thankYouUrl = z
  .string()
  .nullable()
  .openapi({
    description:
      'Where buyers land once they have paid, such as the course itself: an https link. Null ' +
      'or empty sends them back to the project page.',
    example: 'https://example.com/course/welcome',
  });
const sourceKey = z
  .string()
  .nullable()
  .openapi({
    description:
      "The key of the agreement's source that sales count under, one paid through Troupe. " +
      'Leave it null when the agreement has one such source: going on sale takes it.',
  });
const limit = z
  .number()
  .int()
  .nullable()
  .openapi({
    description:
      'How many can sell in all, such as the seats at a dinner or the copies printed: from 1 to ' +
      `${MAX_OFFER_LIMIT.toLocaleString('en-US')}. Null for no limit. It can go below what ` +
      'sold, which leaves nothing to buy.',
    example: 40,
  });

const OfferSchema = z
  .object({
    id: z.uuid(),
    projectId: z.uuid(),
    status: z.enum(OFFER_STATUSES).openapi({
      description: '`draft` until it goes on sale (`active`), `archived` once off the page.',
    }),
    title: z.string(),
    description: z.string().nullable(),
    priceCents: z.number().int(),
    currency: z
      .enum(SUPPORTED_CURRENCIES)
      .nullable()
      .openapi({
        description:
          "The agreement's currency, fixed when it first went on sale; null for a draft that " +
          'never has. A draft is priced in the currency of the terms in force.',
      }),
    thankYouUrl: z.string().nullable(),
    sourceKey: z.string().nullable(),
    limit: z.number().int().nullable().openapi({
      description: 'How many can sell in all; null for no limit.',
    }),
    sold: z.number().int().openapi({
      description: 'How many were paid for, in all. A refund gives none back.',
    }),
    left: z
      .number()
      .int()
      .nullable()
      .openapi({
        description:
          "How many are left to buy: the limit, less what sold and what buyers' open Checkouts " +
          'hold. Null without a limit.',
      }),
    activatedAt: z.iso.datetime().nullable().openapi({
      description: 'When it last went on sale; null for a draft that never has.',
    }),
    archivedAt: z.iso.datetime().nullable().openapi({
      description: 'When it was taken off the page; null unless it is archived.',
    }),
    createdBy: z.uuid(),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
    version: z.number().int().openapi({
      description: 'Also sent as the ETag: send it back in If-Match to change it.',
    }),
  })
  .openapi('Offer', {
    description:
      'Something a project sells from its page (#38, #144): a ticket, a product, the finished ' +
      'thing. Each sale is income of its source, credited to the member whose link brought the ' +
      'buyer, and split at the next payout. If the project is cancelled, every sale is given ' +
      "back, less Stripe's fee. Buyers' details stay with the income, for owners.",
  });

const OfferListSchema = z
  .object({ items: z.array(OfferSchema) })
  .openapi('OfferList', { description: 'Oldest first, archived ones included.' });

const NewOfferSchema = z
  .strictObject({
    title,
    description: description.optional(),
    priceCents,
    thankYouUrl: thankYouUrl.optional(),
    sourceKey: sourceKey.optional(),
    limit: limit.optional(),
  })
  .openapi('NewOffer');

const OfferChangesSchema = z
  .strictObject({
    title: title.optional(),
    description: description.optional(),
    priceCents: priceCents.optional(),
    thankYouUrl: thankYouUrl.optional(),
    sourceKey: sourceKey.optional(),
    limit: limit.optional(),
  })
  .refine((changes) => Object.keys(changes).length > 0, {
    message: 'Send at least one field to change.',
  })
  .openapi('OfferChanges', { description: 'Fields left out stay as they are.' });

const PurchaseSchema = z
  .strictObject({
    offerId: z.uuid().openapi({ description: 'An offer on sale on the page.' }),
    quantity: z
      .number()
      .int()
      .optional()
      .openapi({
        description: `How many to buy, from 1 to ${String(MAX_PURCHASE_QUANTITY)}; 1 when left out.`,
        example: 2,
      }),
    ref: z
      .string()
      .nullable()
      .optional()
      .openapi({
        description:
          "The ref code from the page's link (#52): the member it is credited to. One that isn't " +
          "a member's counts as nobody's.",
      }),
  })
  .openapi('Purchase');

const PurchaseCheckoutSchema = z
  .object({
    checkoutUrl: z.url().openapi({
      description:
        "Stripe's Checkout, where the buyer gives an email and pays. Open it at once: it " +
        'expires within the hour, and is never shown again.',
    }),
  })
  .openapi('PurchaseCheckout');

const ProjectParamsSchema = z.object({
  projectId: z.uuid().openapi({ param: { name: 'projectId', in: 'path' } }),
});
const OfferParamsSchema = ProjectParamsSchema.extend({
  offerId: z.uuid().openapi({ param: { name: 'offerId', in: 'path' } }),
});

function offerResponse(text: string) {
  return {
    description: text,
    headers: ETagHeaderSchema,
    content: { 'application/json': { schema: OfferSchema } },
  };
}

const PATH = '/api/v1/projects/{projectId}/offers';

const listOffers = createRoute({
  method: 'get',
  path: PATH,
  tags: ['Sales'],
  summary: 'List the offers',
  description:
    'Everyone who works in the project reads its offers, oldest first, archived ones included, ' +
    'each with how many sold and how many are left. Members still joining get 403. What the ' +
    'sales brought in is income (`GET …/income?kind=sale`).',
  request: { params: ProjectParamsSchema },
  responses: {
    200: {
      description: 'The offers.',
      content: { 'application/json': { schema: OfferListSchema } },
    },
    ...problemResponses(400, 401, 403, 404, 429, 502),
  },
});

const getOffer = createRoute({
  method: 'get',
  path: `${PATH}/{offerId}`,
  tags: ['Sales'],
  summary: 'Read an offer',
  description: 'Everyone who works in the project. Its version comes as the ETag.',
  request: { params: OfferParamsSchema },
  responses: {
    200: offerResponse('The offer.'),
    ...problemResponses(400, 401, 403, 404, 429, 502),
  },
});

const createOffer = createRoute({
  method: 'post',
  path: PATH,
  tags: ['Sales'],
  summary: 'Write an offer',
  description:
    'Owners only, in the web app. It starts as a draft, which goes on sale once an owner puts ' +
    'it there, before the project is done or after. Every rule broken is reported at once (422 ' +
    `\`offer_invalid\`). A project has at most ${String(MAX_OFFERS)} offers, archived ones ` +
    'included (409 `too_many_offers`), and a cancelled one takes none (409 ' +
    '`project_cancelled`). Send an Idempotency-Key so a retry does not add it twice.',
  request: {
    params: ProjectParamsSchema,
    body: { required: true, content: { 'application/json': { schema: NewOfferSchema } } },
  },
  responses: {
    201: offerResponse('The draft.'),
    ...problemResponses(400, 401, 403, 404, 409, 422, 429, 502),
  },
});

const updateOffer = createRoute({
  method: 'patch',
  path: `${PATH}/{offerId}`,
  tags: ['Sales'],
  summary: 'Change an offer',
  description:
    'Owners only, in the web app, as of the version in If-Match. Its words, price, landing link ' +
    'and limit change at any time, on sale too: new Checkouts take them, and a new price is a ' +
    'new price in Stripe. Its source changes only while it is off sale (409 `offer_on_sale`). ' +
    'Every rule broken is reported at once (422 `offer_invalid`).',
  request: {
    params: OfferParamsSchema,
    headers: IfMatchHeaderSchema,
    body: { required: true, content: { 'application/json': { schema: OfferChangesSchema } } },
  },
  responses: {
    200: offerResponse('The offer.'),
    ...problemResponses(400, 401, 403, 404, 409, 412, 422, 429, 502),
  },
});

const activateOffer = createRoute({
  method: 'post',
  path: `${PATH}/{offerId}/activate`,
  tags: ['Sales'],
  summary: 'Put an offer on sale',
  description:
    'Owners only, in the web app, as of the version in If-Match: a draft, or an archived offer ' +
    'again, any time before the project is cancelled (409 `project_cancelled`). It takes an ' +
    'agreement that lists a source paid through Troupe (409 `sales_not_agreed`, or ' +
    "`sales_source_unclear` when several are and the offer names none), and the agreement's " +
    'currency: an offer that sold in another one before refuses (409 `currency_changed`), and ' +
    'so does a terms proposal still open that would change the currency or stop paying the ' +
    "offer's source through Troupe (409 `open_terms_conflict`). While it is on sale, new terms " +
    'keep both (422 `currency_locked` or `source_locked`). Troupe then makes its product and ' +
    'price in Stripe. Without a Stripe key, 409 `stripe_off`.',
  request: { params: OfferParamsSchema, headers: IfMatchHeaderSchema },
  responses: {
    200: offerResponse('The offer, on sale.'),
    ...problemResponses(400, 401, 403, 404, 409, 412, 429, 502),
  },
});

const archiveOffer = createRoute({
  method: 'post',
  path: `${PATH}/{offerId}/archive`,
  tags: ['Sales'],
  summary: 'Take an offer off the page',
  description:
    'Owners only, in the web app, as of the version in If-Match. No new Checkout opens for it ' +
    '(404 `offer_not_found` to buyers); one a buyer opened before still takes their payment ' +
    'within the hour it stays open. It can go on sale again. An archived offer is 409 ' +
    '`offer_archived`.',
  request: { params: OfferParamsSchema, headers: IfMatchHeaderSchema },
  responses: {
    200: offerResponse('The offer, archived.'),
    ...problemResponses(400, 401, 403, 404, 409, 412, 429, 502),
  },
});

const buyOffer = createRoute({
  method: 'post',
  path: `${PUBLIC_PAGES_PATH}/{token}/checkout`,
  tags: ['Sales'],
  summary: 'Buy an offer',
  description:
    "For anyone with the page's link, no sign-in needed. It answers with Stripe's Checkout, " +
    'where the buyer gives an email and pays for `quantity` of the offer at its price: Troupe ' +
    'never sees the card. An offer that is not on sale on the page is 404 `offer_not_found`; a ' +
    'link that opens no page, `page_not_found`. A quantity that is not from 1 to ' +
    `${String(MAX_PURCHASE_QUANTITY)} is 422 \`purchase_invalid\`. When fewer are left under ` +
    "the offer's limit, it is 409 `sold_out`, its `details.left` saying how many: a Checkout holds " +
    'what it sells until it is paid, or until a while after it expires. The sale is credited to ' +
    'the member whose ref code the link carried. Each address can buy a few times an hour.',
  security: PUBLIC,
  request: {
    params: PageParamsSchema,
    body: { required: true, content: { 'application/json': { schema: PurchaseSchema } } },
  },
  responses: {
    201: {
      description: 'Where to send the buyer.',
      content: { 'application/json': { schema: PurchaseCheckoutSchema } },
    },
    ...problemResponses(400, 404, 409, 422, 429, 502),
  },
});

function iso(at: Date | null): string | null {
  return at?.toISOString() ?? null;
}

function toOffer(offer: OfferView): z.infer<typeof OfferSchema> {
  return {
    id: offer.id,
    projectId: offer.projectId,
    status: offer.status,
    title: offer.title,
    description: offer.description,
    priceCents: offer.priceCents,
    currency: offer.currency,
    thankYouUrl: offer.thankYouUrl,
    sourceKey: offer.sourceKey,
    limit: offer.limit,
    sold: offer.sold,
    left: offer.left,
    activatedAt: iso(offer.activatedAt),
    archivedAt: iso(offer.archivedAt),
    createdBy: offer.createdBy,
    createdAt: offer.createdAt.toISOString(),
    updatedAt: offer.updatedAt.toISOString(),
    version: offer.version,
  };
}

/**
 * What a project sells from its page (#38, #144): its offers, for the people in it, and buying
 * one from the project page.
 *
 * @param purchaseLimit counts purchases per address, on top of the page's own limit
 */
export function registerOfferRoutes(
  app: OpenAPIHono<AppEnv>,
  offers: OfferService,
  purchaseLimit: MiddlewareHandler<AppEnv>,
): void {
  // Buying goes through the page's own path, which has its headers and limit already.
  app.use(`${PUBLIC_PAGES_PATH}/:token/checkout`, purchaseLimit);

  app.openapi(listOffers, async (c) => {
    const items = await offers.list(actorOf(c), c.req.valid('param').projectId);
    return c.json({ items: items.map(toOffer) }, 200);
  });

  app.openapi(getOffer, async (c) => {
    const { projectId, offerId } = c.req.valid('param');
    const offer = await offers.get(actorOf(c), projectId, offerId);
    setETag(c, offer.version);
    return c.json(toOffer(offer), 200);
  });

  app.openapi(createOffer, async (c) => {
    const { projectId } = c.req.valid('param');
    const offer = await offers.create(actorOf(c), projectId, c.req.valid('json'));
    setETag(c, offer.version);
    return c.json(toOffer(offer), 201);
  });

  app.openapi(updateOffer, async (c) => {
    const { projectId, offerId } = c.req.valid('param');
    const version = versionFromIfMatch(c.req.valid('header')['if-match']);
    const offer = await offers.update(actorOf(c), projectId, offerId, c.req.valid('json'), version);
    setETag(c, offer.version);
    return c.json(toOffer(offer), 200);
  });

  app.openapi(activateOffer, async (c) => {
    const { projectId, offerId } = c.req.valid('param');
    const version = versionFromIfMatch(c.req.valid('header')['if-match']);
    const offer = await offers.activate(actorOf(c), projectId, offerId, version);
    setETag(c, offer.version);
    return c.json(toOffer(offer), 200);
  });

  app.openapi(archiveOffer, async (c) => {
    const { projectId, offerId } = c.req.valid('param');
    const version = versionFromIfMatch(c.req.valid('header')['if-match']);
    const offer = await offers.archive(actorOf(c), projectId, offerId, version);
    setETag(c, offer.version);
    return c.json(toOffer(offer), 200);
  });

  app.openapi(buyOffer, async (c) => {
    const { token } = c.req.valid('param');
    const { checkoutUrl } = await offers.buy(token, c.req.valid('json'));
    // The Checkout is the buyer's alone: never kept, by a cache or by idempotent replays.
    c.header('Cache-Control', 'no-store');
    return c.json({ checkoutUrl }, 201);
  });
}
