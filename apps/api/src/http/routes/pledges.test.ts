import { describe, expect, it } from 'vitest';
import type { Actor } from '../../domain/users.js';
import {
  campaignInput,
  checkoutIdOf,
  launchCampaign,
  pledgeWithCard,
  readyToBack,
} from '../../testing/campaigns.js';
import { createTestApp } from '../../testing/http.js';
import { signedInAs } from '../../testing/identity.js';
import { addMember } from '../../testing/projects.js';
import type { Problem } from '../problem.js';
import type { HttpSettings } from '../types.js';

/** What every answer about a page or a pledge carries, whatever its status. */
const PAGE_HEADERS = {
  'x-robots-tag': 'noindex, nofollow',
  'referrer-policy': 'no-referrer',
  'cache-control': 'no-store',
};

function pageHeaders(response: Response): Record<string, string | null> {
  return Object.fromEntries(
    Object.keys(PAGE_HEADERS).map((name) => [name, response.headers.get(name)]),
  );
}

async function problemOf(response: Response): Promise<Problem> {
  expect(response.headers.get('content-type')).toBe('application/problem+json');
  return (await response.json()) as Problem;
}

/** Ada's project, with Grace in it, its page open and its campaign live. */
async function setup(settings: Partial<HttpSettings> = {}) {
  const testApp = createTestApp({ settings });
  const { app, identity, projects, clock } = testApp;
  const actor = async (name: string): Promise<Actor> => {
    const result = await identity.identity.authenticate(new Headers(signedInAs(name)));
    if (!result.ok) throw new Error(`could not sign ${name} in`);
    return result.actor;
  };
  const [ada, grace] = [await actor('ada'), await actor('grace')];
  const { project } = await projects.projects.create(ada, {
    title: 'Night Market',
    description: 'A short film shot across two channels.',
  });
  await addMember(projects, project.id, grace.userId);
  const token = await readyToBack(projects, project, ada, grace);
  const { campaign } = await launchCampaign(projects, ada, project.id, campaignInput(clock.now()));
  const graceCode = (await projects.membershipRepository.get(project.id, grace.userId))!.refCode;
  /** Signed out, from `address`. */
  const post = (path: string, body: unknown, address = '203.0.113.7') =>
    app.request(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': address },
      body: JSON.stringify(body),
    });
  return {
    ...testApp,
    ada,
    project,
    token,
    campaign,
    credits: campaign.rewards[0]!,
    graceCode,
    post,
    pledgesPath: `/api/v1/public/pages/${token}/pledges`,
  };
}

describe('pledge routes', () => {
  it("takes a pledge from anyone with the page's link, and answers with Stripe's Checkout, which nothing keeps", async () => {
    const { post, pledgesPath, projects, campaign, credits, graceCode, token, logger } =
      await setup();

    const response = await post(pledgesPath, {
      email: 'backer@example.com',
      amountCents: 3_000,
      rewardId: credits.id,
      ref: graceCode,
    });

    expect(response.status).toBe(201);
    expect(pageHeaders(response)).toEqual(PAGE_HEADERS);
    const { checkoutUrl } = (await response.json()) as { checkoutUrl: string };
    expect(checkoutUrl).toMatch(/^https:\/\/checkout\.stripe\.test\/c\/setup\//);
    expect(
      await projects.pledgeRepository.byCheckoutSession(checkoutIdOf(checkoutUrl)),
    ).toMatchObject({
      campaignId: campaign.id,
      status: 'pending',
      email: 'backer@example.com',
      amountCents: 3_000,
      rewardId: credits.id,
      refCode: graceCode,
    });
    const logged = JSON.stringify(logger.entries);
    expect(logged).not.toContain(token);
    expect(logged).not.toContain(checkoutUrl);
    expect(logged).toContain('/api/v1/public/pages/:token/pledges');
  });

  it("refuses a pledge the campaign doesn't take, an unknown page, and a pledge once pledging closed", async () => {
    const { post, pledgesPath, campaign, clock } = await setup();

    const invalid = await post(pledgesPath, { email: 'nobody', amountCents: 50 });
    expect(invalid.status).toBe(422);
    expect(await problemOf(invalid)).toMatchObject({
      code: 'pledge_invalid',
      errors: [
        expect.objectContaining({ path: 'email', code: 'email_invalid' }),
        expect.objectContaining({ path: 'amountCents', code: 'amount_invalid' }),
      ],
    });
    const pledge = { email: 'backer@example.com', amountCents: 500 };
    expect((await post(pledgesPath, { ...pledge, note: 'hi' })).status).toBe(400);
    const unknown = await post(`/api/v1/public/pages/${'x'.repeat(22)}/pledges`, pledge);
    expect(unknown.status).toBe(404);
    expect(pageHeaders(unknown)).toEqual(PAGE_HEADERS);

    // Pledging closes an hour before the deadline, the longest a Checkout lasts.
    clock.set(new Date(campaign.deadline.getTime() - 60 * 60_000 + 1));
    const closed = await post(pledgesPath, pledge);
    expect(closed.status).toBe(409);
    expect((await problemOf(closed)).code).toBe('pledges_closed');
  });

  it('lets a backer see and cancel their pledge through their own link, until the deadline', async () => {
    const { post, projects, token, credits, campaign, clock, logger } = await setup();
    const backer = { email: 'backer@example.com', amountCents: 3_000, rewardId: credits.id };
    const { token: link } = await pledgeWithCard(projects, projects.payments!, token, backer);
    const { token: kept } = await pledgeWithCard(projects, projects.payments!, token, backer);

    const preview = await post('/api/v1/public/pledges/preview', { token: link });

    expect(preview.status).toBe(200);
    expect(pageHeaders(preview)).toEqual(PAGE_HEADERS);
    const shown = (await preview.json()) as Record<string, unknown>;
    expect(shown).toEqual({
      projectTitle: 'Night Market',
      status: 'active',
      amountCents: 3_000,
      currency: 'usd',
      reward: { title: 'Your name in the credits', description: null },
      deadline: campaign.deadline.toISOString(),
      activatedAt: clock.now().toISOString(),
      cancelledAt: null,
      cancellable: true,
    });

    clock.advance({ days: 1 });
    const cancelled = await post('/api/v1/public/pledges/cancel', { token: link });
    expect(cancelled.status).toBe(200);
    const after = {
      ...shown,
      status: 'cancelled',
      cancelledAt: clock.now().toISOString(),
      cancellable: false,
    };
    expect(await cancelled.json()).toEqual(after);
    // Again, it is cancelled already.
    expect(await (await post('/api/v1/public/pledges/cancel', { token: link })).json()).toEqual(
      after,
    );

    clock.set(campaign.deadline);
    const locked = await post('/api/v1/public/pledges/cancel', { token: kept });
    expect(locked.status).toBe(409);
    expect((await problemOf(locked)).code).toBe('pledge_locked');

    const unknown = await post('/api/v1/public/pledges/preview', { token: 'a'.repeat(43) });
    expect(unknown.status).toBe(404);
    expect(pageHeaders(unknown)).toEqual(PAGE_HEADERS);
    expect((await problemOf(unknown)).code).toBe('pledge_not_found');
    expect((await post('/api/v1/public/pledges/cancel', { token: 'short' })).status).toBe(400);
    expect(JSON.stringify(logger.entries)).not.toContain(link);
  });

  it("limits how many pledges one address opens, with the page's headers on the 429", async () => {
    const { app, post, pledgesPath, token } = await setup({
      pledgeRateLimit: { limit: 2, windowMs: 60 * 60_000 },
    });
    const pledge = { email: 'backer@example.com', amountCents: 500 };

    expect((await post(pledgesPath, pledge)).status).toBe(201);
    // A refused pledge counts too.
    expect((await post(pledgesPath, { ...pledge, amountCents: 1 })).status).toBe(422);
    const limited = await post(pledgesPath, pledge);

    expect(limited.status).toBe(429);
    expect(pageHeaders(limited)).toEqual(PAGE_HEADERS);
    expect(limited.headers.get('retry-after')).not.toBeNull();
    expect((await problemOf(limited)).code).toBe('rate_limited');
    // Another address has its own count, and reading the page is no pledge.
    expect((await post(pledgesPath, pledge, '198.51.100.9')).status).toBe(201);
    const page = await app.request(`/api/v1/public/pages/${token}`, {
      headers: { 'X-Forwarded-For': '203.0.113.7' },
    });
    expect(page.status).toBe(200);
  });

  it("shows the live campaign on the project's page, with each reward's places left", async () => {
    const { app, post, pledgesPath, token, campaign, credits } = await setup();
    await post(pledgesPath, {
      email: 'backer@example.com',
      amountCents: 2_500,
      rewardId: credits.id,
    });

    const page = (await (
      await app.request(`/api/v1/public/pages/${token}`, {
        headers: { 'X-Forwarded-For': '203.0.113.7' },
      })
    ).json()) as { campaign: unknown };

    expect(page.campaign).toEqual({
      status: 'live',
      goalCents: 100_000,
      currency: 'usd',
      pledgedCents: 0,
      backers: 0,
      deadline: campaign.deadline.toISOString(),
      pledgesCloseAt: new Date(campaign.deadline.getTime() - 60 * 60_000).toISOString(),
      rewards: [
        {
          id: credits.id,
          title: 'Your name in the credits',
          description: null,
          minimumCents: 2_500,
          limit: 2,
          // The pledge whose Checkout is open holds a place.
          left: 1,
        },
      ],
    });
  });
});
