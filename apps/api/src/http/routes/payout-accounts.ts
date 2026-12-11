import { createRoute, type OpenAPIHono, z } from '@hono/zod-openapi';
import {
  BANK_PAYOUT_STATUSES,
  BANK_PAYOUTS_SHOWN,
  type CurrencyAmount,
  PAYOUT_ACCOUNT_STATUSES,
  type PayoutAccount,
  type PayoutBalance,
} from '../../domain/payout-accounts.js';
import type { PayoutAccountService } from '../../services/payout-accounts.js';
import { actorOf } from '../middleware/authentication.js';
import { problemResponses } from '../schemas.js';
import type { AppEnv } from '../types.js';

const PayoutAccountSchema = z
  .object({
    country: z.string().openapi({
      example: 'CA',
      description: "Where you live, as its two-letter code. Stripe can't change it later.",
    }),
    status: z.enum(PAYOUT_ACCOUNT_STATUSES).openapi({
      description:
        "`onboarding` until you finish Stripe's pages; `restricted` while Stripe needs more " +
        'from you or is checking it; `enabled` once Troupe can send money to it; `disabled` ' +
        'when Stripe rejected it.',
    }),
    transfersActive: z.boolean().openapi({ description: 'Whether Troupe can send money to it.' }),
    payoutsEnabled: z
      .boolean()
      .openapi({ description: 'Whether Stripe pays out what it holds to your bank.' }),
    detailsSubmitted: z
      .boolean()
      .openapi({ description: "Whether you finished Stripe's onboarding." }),
    requirementsDue: z.array(z.string()).openapi({
      example: ['external_account'],
      description:
        "What Stripe still needs from you, by Stripe's names for it. You give it on Stripe's " +
        'pages, which the onboarding link opens: Troupe never sees your bank or identity details.',
    }),
    disabledReason: z.string().nullable().openapi({
      example: null,
      description: "Stripe's reason for disabling it, such as `rejected.other`.",
    }),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  })
  .openapi('PayoutAccount', {
    description:
      'Your Stripe connected account, which Troupe pays your cut through (#37). One per person.',
  });

const CreatePayoutAccountSchema = z
  .object({
    country: z.string().max(16).openapi({
      example: 'CA',
      description:
        "Where you live, as its two-letter code. Stripe can't change it later, so choose with care.",
    }),
  })
  .openapi('CreatePayoutAccount');

const AccountLinkSchema = z
  .object({
    url: z.url().openapi({ description: 'Open it at once: it works once.' }),
    expiresAt: z.iso.datetime().nullable().openapi({
      description: 'When it stops working, within minutes; null when Stripe does not say.',
    }),
  })
  .openapi('AccountLink');

const CurrencyAmountSchema = z
  .object({
    currency: z.string().openapi({ example: 'cad', description: 'Lowercase ISO 4217.' }),
    amountCents: z.number().int().openapi({
      example: 64_000,
      description: "In the currency's smallest unit. Below zero when the account owes Stripe.",
    }),
  })
  .openapi('CurrencyAmount');

const BankPayoutSchema = z
  .object({
    amountCents: z.number().int().openapi({ example: 64_000 }),
    currency: z.string().openapi({ example: 'cad' }),
    status: z.enum(BANK_PAYOUT_STATUSES).openapi({
      description:
        '`pending` until Stripe sends it, `in_transit` on its way to your bank, then `paid`; ' +
        '`failed` when your bank sent it back, or `canceled`.',
    }),
    arrivalDate: z.iso
      .datetime()
      .openapi({ description: 'When your bank should have it, or had it.' }),
    createdAt: z.iso.datetime(),
  })
  .openapi('BankPayout', {
    description:
      'A payout from your payout account to your bank, which Stripe makes on its own schedule ' +
      "(#149): not one of a project's payouts (#40).",
  });

const PayoutBalanceSchema = z
  .object({
    available: z.array(CurrencyAmountSchema).openapi({
      description: 'What Stripe can pay out to your bank now, one entry per currency.',
    }),
    pending: z.array(CurrencyAmountSchema).openapi({
      description: "What came in but isn't available yet, one entry per currency.",
    }),
    bankPayouts: z.array(BankPayoutSchema).openapi({
      description: `Your latest payouts to your bank, newest first: at most ${String(BANK_PAYOUTS_SHOWN)}.`,
    }),
  })
  .openapi('PayoutBalance', {
    description: 'What your payout account holds, as Stripe has it (#149).',
  });

const getPayoutAccount = createRoute({
  method: 'get',
  path: '/api/v1/me/payout-account',
  tags: ['Payouts'],
  summary: 'Your payout account',
  description: '404 `payout_account_not_found` until you set one up.',
  responses: {
    200: {
      description: 'Your payout account.',
      content: { 'application/json': { schema: PayoutAccountSchema } },
    },
    ...problemResponses(401, 403, 404, 429),
  },
});

const createPayoutAccount = createRoute({
  method: 'post',
  path: '/api/v1/me/payout-account',
  tags: ['Payouts'],
  summary: 'Set up your payout account',
  description:
    'Makes your Stripe connected account in the country you live in, to be paid through. Then ' +
    "finish it on Stripe's pages, through an onboarding link. Asked again, it answers 200 with " +
    'the account you have. 403 `email_unverified` until your email is verified: Stripe writes ' +
    "to it about your account. 422 `country_unsupported` where Stripe can't pay you from " +
    "Troupe's account; 409 `stripe_off` when payments are off; 502 when Stripe fails. Never for " +
    'an agent.',
  request: {
    body: {
      required: true,
      content: { 'application/json': { schema: CreatePayoutAccountSchema } },
    },
  },
  responses: {
    201: {
      description: 'Your new payout account.',
      content: { 'application/json': { schema: PayoutAccountSchema } },
    },
    200: {
      description: 'The payout account you had already.',
      content: { 'application/json': { schema: PayoutAccountSchema } },
    },
    ...problemResponses(400, 401, 403, 409, 422, 429, 502),
  },
});

const createOnboardingLink = createRoute({
  method: 'post',
  path: '/api/v1/me/payout-account/onboarding-link',
  tags: ['Payouts'],
  summary: "A link to Stripe's onboarding",
  description:
    "A fresh link to Stripe's pages, where you give what Stripe needs to pay you. It works once " +
    'and expires within minutes: ask for a new one each time. Stripe sends you back to the ' +
    "app's payout settings, with `?link=expired` when the link had expired. Never stored or " +
    'logged, and `Cache-Control: no-store`. 409 `payout_account_disabled` once Stripe disabled ' +
    'the account.',
  responses: {
    201: {
      description: 'The link.',
      headers: z.object({ 'Cache-Control': z.literal('no-store') }),
      content: { 'application/json': { schema: AccountLinkSchema } },
    },
    ...problemResponses(401, 403, 404, 409, 429, 502),
  },
});

const createDashboardLink = createRoute({
  method: 'post',
  path: '/api/v1/me/payout-account/dashboard-link',
  tags: ['Payouts'],
  summary: "A link to your account's dashboard on Stripe",
  description:
    'Signs you in to your Express dashboard on Stripe, where you see what you were paid and ' +
    'change your bank details. It works once and expires within minutes; an expired one sends ' +
    "you back to the app's payout settings with `?link=expired`. Once the account is enabled: " +
    '409 `payout_account_not_enabled` before. Never stored or logged, and ' +
    '`Cache-Control: no-store`.',
  responses: {
    201: {
      description: 'The link.',
      headers: z.object({ 'Cache-Control': z.literal('no-store') }),
      content: { 'application/json': { schema: AccountLinkSchema } },
    },
    ...problemResponses(401, 403, 404, 409, 429, 502),
  },
});

const getPayoutBalance = createRoute({
  method: 'get',
  path: '/api/v1/me/payout-account/balance',
  tags: ['Payouts'],
  summary: 'What your payout account holds',
  description:
    'Read from Stripe each time (#149): what your account holds, by currency, available to pay ' +
    'out to your bank and pending, and your latest payouts to your bank. Stripe sends what is ' +
    'available to your bank on its own schedule, which your dashboard on Stripe changes. Only ' +
    'you, in the web app (403 `agent_not_allowed`); 404 `payout_account_not_found` until you ' +
    'set one up. Never stored or logged, and `Cache-Control: no-store`.',
  responses: {
    200: {
      description: 'What it holds.',
      headers: z.object({ 'Cache-Control': z.literal('no-store') }),
      content: { 'application/json': { schema: PayoutBalanceSchema } },
    },
    ...problemResponses(401, 403, 404, 409, 429, 502),
  },
});

const refreshPayoutAccount = createRoute({
  method: 'post',
  path: '/api/v1/me/payout-account/refresh',
  tags: ['Payouts'],
  summary: 'Read your payout account from Stripe again',
  description:
    "Stripe tells Troupe when your account changes. If that hasn't come through yet, for " +
    'example right after onboarding, this reads it now.',
  responses: {
    200: {
      description: 'Your payout account, as Stripe has it.',
      content: { 'application/json': { schema: PayoutAccountSchema } },
    },
    ...problemResponses(401, 403, 404, 409, 429, 502),
  },
});

function toPayoutAccount(account: PayoutAccount): z.infer<typeof PayoutAccountSchema> {
  return {
    country: account.country,
    status: account.status,
    transfersActive: account.transfersActive,
    payoutsEnabled: account.payoutsEnabled,
    detailsSubmitted: account.detailsSubmitted,
    requirementsDue: [...account.requirementsDue],
    disabledReason: account.disabledReason,
    createdAt: account.createdAt.toISOString(),
    updatedAt: account.updatedAt.toISOString(),
  };
}

function toAmounts(amounts: readonly CurrencyAmount[]): z.infer<typeof CurrencyAmountSchema>[] {
  return amounts.map(({ currency, amountCents }) => ({ currency, amountCents }));
}

function toPayoutBalance(balance: PayoutBalance): z.infer<typeof PayoutBalanceSchema> {
  return {
    available: toAmounts(balance.available),
    pending: toAmounts(balance.pending),
    bankPayouts: balance.bankPayouts.map((payout) => ({
      amountCents: payout.amountCents,
      currency: payout.currency,
      status: payout.status,
      arrivalDate: payout.arrivalDate.toISOString(),
      createdAt: payout.createdAt.toISOString(),
    })),
  };
}

function toLink(link: {
  readonly url: string;
  readonly expiresAt: Date | null;
}): z.infer<typeof AccountLinkSchema> {
  return { url: link.url, expiresAt: link.expiresAt?.toISOString() ?? null };
}

export function registerPayoutAccountRoutes(
  app: OpenAPIHono<AppEnv>,
  payoutAccounts: PayoutAccountService,
): void {
  app.openapi(getPayoutAccount, async (c) => {
    return c.json(toPayoutAccount(await payoutAccounts.get(actorOf(c))), 200);
  });

  app.openapi(createPayoutAccount, async (c) => {
    const { account, created } = await payoutAccounts.create(actorOf(c), c.req.valid('json'));
    return created ? c.json(toPayoutAccount(account), 201) : c.json(toPayoutAccount(account), 200);
  });

  app.openapi(createOnboardingLink, async (c) => {
    const link = await payoutAccounts.onboardingLink(actorOf(c));
    // A link works once: never kept, by a cache or by idempotent replays.
    c.header('Cache-Control', 'no-store');
    return c.json(toLink(link), 201);
  });

  app.openapi(createDashboardLink, async (c) => {
    const link = await payoutAccounts.dashboardLink(actorOf(c));
    c.header('Cache-Control', 'no-store');
    return c.json(toLink(link), 201);
  });

  app.openapi(getPayoutBalance, async (c) => {
    const balance = await payoutAccounts.balance(actorOf(c));
    // Someone's money: never kept by a cache.
    c.header('Cache-Control', 'no-store');
    return c.json(toPayoutBalance(balance), 200);
  });

  app.openapi(refreshPayoutAccount, async (c) => {
    return c.json(toPayoutAccount(await payoutAccounts.refresh(actorOf(c))), 200);
  });
}
