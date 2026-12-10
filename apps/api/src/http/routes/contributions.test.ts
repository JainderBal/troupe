import { describe, expect, it } from 'vitest';
import type { Actor } from '../../domain/users.js';
import {
  expireContributionCheckoutJob,
  fundCostJob,
  settleContributionJob,
} from '../../jobs/contributions.js';
import { registerJobs } from '../../jobs/definition.js';
import { createTestApp } from '../../testing/http.js';
import { signedInAs } from '../../testing/identity.js';
import { stubJobServices } from '../../testing/jobs.js';
import { addMember } from '../../testing/projects.js';
import type { Problem } from '../problem.js';

const UNKNOWN = '00000000-0000-7000-8000-000000000000';
const DAY = 24 * 60 * 60_000;
const PATH = '/api/v1/me/contributions';

/**
 * Ada's active project, with Grace in it, and $300 for the studio, half each, that Grace buys:
 * both approved it, and Troupe asked Ada for her half (#43).
 */
async function setup() {
  const testApp = createTestApp();
  const { app, identity, projects, clock } = testApp;
  const call = (method: string, path: string, name: string) =>
    app.request(path, { method, headers: signedInAs(name) });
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
  });
  await projects.terms.accept(grace, project.id, proposal.version);
  await projects.lifecycle.activate(ada, project.id);
  const task = await projects.tasks.create(grace, project.id, { title: 'Book the studio' });
  const { cost } = await projects.costs.propose(grace, project.id, {
    taskId: task.id,
    purpose: 'Studio rental',
    totalCents: 30_000,
    deadline: new Date(clock.now().getTime() + 14 * DAY),
    shares: [
      { userId: ada.userId, amountCents: 15_000 },
      { userId: grace.userId, amountCents: 15_000 },
    ],
  });
  await projects.costs.approve(ada, project.id, cost.id, { version: 1 });
  await registerJobs(
    projects.costJobs,
    [fundCostJob, settleContributionJob, expireContributionCheckoutJob],
    stubJobServices({ contributions: projects.contributions }),
  );
  await projects.costJobs.drain();
  const [share] = await projects.contributionRepository.ofCost(cost.id);
  if (share === undefined) throw new Error('Ada was not asked for her share');
  return { ...testApp, call, ada, grace, project, cost, share };
}

async function problemOf(response: Response, status: number): Promise<Problem> {
  expect(response.status).toBe(status);
  expect(response.headers.get('content-type')).toBe('application/problem+json');
  return (await response.json()) as Problem;
}

describe('contribution routes', () => {
  it('list your own shares, and only yours', async () => {
    const { call, ada, grace, project, cost, share } = await setup();

    const listed = await call('GET', PATH, 'ada');
    expect(listed.status).toBe(200);
    expect(await listed.json()).toEqual({
      items: [
        {
          id: share.id,
          projectId: project.id,
          projectTitle: 'Night Market',
          costId: cost.id,
          purpose: 'Studio rental',
          amountCents: 15_000,
          currency: 'usd',
          deadline: cost.deadline.toISOString(),
          buyerId: grace.userId,
          costStatus: 'funding',
          status: 'requested',
          paidAt: null,
          cancelledAt: null,
          createdAt: share.createdAt.toISOString(),
        },
      ],
      nextCursor: null,
    });
    expect(await (await call('GET', `${PATH}?status=paid`, 'ada')).json()).toEqual({
      items: [],
      nextCursor: null,
    });
    expect(await (await call('GET', PATH, 'grace')).json()).toEqual({
      items: [],
      nextCursor: null,
    });
    expect((await call('GET', `${PATH}?status=owed`, 'ada')).status).toBe(400);
    expect(ada.userId).not.toBe(grace.userId);
  });

  it('open the pay link, never kept, and show who paid on the cost', async () => {
    const { call, projects, project, cost, share, clock } = await setup();

    const opened = await call('POST', `${PATH}/${share.id}/checkout`, 'ada');
    expect(opened.status).toBe(200);
    expect(opened.headers.get('cache-control')).toBe('no-store');
    const sessionId = (await projects.contributionRepository.get(share.id))!.checkoutSessionId!;
    expect(await opened.json()).toEqual({
      url: `https://checkout.stripe.test/c/pay/${sessionId}`,
      expiresAt: new Date(clock.now().getTime() + DAY).toISOString(),
    });

    for (const [name, id] of [
      ['grace', share.id],
      ['ada', UNKNOWN],
    ] as const) {
      const refused = await problemOf(await call('POST', `${PATH}/${id}/checkout`, name), 404);
      expect(refused.code).toBe('contribution_not_found');
    }

    projects.payments!.payCheckout(sessionId);
    await projects.contributions.syncCheckout(sessionId);
    const paid = await problemOf(await call('POST', `${PATH}/${share.id}/checkout`, 'ada'), 409);
    expect(paid.code).toBe('contribution_paid');

    const detail = await call('GET', `/api/v1/projects/${project.id}/costs/${cost.id}`, 'grace');
    expect(detail.status).toBe(200);
    expect(await detail.json()).toMatchObject({
      status: 'funded',
      fundedAt: clock.now().toISOString(),
      contributions: [
        {
          userId: share.userId,
          amountCents: 15_000,
          status: 'paid',
          paidAt: clock.now().toISOString(),
        },
      ],
    });
  });
});
