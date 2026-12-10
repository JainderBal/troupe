import { describe, expect, it } from 'vitest';
import { ExternalService } from '../../domain/errors.js';
import { type PaymentTag, paymentMetadata } from '../../domain/ledger.js';
import { createTestApp, type TestAppOptions } from '../../testing/http.js';
import { signedInAs } from '../../testing/identity.js';
import type { FakePaymentInput } from '../../testing/payments.js';
import { addMember } from '../../testing/projects.js';
import type { Problem } from '../problem.js';

/** Ada's project, with Grace in it, and Stripe's payments into it. */
async function setup(options: TestAppOptions = {}) {
  const { app, projects, clock } = createTestApp(options);
  const call = (method: string, path: string, name: string) =>
    app.request(path, { method, headers: signedInAs(name) });
  const idOf = async (name: string) =>
    ((await (await call('GET', '/api/v1/me', name)).json()) as { id: string }).id;
  const created = await app.request('/api/v1/projects', {
    method: 'POST',
    headers: { ...signedInAs('ada'), 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: 'Spring launch' }),
  });
  const { id: projectId } = (await created.json()) as { id: string };
  const [ada, grace] = [await idOf('ada'), await idOf('grace')];
  await addMember(projects, projectId, grace);
  /** A backer pays $25 now, and Stripe keeps $1.03 of it. */
  const pay = (input: Partial<FakePaymentInput> = {}, tag: Partial<PaymentTag> = {}) =>
    projects.payments!.pay({
      amountCents: 2_500,
      feeCents: 103,
      createdAt: clock.now(),
      metadata: paymentMetadata({
        projectId,
        kind: 'sale',
        sourceKey: 'own_channels',
        originId: null,
        refCode: null,
        ...tag,
      }),
      ...input,
    });
  return {
    app,
    call,
    clock,
    projects,
    projectId,
    ada,
    grace,
    pay,
    path: `/api/v1/projects/${projectId}`,
  };
}

async function problemOf(response: Response, status: number): Promise<Problem> {
  expect(response.status).toBe(status);
  expect(response.headers.get('content-type')).toBe('application/problem+json');
  return (await response.json()) as Problem;
}

describe('money routes', () => {
  it("show a project's income, each payment's entries, and what the project holds", async () => {
    const { call, clock, projects, projectId, pay, path } = await setup();
    const paid = pay({}, { refCode: '7K2M9QXA' });
    await projects.ledger.recordPayment(paid.id);
    const at = clock.now().toISOString();

    const listed = await call('GET', `${path}/income`, 'ada');
    expect(listed.status).toBe(200);
    const { items } = (await listed.json()) as { items: { id: string }[] };
    expect(items).toEqual([
      {
        id: items[0]?.id,
        projectId,
        kind: 'sale',
        sourceKey: 'own_channels',
        originId: null,
        refCode: '7K2M9QXA',
        paymentIntentId: paid.id,
        chargeId: paid.charge?.id,
        amountCents: 2_500,
        currency: 'usd',
        settlement: {
          balanceTransactionId: expect.stringMatching(/^txn_/) as unknown,
          grossCents: 2_500,
          feeCents: 103,
          netCents: 2_397,
          currency: 'usd',
        },
        refundedCents: 0,
        disputeStatus: null,
        status: 'recorded',
        agreementVersion: null,
        payerEmail: 'backer@example.com',
        payerCountry: 'CA',
        paidAt: at,
        recordedAt: at,
        updatedAt: at,
      },
    ]);
    // Members see the payment, not who paid.
    expect(await (await call('GET', `${path}/income`, 'grace')).json()).toMatchObject({
      items: [{ id: items[0]?.id, payerEmail: null, payerCountry: null }],
    });

    const one = await call('GET', `${path}/income/${items[0]!.id}`, 'grace');
    expect(one.status).toBe(200);
    expect(await one.json()).toMatchObject({
      income: { id: items[0]?.id, payerEmail: null },
      entries: [
        { kind: 'income', cents: 2_500, currency: 'usd', incomeId: items[0]?.id, occurredAt: at },
        { kind: 'fee', cents: -103, currency: 'usd', incomeId: items[0]?.id },
      ],
    });

    const ledger = await call('GET', `${path}/ledger?limit=1`, 'grace');
    expect(ledger.status).toBe(200);
    const page = (await ledger.json()) as { items: { kind: string }[]; nextCursor: string };
    expect(page).toMatchObject({ holdings: [{ currency: 'usd', cents: 2_397 }] });
    const rest = await call('GET', `${path}/ledger?cursor=${page.nextCursor}`, 'grace');
    const kinds = [...page.items, ...((await rest.json()) as typeof page).items].map((e) => e.kind);
    expect(kinds.sort()).toEqual(['fee', 'income']);
  });

  it("filter income by kind, revenue source, time and a member's ref code, as people type it", async () => {
    const { call, clock, projects, pay, path } = await setup();
    await projects.ledger.recordPayment(pay({}, { kind: 'pledge' }).id);
    const later = clock.advance({ hours: 1 });
    await projects.ledger.recordPayment(pay({ createdAt: later }, { refCode: '7K2M9QXA' }).id);
    const count = async (query: string) =>
      ((await (await call('GET', `${path}/income?${query}`, 'ada')).json()) as { items: [] }).items
        .length;

    expect(await count('kind=pledge')).toBe(1);
    expect(await count('kind=sale&sourceKey=own_channels')).toBe(1);
    expect(await count(`refCode=${encodeURIComponent(' 7k2m-9qxa ')}`)).toBe(1);
    expect(await count(`from=${encodeURIComponent(later.toISOString())}`)).toBe(1);
    expect(await count(`to=${encodeURIComponent(later.toISOString())}`)).toBe(1);
    expect(await count('limit=1')).toBe(1);
  });

  it("refuse a filter that can't match, and income the project doesn't have", async () => {
    const { call, path } = await setup();

    expect(await problemOf(await call('GET', `${path}/income?kind=tip`, 'ada'), 400)).toMatchObject(
      { code: 'invalid_request' },
    );
    expect(
      await problemOf(await call('GET', `${path}/income?refCode=ILOVEYOU`, 'ada'), 422),
    ).toMatchObject({ code: 'invalid_filter' });
    const backwards = 'from=2026-02-02T00:00:00Z&to=2026-02-01T00:00:00Z';
    expect(
      await problemOf(await call('GET', `${path}/ledger?${backwards}`, 'ada'), 422),
    ).toMatchObject({
      code: 'invalid_filter',
    });
    const missing = `${path}/income/00000000-0000-7000-8000-00000000abcd`;
    expect(await problemOf(await call('GET', missing, 'ada'), 404)).toMatchObject({
      code: 'income_not_found',
    });
    await problemOf(await call('GET', `${path}/income/pi_test_1`, 'ada'), 400);
  });

  it('let an owner reconcile with Stripe now, and everyone working in the project read it', async () => {
    const { call, clock, ada, pay, path, projectId } = await setup();
    const dropped = pay();

    const reconciled = await call('POST', `${path}/reconciliations`, 'ada');
    expect(reconciled.status).toBe(201);
    const body = (await reconciled.json()) as { id: string };
    expect(body).toEqual({
      id: body.id,
      projectId,
      requestedBy: ada,
      windowStart: new Date(clock.now().getTime() - 3 * 24 * 60 * 60_000).toISOString(),
      windowEnd: clock.now().toISOString(),
      checked: 1,
      recorded: 1,
      mismatches: [],
      createdAt: clock.now().toISOString(),
    });
    expect(await (await call('GET', `${path}/income`, 'ada')).json()).toMatchObject({
      items: [{ paymentIntentId: dropped.id }],
    });
    expect(
      await problemOf(await call('POST', `${path}/reconciliations`, 'grace'), 403),
    ).toMatchObject({ code: 'not_allowed' });
    expect(await (await call('GET', `${path}/reconciliations`, 'grace')).json()).toEqual({
      items: [body],
      nextCursor: null,
    });
  });

  it('answer 409 while payments are off, and 502 when Stripe fails', async () => {
    const off = await setup({ projects: { payments: null } });
    expect(
      await problemOf(await off.call('POST', `${off.path}/reconciliations`, 'ada'), 409),
    ).toMatchObject({ code: 'stripe_off' });
    expect((await off.call('GET', `${off.path}/income`, 'ada')).status).toBe(200);

    const failing = await setup();
    failing.projects.payments!.failing = new ExternalService(
      'stripe',
      'stripe_failed',
      'Stripe failed: StripeConnectionError.',
    );
    expect(
      await problemOf(await failing.call('POST', `${failing.path}/reconciliations`, 'ada'), 502),
    ).toMatchObject({ code: 'stripe_failed' });
  });

  it('show the money page to everyone working in the project, as JSON and as a CSV file', async () => {
    const { call, projects, projectId, ada, grace, pay, path } = await setup();
    const link = (await projects.membershipRepository.get(projectId, grace))!.refCode;
    await projects.ledger.recordPayment(pay({}, { refCode: link }).id);
    const person = async (name: string) => {
      const me = (await (await call('GET', '/api/v1/me', name)).json()) as {
        id: string;
        displayName: string;
        handle: string | null;
      };
      return { userId: me.id, displayName: me.displayName, handle: me.handle };
    };
    const nothing = {
      payments: 0,
      grossCents: 0,
      feeCents: 0,
      refundedCents: 0,
      disputedCents: 0,
      netCents: 0,
    };
    const sold = { ...nothing, payments: 1, grossCents: 2_500, feeCents: 103, netCents: 2_397 };
    const member = (userId: string) => ({
      userId,
      pay: null,
      earnedCents: 0,
      costsRepaidCents: 0,
      sentCents: 0,
      reversedCents: 0,
      waitingCents: 0,
      owedCents: 0,
      costsPaidCents: 0,
      backers: 0,
      backedCents: 0,
      buyers: 0,
      boughtCents: 0,
    });

    const read = await call('GET', `${path}/money`, 'grace');
    expect(read.status).toBe(200);
    const page = (await read.json()) as { people: { userId: string }[] };
    expect(page).toEqual({
      projectId,
      from: null,
      to: null,
      sources: [{ key: 'own_channels', label: "Each member's own channels", kind: null }],
      currencies: [
        {
          currency: 'usd',
          income: {
            total: sold,
            byKind: { pledge: nothing, sale: sold, settle_up: nothing },
            bySource: [{ key: 'own_channels', ...sold }],
          },
          backing: null,
          costs: {
            approved: 0,
            approvedCents: 0,
            paidIn: nothing,
            releasedCents: 0,
            repaidCents: 0,
            heldCents: 0,
          },
          held: { totalCents: 2_397, costsCents: 0, waitingCents: 0, toPayOutCents: 2_397 },
          paidOutCents: 0,
          payouts: [],
          // No terms are agreed yet: nothing can be paid out.
          preview: null,
          settleUps: [],
          members: [member(ada), { ...member(grace), buyers: 1, boughtCents: 2_500 }],
        },
      ],
      people: expect.arrayContaining([await person('ada'), await person('grace')]) as unknown,
    });
    expect(page.people).toHaveLength(2);

    const file = await call('GET', `${path}/money.csv`, 'grace');
    expect(file.status).toBe(200);
    expect(file.headers.get('content-type')).toBe('text/csv; charset=utf-8');
    expect(file.headers.get('content-disposition')).toBe(
      `attachment; filename="troupe-money-${projectId}.csv"`,
    );
    expect(file.headers.get('cache-control')).toBe('private, no-store');
    const lines = (await file.text()).split('\r\n');
    expect(lines[0]).toBe('currency,section,item,person,handle,metric,value');
    expect(lines).toContain('usd,income,All income,,,net,23.97');

    const earnings = await call('GET', '/api/v1/me/earnings', 'grace');
    expect(earnings.status).toBe(200);
    expect(await earnings.json()).toEqual({ totals: [], projects: [] });
  });

  it('narrow the money page to a time range, and refuse one that ends before it starts', async () => {
    const { call, clock, projects, pay, path } = await setup();
    await projects.ledger.recordPayment(pay().id);
    const later = clock.advance({ hours: 1 });
    await projects.ledger.recordPayment(pay({ createdAt: later }).id);
    const from = encodeURIComponent(later.toISOString());

    const read = await call('GET', `${path}/money?from=${from}`, 'ada');
    expect(read.status).toBe(200);
    expect(await read.json()).toMatchObject({
      from: later.toISOString(),
      to: null,
      currencies: [{ income: { total: { payments: 1 } }, held: { totalCents: 4_794 } }],
    });
    const csv = await call('GET', `${path}/money.csv?from=${from}`, 'ada');
    expect((await csv.text()).split('\r\n')).toContain('usd,income,All income,,,payments,1');

    for (const route of ['money', 'money.csv']) {
      expect(
        await problemOf(await call('GET', `${path}/${route}?from=${from}&to=${from}`, 'ada'), 422),
      ).toMatchObject({ code: 'invalid_filter' });
      expect(
        await problemOf(await call('GET', `${path}/${route}?from=yesterday`, 'ada'), 400),
      ).toMatchObject({ code: 'invalid_request' });
    }
  });

  it('keep the money page from those still joining and from strangers', async () => {
    const { call, projects, projectId, path } = await setup();
    const kay = ((await (await call('GET', '/api/v1/me', 'kay')).json()) as { id: string }).id;
    await addMember(projects, projectId, kay, 'joining');

    for (const route of ['money', 'money.csv']) {
      expect(await problemOf(await call('GET', `${path}/${route}`, 'kay'), 403)).toMatchObject({
        code: 'not_allowed',
      });
      await problemOf(await call('GET', `${path}/${route}`, 'stranger'), 404);
    }
  });

  it('refuse Claude Code: its token works only at /mcp', async () => {
    const { app, path } = await setup();
    const issued = await app.request('/api/v1/me/tokens', {
      method: 'POST',
      headers: { ...signedInAs('grace'), 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Studio MacBook' }),
    });
    expect(issued.status).toBe(201);
    const { secret } = (await issued.json()) as { secret: string };

    for (const route of [`${path}/money`, `${path}/money.csv`, '/api/v1/me/earnings']) {
      const response = await app.request(route, { headers: { Authorization: `Bearer ${secret}` } });
      expect((await problemOf(response, 401)).code, route).toBe('agent_token_not_accepted');
    }
  });
});
