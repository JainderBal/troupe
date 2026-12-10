import { describe, expect, it } from 'vitest';
import type { Actor } from '../../domain/users.js';
import { checkoutIdOf } from '../../testing/campaigns.js';
import { createTestApp } from '../../testing/http.js';
import { signedInAs } from '../../testing/identity.js';
import { addMember } from '../../testing/projects.js';
import type { Problem } from '../problem.js';

async function problemOf(response: Response, status: number): Promise<Problem> {
  expect(response.status).toBe(status);
  expect(response.headers.get('content-type')).toBe('application/problem+json');
  return (await response.json()) as Problem;
}

interface SettleUpJson {
  readonly id: string;
  readonly status: string;
  readonly [field: string]: unknown;
}

/**
 * Ada's active project, with Grace in it, whose terms say the AdSense of Grace's upload lands with
 * her. It is March 2nd, 2027.
 */
async function setup() {
  const testApp = createTestApp();
  const { app, identity, projects, clock } = testApp;
  clock.set('2027-01-15T15:00:00.000Z');
  const actor = async (name: string): Promise<Actor> => {
    const result = await identity.identity.authenticate(new Headers(signedInAs(name)));
    if (!result.ok) throw new Error(`could not sign ${name} in`);
    return result.actor;
  };
  const [ada, grace] = [await actor('ada'), await actor('grace')];
  const { project } = await projects.projects.create(ada, {
    title: 'Night Market',
    description: 'A short film shot across two channels.',
    timezone: 'UTC',
  });
  await addMember(projects, project.id, grace.userId);
  const proposal = await projects.terms.propose(ada, project.id, {
    deliverables: [],
    split: [
      { userId: ada.userId, bps: 5_000 },
      { userId: grace.userId, bps: 5_000 },
    ],
    releaseDate: '2027-02-01',
    sources: [
      { label: 'AdSense on the shared upload', kind: 'settled_up', receiverId: grace.userId },
    ],
  });
  await projects.terms.accept(grace, project.id, proposal.version);
  await projects.lifecycle.activate(ada, project.id);
  const adsense = (await projects.agreementRepository.current(project.id))!.sources.find(
    ({ kind }) => kind === 'settled_up',
  )!.key;
  clock.set('2027-03-02T15:00:00.000Z');
  const path = `/api/v1/projects/${project.id}/settle-ups`;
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
  return { ...testApp, ada, grace, project, adsense, path, call };
}

describe('settle-up routes', () => {
  it('let the receiver declare and pay in, and everyone in the project read it', async () => {
    const { call, path, adsense, project, grace, clock, projects } = await setup();

    const declared = await call('grace', 'POST', path, {
      sourceKey: adsense,
      month: '2027-02',
      amountCents: 41_250,
      links: ['https://example.com/adsense/february'],
      note: 'February, after YouTube’s cut.',
    });
    expect(declared.status).toBe(201);
    const settleUp = (await declared.json()) as SettleUpJson;
    expect(settleUp).toEqual({
      id: settleUp.id,
      projectId: project.id,
      sourceKey: adsense,
      month: '2027-02',
      amountCents: 41_250,
      currency: 'usd',
      status: 'declared',
      links: ['https://example.com/adsense/february'],
      files: [],
      note: 'February, after YouTube’s cut.',
      declaredBy: grace.userId,
      declaredAt: clock.now().toISOString(),
      paidAt: null,
      cancelledAt: null,
    });
    const listed = await call('ada', 'GET', `${path}?status=declared&sourceKey=${adsense}`);
    expect(listed.status).toBe(200);
    expect(await listed.json()).toEqual({ items: [settleUp], nextCursor: null });
    const read = await call('ada', 'GET', `${path}/${settleUp.id}`);
    expect(await read.json()).toEqual(settleUp);

    const paying = await call('grace', 'POST', `${path}/${settleUp.id}/pay`);
    expect(paying.status).toBe(200);
    expect(paying.headers.get('cache-control')).toBe('no-store');
    const { checkoutUrl, expiresAt } = (await paying.json()) as {
      checkoutUrl: string;
      expiresAt: string;
    };
    expect(expiresAt).toBe(new Date(clock.now().getTime() + 60 * 60_000).toISOString());
    const sessionId = checkoutIdOf(checkoutUrl);
    const paymentIntentId = projects.payments!.payCheckout(sessionId);
    await projects.ledger.recordPayment(paymentIntentId);
    await projects.settleUps.syncCheckout(sessionId);

    const paid = (await (
      await call('ada', 'GET', `${path}/${settleUp.id}`)
    ).json()) as SettleUpJson;
    expect(paid).toMatchObject({ status: 'paid', paidAt: clock.now().toISOString() });
    // The money page has it by month, paid in, and as income of its source.
    const money = await call('ada', 'GET', `/api/v1/projects/${project.id}/money`);
    expect(money.status).toBe(200);
    const { currencies } = (await money.json()) as { currencies: { settleUps: unknown[] }[] };
    expect(currencies[0]?.settleUps).toEqual([
      {
        sourceKey: adsense,
        month: '2027-02',
        userId: grace.userId,
        declarations: 1,
        declaredCents: 41_250,
        paidCents: 41_250,
      },
    ]);
  });

  it('let its declarer cancel it, and the month take another', async () => {
    const { call, path, adsense } = await setup();
    const declared = (await (
      await call('grace', 'POST', path, { sourceKey: adsense, month: '2027-02', amountCents: 500 })
    ).json()) as SettleUpJson;

    const open = await problemOf(
      await call('grace', 'POST', path, { sourceKey: adsense, month: '2027-02', amountCents: 0 }),
      409,
    );
    expect(open.code).toBe('settle_up_open');
    const refused = await problemOf(
      await call('ada', 'POST', `${path}/${declared.id}/cancel`),
      403,
    );
    expect(refused.code).toBe('not_allowed');
    const cancelled = await call('grace', 'POST', `${path}/${declared.id}/cancel`);
    expect(cancelled.status).toBe(200);
    expect(await cancelled.json()).toMatchObject({ status: 'cancelled' });
    const nothing = await call('grace', 'POST', path, {
      sourceKey: adsense,
      month: '2027-02',
      amountCents: 0,
    });
    expect(nothing.status).toBe(201);
    expect(await nothing.json()).toMatchObject({ status: 'paid', amountCents: 0 });
  });

  it('tell the receiver everything wrong, and refuse anyone else', async () => {
    const { call, path, adsense } = await setup();

    const notReceiver = await problemOf(
      await call('ada', 'POST', path, { sourceKey: adsense, month: '2027-02', amountCents: 500 }),
      403,
    );
    expect(notReceiver).toMatchObject({ code: 'not_receiver', details: { sourceKey: adsense } });

    const invalid = await problemOf(
      await call('grace', 'POST', path, {
        sourceKey: adsense,
        month: '2027-04',
        amountCents: 50,
        links: ['http://example.com/report'],
      }),
      422,
    );
    expect(invalid.code).toBe('settle_up_invalid');
    expect(invalid.errors?.map(({ path: at, code }) => `${at}: ${code}`)).toEqual([
      'month: month_in_future',
      'amountCents: amount_invalid',
      'links.0: url_not_https',
    ]);

    // Unknown fields and the wrong types are the request's fault.
    for (const body of [
      { sourceKey: adsense, month: '2027-02', amountCents: 500, paid: true },
      { sourceKey: adsense, month: '2027-02', amountCents: '500' },
    ]) {
      expect((await call('grace', 'POST', path, body)).status).toBe(400);
    }
    expect((await call('grace', 'GET', `${path}?status=refunded`)).status).toBe(400);

    const missing = await problemOf(
      await call('grace', 'GET', `${path}/00000000-0000-7000-8000-00000000abcd`),
      404,
    );
    expect(missing.code).toBe('settle_up_not_found');
    const stranger = await problemOf(await call('linus', 'GET', path), 404);
    expect(stranger.code).toBe('project_not_found');
  });
});
