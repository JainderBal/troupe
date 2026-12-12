import { describe, expect, it } from 'vitest';
import { paymentMetadata } from '../../domain/ledger.js';
import type { Actor } from '../../domain/users.js';
import { createTestApp } from '../../testing/http.js';
import { signedInAs } from '../../testing/identity.js';
import { addMember } from '../../testing/projects.js';
import type { HttpSettings } from '../types.js';
import type { Problem } from '../problem.js';

async function problemOf(response: Response, status: number): Promise<Problem> {
  expect(response.status).toBe(status);
  expect(response.headers.get('content-type')).toBe('application/problem+json');
  return (await response.json()) as Problem;
}

interface CreditJson {
  readonly id: string;
  readonly [field: string]: unknown;
}

/**
 * Ada's project, shipped on April 15th, 2027, with Grace in it, whose link brought a buyer. Eve
 * shares no project with them.
 */
async function setup(settings: Partial<HttpSettings> = {}) {
  const { app, identity, projects, clock } = createTestApp({ settings });
  clock.set('2027-03-01T15:00:00.000Z');
  const actor = async (name: string): Promise<Actor> => {
    const result = await identity.identity.authenticate(new Headers(signedInAs(name)));
    if (!result.ok) throw new Error(`could not sign ${name} in`);
    const { user } = await identity.profiles.me(result.actor);
    await identity.profiles.updateProfile(result.actor, user.version, { handle: name });
    return result.actor;
  };
  const [ada, grace] = [await actor('ada'), await actor('grace')];
  await actor('eve');
  const { project } = await projects.projects.create(ada, {
    title: 'Night Market',
    timezone: 'UTC',
  });
  const { refCode } = await addMember(projects, project.id, grace.userId);
  const proposal = await projects.terms.propose(ada, project.id, {
    deliverables: [],
    split: [
      { userId: ada.userId, bps: 5_000 },
      { userId: grace.userId, bps: 5_000 },
    ],
    releaseDate: '2027-04-15',
    sources: [{ label: 'Sales', kind: 'through_troupe' }],
  });
  await projects.terms.accept(grace, project.id, proposal.version);
  const [sales] = proposal.sources;
  await projects.lifecycle.activate(ada, project.id);
  const payment = projects.payments!.pay({
    amountCents: 2_500,
    feeCents: 103,
    createdAt: clock.now(),
    metadata: paymentMetadata({
      projectId: project.id,
      kind: 'sale',
      sourceKey: sales!.key,
      originId: null,
      refCode,
    }),
  });
  await projects.ledger.recordPayment(payment.id);
  clock.set('2027-04-20T15:00:00.000Z');
  await projects.lifecycle.complete(ada, project.id);
  /** As `name`, in the web app. */
  const call = (name: string, method: string, to: string, body?: unknown) =>
    app.request(to, {
      method,
      headers: {
        ...signedInAs(name),
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const mine = async (name: string) => {
    const response = await call(name, 'GET', '/api/v1/me/credits');
    expect(response.status).toBe(200);
    return (await response.json()) as { items: CreditJson[]; nextCursor: string | null };
  };
  return { app, call, clock, projects, project, mine };
}

describe('credit routes', () => {
  it("show a creator's credits to those who may see their profile: counts, never money", async () => {
    const { call, project } = await setup();
    const [own] = (
      (await (await call('grace', 'GET', '/api/v1/me/credits')).json()) as {
        items: CreditJson[];
      }
    ).items;

    const shown = await call('ada', 'GET', '/api/v1/creators/grace/credits');

    expect(shown.status).toBe(200);
    expect(await shown.json()).toEqual({
      items: [
        {
          id: own!.id,
          projectTitle: 'Night Market',
          roleTitle: 'Member',
          releasedOn: '2027-04-15',
          backers: 0,
          buyers: 1,
          pageUrl: null,
        },
      ],
      nextCursor: null,
    });
    expect(own).toEqual({
      id: own!.id,
      projectId: project.id,
      projectTitle: 'Night Market',
      roleTitle: 'Member',
      releasedOn: '2027-04-15',
      backers: 0,
      buyers: 1,
      pageUrl: null,
      hidden: false,
      createdAt: '2027-04-20T15:00:00.000Z',
    });
    for (const [name, handle] of [
      ['eve', 'grace'],
      ['ada', 'nobody'],
    ] as const) {
      const missing = await call(name, 'GET', `/api/v1/creators/${handle}/credits`);
      expect((await problemOf(missing, 404)).code).toBe('creator_not_found');
    }
    expect((await call('ada', 'GET', '/api/v1/creators/grace/credits?limit=0')).status).toBe(400);
    const bad = await call('ada', 'GET', '/api/v1/creators/grace/credits?cursor=garbage');
    expect((await problemOf(bad, 422)).code).toBe('invalid_cursor');
  });

  it('let a member hide a credit from their profile, and show it again', async () => {
    const { call, mine } = await setup();
    const [credit] = (await mine('grace')).items;
    const path = `/api/v1/me/credits/${credit!.id}`;

    const hidden = await call('grace', 'PATCH', path, { hidden: true });

    expect(hidden.status).toBe(200);
    expect(await hidden.json()).toEqual({ ...credit, hidden: true });
    expect((await mine('grace')).items).toEqual([{ ...credit, hidden: true }]);
    for (const name of ['ada', 'grace']) {
      const shown = await call(name, 'GET', '/api/v1/creators/grace/credits');
      expect(((await shown.json()) as { items: unknown[] }).items).toEqual([]);
    }

    const again = await call('grace', 'PATCH', path, { hidden: false });
    expect(await again.json()).toEqual(credit);
  });

  it("refuse anyone else's credit, as one that does not exist, and a choice that isn't one", async () => {
    const { call, mine } = await setup();
    const [credit] = (await mine('grace')).items;
    const path = `/api/v1/me/credits/${credit!.id}`;

    for (const [name, to] of [
      ['ada', path],
      ['grace', '/api/v1/me/credits/00000000-0000-7000-8000-0000000000aa'],
    ] as const) {
      const refused = await call(name, 'PATCH', to, { hidden: true });
      expect((await problemOf(refused, 404)).code).toBe('credit_not_found');
    }
    for (const body of [{}, { hidden: 'yes' }, { hidden: true, roleTitle: 'Director' }]) {
      expect((await call('grace', 'PATCH', path, body)).status, JSON.stringify(body)).toBe(400);
    }
    expect((await call('grace', 'PATCH', '/api/v1/me/credits/not-a-credit', {})).status).toBe(400);
    expect((await mine('grace')).items).toEqual([credit]);
  });

  it("count reading someone's credits against the lookup limit, as their profile does", async () => {
    const { call } = await setup({ lookupRateLimit: { limit: 2, windowMs: 60_000 } });

    expect((await call('ada', 'GET', '/api/v1/creators/grace')).status).toBe(200);
    expect((await call('ada', 'GET', '/api/v1/creators/grace/credits')).status).toBe(200);
    const limited = await call('ada', 'GET', '/api/v1/creators/grace/credits');

    expect((await problemOf(limited, 429)).code).toBe('rate_limited');
    // Your own credits aren't a lookup.
    expect((await call('ada', 'GET', '/api/v1/me/credits')).status).toBe(200);
  });
});
