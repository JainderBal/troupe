import { describe, expect, it } from 'vitest';
import type { Actor } from '../../domain/users.js';
import { checkoutIdOf, pageTokenOf } from '../../testing/campaigns.js';
import { createTestApp } from '../../testing/http.js';
import { signedInAs } from '../../testing/identity.js';
import { addMember } from '../../testing/projects.js';
import type { Problem } from '../problem.js';
import type { HttpSettings } from '../types.js';

/** What every answer about a page carries, whatever its status. */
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

async function problemOf(response: Response, status: number): Promise<Problem> {
  expect(response.status).toBe(status);
  expect(response.headers.get('content-type')).toBe('application/problem+json');
  return (await response.json()) as Problem;
}

interface OfferJson {
  readonly id: string;
  readonly status: string;
  readonly version: number;
  readonly [field: string]: unknown;
}

/**
 * Ada's project, with Grace in it, whose terms take course sales through Troupe. It is active,
 * with its page open.
 */
async function setup(settings: Partial<HttpSettings> = {}) {
  const testApp = createTestApp({ settings });
  const { app, identity, projects } = testApp;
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
  const proposal = await projects.terms.propose(ada, project.id, {
    deliverables: [],
    split: [
      { userId: ada.userId, bps: 5_000 },
      { userId: grace.userId, bps: 5_000 },
    ],
    sources: [{ label: 'Course sales', kind: 'through_troupe' }],
  });
  await projects.terms.accept(grace, project.id, proposal.version);
  await projects.lifecycle.activate(ada, project.id);
  const token = pageTokenOf((await projects.pages.open(ada, project.id)).url);
  const graceCode = (await projects.membershipRepository.get(project.id, grace.userId))!.refCode;
  const offersPath = `/api/v1/projects/${project.id}/offers`;
  /** As `name`, in the web app. */
  const call = (
    name: string,
    method: string,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ) =>
    app.request(path, {
      method,
      headers: {
        ...signedInAs(name),
        ...headers,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  /** Signed out, from `address`. */
  const buy = (body: unknown, address = '203.0.113.7') =>
    app.request(`/api/v1/public/pages/${token}/checkout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': address },
      body: JSON.stringify(body),
    });
  /** Ada writes the course, completes the project and puts the course on sale. */
  const courseOnSale = async (): Promise<OfferJson> => {
    const created = await call('ada', 'POST', offersPath, {
      title: 'The editing course',
      priceCents: 4_900,
    });
    const offer = (await created.json()) as OfferJson;
    await projects.lifecycle.complete(ada, project.id);
    const activated = await call('ada', 'POST', `${offersPath}/${offer.id}/activate`, undefined, {
      'If-Match': '"1"',
    });
    expect(activated.status).toBe(200);
    return (await activated.json()) as OfferJson;
  };
  return { ...testApp, ada, project, token, graceCode, offersPath, call, buy, courseOnSale };
}

describe('offer routes', () => {
  it('let owners write an offer, change it as of its version, put it on sale and take it off', async () => {
    const { call, offersPath, project, ada, clock } = await setup();

    const created = await call('ada', 'POST', offersPath, {
      title: '  The editing course ',
      description: 'Six lessons, one short film.',
      priceCents: 4_900,
    });
    expect(created.status).toBe(201);
    expect(created.headers.get('etag')).toBe('"1"');
    const offer = (await created.json()) as OfferJson;
    expect(offer).toEqual({
      id: offer.id,
      projectId: project.id,
      status: 'draft',
      title: 'The editing course',
      description: 'Six lessons, one short film.',
      priceCents: 4_900,
      currency: null,
      thankYouUrl: null,
      sourceKey: null,
      limit: null,
      sold: 0,
      left: null,
      activatedAt: null,
      archivedAt: null,
      createdBy: ada.userId,
      createdAt: clock.now().toISOString(),
      updatedAt: clock.now().toISOString(),
      version: 1,
    });

    // Everyone who works in the project reads it.
    const listed = await call('grace', 'GET', offersPath);
    expect(listed.status).toBe(200);
    expect(await listed.json()).toEqual({ items: [offer] });
    const read = await call('grace', 'GET', `${offersPath}/${offer.id}`);
    expect(read.headers.get('etag')).toBe('"1"');
    expect(await read.json()).toEqual(offer);

    const path = `${offersPath}/${offer.id}`;
    const stale = await call('ada', 'PATCH', path, { priceCents: 5_900 }, { 'If-Match': '"2"' });
    expect(await problemOf(stale, 412)).toMatchObject({ code: 'stale_version' });
    const changed = await call(
      'ada',
      'PATCH',
      path,
      { priceCents: 5_900, thankYouUrl: 'https://example.com/course/welcome' },
      { 'If-Match': '"1"' },
    );
    expect(changed.status).toBe(200);
    expect(changed.headers.get('etag')).toBe('"2"');
    expect(await changed.json()).toMatchObject({
      priceCents: 5_900,
      thankYouUrl: 'https://example.com/course/welcome',
      version: 2,
    });

    // On sale while the project is under way (#144).
    const activated = await call('ada', 'POST', `${path}/activate`, undefined, {
      'If-Match': '"2"',
    });
    expect(activated.status).toBe(200);
    expect(activated.headers.get('etag')).toBe('"3"');
    expect(await activated.json()).toMatchObject({
      status: 'active',
      currency: 'usd',
      sourceKey: expect.any(String) as string,
      activatedAt: clock.now().toISOString(),
    });
    const archived = await call('ada', 'POST', `${path}/archive`, undefined, {
      'If-Match': '"3"',
    });
    expect(archived.status).toBe(200);
    expect(await archived.json()).toMatchObject({
      status: 'archived',
      archivedAt: clock.now().toISOString(),
      version: 4,
    });
    const again = await call('ada', 'POST', `${path}/archive`, undefined, { 'If-Match': '"4"' });
    expect(await problemOf(again, 409)).toMatchObject({ code: 'offer_archived' });
  });

  it('report every rule an offer breaks, and refuse fields they do not know', async () => {
    const { call, offersPath } = await setup();

    const invalid = await call('ada', 'POST', offersPath, {
      title: '',
      priceCents: 50,
      thankYouUrl: 'http://example.com',
    });
    expect(await problemOf(invalid, 422)).toMatchObject({
      code: 'offer_invalid',
      errors: [
        expect.objectContaining({ path: 'title', code: 'title_empty' }),
        expect.objectContaining({ path: 'priceCents', code: 'price_invalid' }),
        expect.objectContaining({ path: 'thankYouUrl', code: 'url_not_https' }),
      ],
    });
    for (const body of [
      { title: 'Course', priceCents: 4_900, stripePriceId: 'price_1' },
      { title: 'Course', priceCents: 4_900, status: 'active' },
      { title: 'Course' },
    ]) {
      const refused = await call('ada', 'POST', offersPath, body);
      expect((await problemOf(refused, 400)).code, JSON.stringify(body)).toBe('invalid_request');
    }
    const created = (await (
      await call('ada', 'POST', offersPath, { title: 'Course', priceCents: 4_900 })
    ).json()) as OfferJson;
    const nothing = await call(
      'ada',
      'PATCH',
      `${offersPath}/${created.id}`,
      {},
      {
        'If-Match': '"1"',
      },
    );
    expect((await problemOf(nothing, 400)).code).toBe('invalid_request');
    const missing = await call('ada', 'GET', `${offersPath}/00000000-0000-7000-8000-00000000dead`);
    expect(await problemOf(missing, 404)).toMatchObject({ code: 'offer_not_found' });
  });

  it("sell an offer on sale to anyone with the page's link, credited to the member who shared it", async () => {
    const { buy, courseOnSale, graceCode, projects, project, token, logger, app } = await setup();
    const offer = await courseOnSale();

    const response = await buy({ offerId: offer.id, ref: graceCode });

    expect(response.status).toBe(201);
    expect(pageHeaders(response)).toEqual(PAGE_HEADERS);
    const { checkoutUrl } = (await response.json()) as { checkoutUrl: string };
    expect(checkoutUrl).toMatch(/^https:\/\/checkout\.stripe\.test\/c\/pay\//);
    const checkout = projects.payments!.paymentCheckout(checkoutIdOf(checkoutUrl));
    expect(checkout).toMatchObject({
      customerId: null,
      amountCents: 4_900,
      currency: 'usd',
      paymentMetadata: {
        troupe_project_id: project.id,
        troupe_income_kind: 'sale',
        troupe_origin_id: offer.id,
        troupe_ref_code: graceCode,
      },
    });
    const logged = JSON.stringify(logger.entries);
    expect(logged).not.toContain(token);
    expect(logged).not.toContain(checkoutUrl);
    expect(logged).toContain('/api/v1/public/pages/:token/checkout');

    // The page shows what it sells; what it doesn't is no sale.
    const page = await app.request(`/api/v1/public/pages/${token}`);
    expect(((await page.json()) as { offers: unknown[] }).offers).toEqual([
      {
        id: offer.id,
        title: 'The editing course',
        description: null,
        priceCents: 4_900,
        currency: 'usd',
        left: null,
      },
    ]);
    const unknown = await buy({ offerId: '00000000-0000-7000-8000-00000000dead' });
    expect(await problemOf(unknown, 404)).toMatchObject({ code: 'offer_not_found' });
    expect(pageHeaders(unknown)).toEqual(PAGE_HEADERS);
    const malformed = await buy({ offerId: 'course', email: 'buyer@example.com' });
    expect((await problemOf(malformed, 400)).code).toBe('invalid_request');
    const nowhere = await app.request(`/api/v1/public/pages/${'b'.repeat(43)}/checkout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ offerId: offer.id }),
    });
    expect(await problemOf(nowhere, 404)).toMatchObject({ code: 'page_not_found' });
  });

  it("sell several at once up to the offer's limit, saying how many are left (#147)", async () => {
    const { call, buy, projects, offersPath, app, token } = await setup({
      purchaseRateLimit: { limit: 20, windowMs: 60 * 60_000 },
    });
    const created = await call('ada', 'POST', offersPath, {
      title: 'A seat at the table',
      priceCents: 4_900,
      limit: 5,
    });
    const draft = (await created.json()) as OfferJson;
    expect(draft).toMatchObject({ limit: 5, sold: 0, left: 5 });
    const { id } = draft;
    const tooFew = await call(
      'ada',
      'PATCH',
      `${offersPath}/${id}`,
      { limit: 0 },
      {
        'If-Match': '"1"',
      },
    );
    expect(await problemOf(tooFew, 422)).toMatchObject({
      code: 'offer_invalid',
      errors: [expect.objectContaining({ path: 'limit', code: 'limit_invalid' })],
    });
    const changed = await call(
      'ada',
      'PATCH',
      `${offersPath}/${id}`,
      { limit: 3 },
      {
        'If-Match': '"1"',
      },
    );
    expect(await changed.json()).toMatchObject({ limit: 3, left: 3, version: 2 });
    const activated = await call('ada', 'POST', `${offersPath}/${id}/activate`, undefined, {
      'If-Match': '"2"',
    });
    expect(activated.status).toBe(200);

    const bought = await buy({ offerId: id, quantity: 2 });
    expect(bought.status).toBe(201);
    const { checkoutUrl } = (await bought.json()) as { checkoutUrl: string };
    expect(projects.payments!.paymentCheckout(checkoutIdOf(checkoutUrl))).toMatchObject({
      quantity: 2,
      amountCents: 9_800,
    });

    const soldOut = await buy({ offerId: id, quantity: 2 });
    expect(pageHeaders(soldOut)).toEqual(PAGE_HEADERS);
    expect(await problemOf(soldOut, 409)).toMatchObject({
      code: 'sold_out',
      details: { left: 1 },
      detail: 'Only 1 of "A seat at the table" is left.',
    });
    expect(await problemOf(await buy({ offerId: id, quantity: 11 }), 422)).toMatchObject({
      code: 'purchase_invalid',
      errors: [expect.objectContaining({ path: 'quantity', code: 'quantity_invalid' })],
    });
    // Not a whole number is no request at all.
    for (const quantity of ['2', 1.5, null]) {
      const malformed = await buy({ offerId: id, quantity });
      expect((await problemOf(malformed, 400)).code).toBe('invalid_request');
    }

    const read = await call('ada', 'GET', `${offersPath}/${id}`);
    expect(await read.json()).toMatchObject({ limit: 3, sold: 0, left: 1 });
    const page = await app.request(`/api/v1/public/pages/${token}`);
    expect(((await page.json()) as { offers: unknown[] }).offers).toMatchObject([{ id, left: 1 }]);
  });

  it("limit how many purchases one address starts, with the page's headers on the 429", async () => {
    const { buy, courseOnSale, app, token } = await setup({
      purchaseRateLimit: { limit: 2, windowMs: 60 * 60_000 },
    });
    const offer = await courseOnSale();

    expect((await buy({ offerId: offer.id })).status).toBe(201);
    // A refused purchase counts too.
    expect((await buy({ offerId: '00000000-0000-7000-8000-00000000dead' })).status).toBe(404);
    const limited = await buy({ offerId: offer.id });

    expect(limited.status).toBe(429);
    expect(pageHeaders(limited)).toEqual(PAGE_HEADERS);
    expect(limited.headers.get('retry-after')).not.toBeNull();
    expect((await problemOf(limited, 429)).code).toBe('rate_limited');
    // Another address has its own count, and reading the page is no purchase.
    expect((await buy({ offerId: offer.id }, '198.51.100.9')).status).toBe(201);
    const page = await app.request(`/api/v1/public/pages/${token}`, {
      headers: { 'X-Forwarded-For': '203.0.113.7' },
    });
    expect(page.status).toBe(200);
  });
});
