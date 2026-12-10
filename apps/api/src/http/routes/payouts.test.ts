import { describe, expect, it } from 'vitest';
import { paymentMetadata } from '../../domain/ledger.js';
import { DEFAULT_SOURCE_KEY } from '../../domain/terms.js';
import type { Actor } from '../../domain/users.js';
import { registerJobs } from '../../jobs/definition.js';
import { reverseTransferJob, sendPayoutJob } from '../../jobs/payouts.js';
import { createTestApp } from '../../testing/http.js';
import { signedInAs } from '../../testing/identity.js';
import { stubJobServices } from '../../testing/jobs.js';
import { FakePayments } from '../../testing/payments.js';
import { addMember } from '../../testing/projects.js';
import type { Problem } from '../problem.js';

const UNKNOWN = '00000000-0000-7000-8000-000000000000';

/**
 * Ada's project, with Grace in it, 60/40: someone bought the film for $103, of which Stripe kept
 * $3, and Ada completed the project, so Troupe proposed its first payout.
 */
async function setup() {
  const stripe = new FakePayments();
  const testApp = createTestApp({ projects: { payments: stripe } });
  const { app, identity, projects, clock } = testApp;
  const call = (method: string, path: string, name: string, body?: unknown) =>
    app.request(path, {
      method,
      headers: {
        ...signedInAs(name),
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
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
      { userId: ada.userId, bps: 6_000 },
      { userId: grace.userId, bps: 4_000 },
    ],
  });
  await projects.terms.accept(grace, project.id, proposal.version);
  await projects.lifecycle.activate(ada, project.id);
  const payment = stripe.pay({
    amountCents: 10_300,
    feeCents: 300,
    createdAt: clock.now(),
    metadata: paymentMetadata({
      projectId: project.id,
      kind: 'sale',
      sourceKey: DEFAULT_SOURCE_KEY,
      originId: null,
      refCode: null,
    }),
  });
  const recorded = await projects.ledger.recordPayment(payment.id);
  if (recorded.kind === 'skipped') throw new Error('the payment was not recorded');
  await projects.lifecycle.complete(ada, project.id);
  await projects.payouts.proposeOnCompletion(project.id);
  const [proposed] = await projects.payoutRepository.list(project.id, { before: null, limit: 1 });
  if (proposed === undefined) throw new Error('no payout was proposed');
  for (const person of [ada, grace]) {
    const { account } = await projects.payoutAccounts.create(person, { country: 'CA' });
    stripe.completeOnboarding(account.stripeAccountId);
    await projects.payoutAccounts.refresh(person);
  }
  await registerJobs(
    projects.payoutJobs,
    [sendPayoutJob, reverseTransferJob],
    stubJobServices({ payouts: projects.payouts }),
  );
  return {
    ...testApp,
    call,
    ada,
    grace,
    project,
    payout: proposed,
    incomeId: recorded.income.id,
    path: `/api/v1/projects/${project.id}/payouts`,
  };
}

async function problemOf(response: Response, status: number): Promise<Problem> {
  expect(response.status).toBe(status);
  expect(response.headers.get('content-type')).toBe('application/problem+json');
  return (await response.json()) as Problem;
}

describe('payout routes', () => {
  it('show a payout line by line, to everyone in the project', async () => {
    const { call, ada, grace, payout, incomeId, path, project } = await setup();

    const read = await call('GET', `${path}/${payout.id}`, 'grace');
    expect(read.status).toBe(200);
    expect(await read.json()).toEqual({
      id: payout.id,
      projectId: project.id,
      number: 1,
      currency: 'usd',
      status: 'proposed',
      statementVersion: 1,
      statement: {
        currency: 'usd',
        heldCents: 10_000,
        income: [{ incomeId, agreementVersion: 1, cents: 10_000 }],
        lines: [
          { kind: 'share', userId: ada.userId, agreementVersion: 1, cents: 6_000 },
          { kind: 'share', userId: grace.userId, agreementVersion: 1, cents: 4_000 },
        ],
        payees: [
          {
            userId: ada.userId,
            grossCents: 6_000,
            recoveredCents: 0,
            transferCents: 6_000,
            costRepaidCents: 0,
          },
          {
            userId: grace.userId,
            grossCents: 4_000,
            recoveredCents: 0,
            transferCents: 4_000,
            costRepaidCents: 0,
          },
        ],
      },
      proposedBy: null,
      approvals: [],
      awaiting: [ada.userId, grace.userId],
      declinedBy: null,
      comment: null,
      transfers: [],
      approvedAt: null,
      declinedAt: null,
      paidAt: null,
      createdAt: payout.createdAt.toISOString(),
      updatedAt: payout.updatedAt.toISOString(),
    });
    const listed = await call('GET', path, 'ada');
    expect(await listed.json()).toMatchObject({ items: [{ id: payout.id }], nextCursor: null });

    expect((await problemOf(await call('GET', `${path}/${UNKNOWN}`, 'ada'), 404)).code).toBe(
      'payout_not_found',
    );
    expect((await problemOf(await call('GET', path, 'linus'), 404)).code).toBe('project_not_found');
  });

  it('approve by hand, the last approval sending each their cut', async () => {
    const { call, clock, ada, grace, payout, path, projects } = await setup();

    const first = await call('POST', `${path}/${payout.id}/approve`, 'ada', {
      statementVersion: 1,
    });
    expect(first.status).toBe(200);
    expect(await first.json()).toMatchObject({ status: 'proposed', awaiting: [grace.userId] });

    const stale = await call('POST', `${path}/${payout.id}/approve`, 'grace', {
      statementVersion: 2,
    });
    expect(await problemOf(stale, 409)).toMatchObject({
      code: 'payout_statement_superseded',
      details: { statementVersion: 1 },
    });

    const last = await call('POST', `${path}/${payout.id}/approve`, 'grace', {
      statementVersion: 1,
    });
    expect(last.status).toBe(200);
    expect(await last.json()).toMatchObject({
      status: 'paying',
      approvedAt: clock.now().toISOString(),
      transfers: [
        { userId: ada.userId, amountCents: 6_000, status: 'pending', sentAt: null },
        { userId: grace.userId, amountCents: 4_000, status: 'pending', sentAt: null },
      ],
    });
    await projects.payoutJobs.drain();

    const mine = await call('GET', '/api/v1/me/transfers', 'grace');
    expect(mine.status).toBe(200);
    const { items } = (await mine.json()) as { items: Record<string, unknown>[] };
    expect(items).toEqual([
      {
        id: expect.any(String) as string,
        projectId: payout.projectId,
        projectTitle: 'Night Market',
        payoutId: payout.id,
        amountCents: 4_000,
        costRepaidCents: 0,
        currency: 'usd',
        status: 'sent',
        reversedCents: 0,
        sentAt: clock.now().toISOString(),
        createdAt: clock.now().toISOString(),
      },
    ]);
    expect(Object.keys(items[0]!)).not.toContain('stripeTransferId');
    expect(await (await call('GET', '/api/v1/me/transfers', 'linus')).json()).toEqual({
      items: [],
      nextCursor: null,
    });
  });

  it('decline with a comment, then let only owners propose another', async () => {
    const { call, grace, payout, path } = await setup();

    expect(
      (
        await problemOf(
          await call('POST', `${path}/${payout.id}/decline`, 'grace', {
            statementVersion: 1,
            comment: '',
          }),
          422,
        )
      ).code,
    ).toBe('payout_comment_invalid');
    const declined = await call('POST', `${path}/${payout.id}/decline`, 'grace', {
      statementVersion: 1,
      comment: 'The poster sale is missing.',
    });
    expect(declined.status).toBe(200);
    expect(await declined.json()).toMatchObject({
      status: 'declined',
      declinedBy: grace.userId,
      comment: 'The poster sale is missing.',
      awaiting: [],
    });

    expect((await problemOf(await call('POST', path, 'grace', {}), 403)).code).toBe('not_allowed');
    const proposed = await call('POST', path, 'ada', {});
    expect(proposed.status).toBe(201);
    expect(await proposed.json()).toMatchObject({ number: 2, status: 'proposed' });
    expect((await problemOf(await call('POST', path, 'ada', { currency: 'usd' }), 409)).code).toBe(
      'payout_open',
    );
    expect((await problemOf(await call('POST', path, 'ada', { currency: 'jpy' }), 400)).code).toBe(
      'invalid_request',
    );
  });

  it('refuse Claude Code: its token works only at /mcp', async () => {
    const { app, call, path, payout } = await setup();
    const issued = await call('POST', '/api/v1/me/tokens', 'grace', { name: 'Studio MacBook' });
    expect(issued.status).toBe(201);
    const { secret } = (await issued.json()) as { secret: string };

    for (const [method, route, body] of [
      ['GET', path, undefined],
      ['GET', `${path}/${payout.id}`, undefined],
      ['POST', path, {}],
      ['POST', `${path}/${payout.id}/approve`, { statementVersion: 1 }],
      ['POST', `${path}/${payout.id}/decline`, { statementVersion: 1, comment: 'No.' }],
      ['GET', '/api/v1/me/transfers', undefined],
    ] as const) {
      const response = await app.request(route, {
        method,
        headers: {
          Authorization: `Bearer ${secret}`,
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      expect((await problemOf(response, 401)).code, `${method} ${route}`).toBe(
        'agent_token_not_accepted',
      );
    }
  });
});
