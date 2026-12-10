import { describe, expect, it } from 'vitest';
import type { Actor } from '../../domain/users.js';
import {
  campaignInput,
  launchCampaign,
  pledgeWithCard,
  readyToBack,
} from '../../testing/campaigns.js';
import { createTestApp } from '../../testing/http.js';
import { signedInAs } from '../../testing/identity.js';
import { cardFee } from '../../testing/payments.js';
import { addMember } from '../../testing/projects.js';
import type { Problem } from '../problem.js';

/** Ada's project, with Grace in it, its campaign funded by Ann's $25. */
async function setup() {
  const testApp = createTestApp();
  const { app, identity, projects, clock } = testApp;
  const call = (
    method: string,
    path: string,
    name: string,
    body?: unknown,
    headers: Readonly<Record<string, string>> = {},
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
  const { campaign } = await launchCampaign(
    projects,
    ada,
    project.id,
    campaignInput(clock.now(), { goalCents: 2_500 }),
  );
  const { pledgeId } = await pledgeWithCard(projects, projects.payments!, token, {
    email: 'ann@example.com',
    amountCents: 2_500,
  });
  clock.set(campaign.deadline);
  await projects.collection.sweep();
  await projects.collection.charge(pledgeId);
  const { paymentIntentId } = (await projects.pledgeRepository.get(pledgeId))!;
  await projects.ledger.recordPayment(paymentIntentId!);
  expect((await projects.campaignRepository.get(campaign.id))?.status).toBe('funded');
  const projectPath = `/api/v1/projects/${project.id}`;
  return {
    ...testApp,
    call,
    ada,
    grace,
    project,
    campaign,
    pledgeId,
    projectPath,
    path: `${projectPath}/cancel-request`,
  };
}

async function problemOf(response: Response, status: number): Promise<Problem> {
  expect(response.status).toBe(status);
  expect(response.headers.get('content-type')).toBe('application/problem+json');
  return (await response.json()) as Problem;
}

interface CancelRequestBody {
  readonly id: string;
  readonly [field: string]: unknown;
}

describe('cancel request routes', () => {
  it('ask, read and approve a request, which cancels the project and its campaign', async () => {
    const { call, clock, path, projectPath, ada, grace, project, campaign } = await setup();
    expect((await problemOf(await call('GET', path, 'ada'), 404)).code).toBe(
      'cancel_request_not_found',
    );
    const at = clock.now().toISOString();

    const asked = await call('POST', path, 'ada', { reason: '  Our lead left the film. ' });
    expect(asked.status).toBe(201);
    const body = (await asked.json()) as CancelRequestBody;
    expect(body).toEqual({
      id: expect.any(String) as string,
      projectId: project.id,
      requestedBy: ada.userId,
      reason: 'Our lead left the film.',
      status: 'open',
      approvals: [{ userId: ada.userId, at }],
      awaiting: [grace.userId],
      decidedBy: null,
      decidedAt: null,
      lapseReason: null,
      createdAt: at,
      updatedAt: at,
      version: 1,
    });
    const read = await call('GET', path, 'grace');
    expect(read.status).toBe(200);
    expect(await read.json()).toEqual(body);

    clock.advance({ hours: 1 });
    const later = clock.now().toISOString();
    const approved = await call('POST', `${path}/approve`, 'grace', { requestId: body.id });
    expect(approved.status).toBe(200);
    const done = {
      ...body,
      status: 'approved',
      approvals: [
        { userId: ada.userId, at },
        { userId: grace.userId, at: later },
      ],
      awaiting: [],
      decidedBy: grace.userId,
      decidedAt: later,
      updatedAt: later,
      version: 3,
    };
    expect(await approved.json()).toEqual(done);
    expect(await (await call('GET', path, 'ada')).json()).toEqual(done);

    expect(await (await call('GET', projectPath, 'grace')).json()).toMatchObject({
      status: 'cancelled',
      cancelledAt: later,
    });
    expect(await (await call('GET', `${projectPath}/campaign`, 'grace')).json()).toMatchObject({
      id: campaign.id,
      status: 'cancelled',
      endedBy: grace.userId,
      endedAt: later,
    });
    const closed = await call('POST', path, 'ada', { reason: 'Again.' });
    expect((await problemOf(closed, 409)).code).toBe('project_cancelled');
  });

  it('decline and withdraw a request, by the rules', async () => {
    const { call, path } = await setup();
    const empty = await call('POST', path, 'ada', { reason: ' ' });
    expect(await problemOf(empty, 422)).toMatchObject({
      code: 'cancel_request_invalid',
      errors: [expect.objectContaining({ path: 'reason', code: 'reason_empty' })],
    });
    expect((await call('POST', path, 'ada', {})).status).toBe(400);
    expect((await call('POST', path, 'ada', { reason: 'Stop.', extra: true })).status).toBe(400);
    expect(
      (await problemOf(await call('POST', path, 'grace', { reason: 'Stop.' }), 403)).code,
    ).toBe('not_allowed');

    const first = (await (
      await call('POST', path, 'ada', { reason: 'We stopped.' })
    ).json()) as CancelRequestBody;
    const decision = { requestId: first.id };
    expect((await problemOf(await call('POST', path, 'ada', { reason: 'Again.' }), 409)).code).toBe(
      'cancel_request_open',
    );
    expect(
      (await problemOf(await call('POST', `${path}/decline`, 'ada', decision), 409)).code,
    ).toBe('own_request');
    expect(
      (await problemOf(await call('POST', `${path}/withdraw`, 'grace', decision), 403)).code,
    ).toBe('not_allowed');
    const unknown = { requestId: '00000000-0000-7000-8000-000000000000' };
    expect(
      (await problemOf(await call('POST', `${path}/approve`, 'grace', unknown), 404)).code,
    ).toBe('cancel_request_not_found');
    expect((await call('POST', `${path}/approve`, 'grace', { requestId: 'one' })).status).toBe(400);

    const declined = await call('POST', `${path}/decline`, 'grace', decision);
    expect(declined.status).toBe(200);
    expect(await declined.json()).toMatchObject({ status: 'declined', awaiting: [] });
    expect(
      (await problemOf(await call('POST', `${path}/approve`, 'grace', decision), 409)).code,
    ).toBe('cancel_request_closed');

    const second = (await (
      await call('POST', path, 'ada', { reason: 'We really stopped.' })
    ).json()) as CancelRequestBody;
    const withdrawn = await call('POST', `${path}/withdraw`, 'ada', { requestId: second.id });
    expect(withdrawn.status).toBe(200);
    expect(await withdrawn.json()).toMatchObject({ id: second.id, status: 'withdrawn' });
    expect(await (await call('GET', path, 'grace')).json()).toMatchObject({ id: second.id });
  });

  it('refuse Claude Code: its token works only at /mcp', async () => {
    const { app, call, path } = await setup();
    const issued = await call('POST', '/api/v1/me/tokens', 'ada', { name: 'Studio MacBook' });
    expect(issued.status).toBe(201);
    const { secret } = (await issued.json()) as { secret: string };
    const decision = { requestId: '00000000-0000-7000-8000-000000000000' };

    for (const [method, route, body] of [
      ['GET', path, undefined],
      ['POST', path, { reason: 'Stop.' }],
      ['POST', `${path}/approve`, decision],
      ['POST', `${path}/decline`, decision],
      ['POST', `${path}/withdraw`, decision],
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

  it("show the refunds a cancelled project owes in its ledger, until they're made", async () => {
    const { call, path, projectPath, projects, pledgeId } = await setup();
    const owes = async () =>
      (
        (await (await call('GET', `${projectPath}/ledger`, 'grace')).json()) as {
          refundsOwed: unknown;
        }
      ).refundsOwed;
    expect(await owes()).toEqual([]);

    const { id: requestId } = (await (
      await call('POST', path, 'ada', { reason: 'We stopped.' })
    ).json()) as CancelRequestBody;
    await call('POST', `${path}/approve`, 'grace', { requestId });
    // The sweep settles the campaign and queues the refund, which hasn't run yet.
    await projects.collection.sweep();
    expect(await owes()).toEqual([{ currency: 'usd', cents: 2_500 - cardFee(2_500), backers: 1 }]);

    await projects.collection.refund(pledgeId);
    expect(await owes()).toEqual([]);
  });
});
