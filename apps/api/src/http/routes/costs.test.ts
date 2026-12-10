import { describe, expect, it } from 'vitest';
import type { Actor } from '../../domain/users.js';
import { fundCostJob } from '../../jobs/contributions.js';
import { releaseCostJob } from '../../jobs/costs.js';
import { registerJobs } from '../../jobs/definition.js';
import { createTestApp } from '../../testing/http.js';
import { signedInAs } from '../../testing/identity.js';
import { stubJobServices } from '../../testing/jobs.js';
import { addMember } from '../../testing/projects.js';
import type { Problem } from '../problem.js';

const UNKNOWN = '00000000-0000-7000-8000-000000000000';
const DAY = 24 * 60 * 60_000;

/** Ada's active project, with Grace in it, and Grace's task: booking the studio. */
async function setup() {
  const testApp = createTestApp();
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
      { userId: ada.userId, bps: 5_000 },
      { userId: grace.userId, bps: 5_000 },
    ],
  });
  await projects.terms.accept(grace, project.id, proposal.version);
  await projects.lifecycle.activate(ada, project.id);
  const task = await projects.tasks.create(grace, project.id, { title: 'Book the studio' });
  const deadline = new Date(clock.now().getTime() + 14 * DAY).toISOString();
  /** $300 for the studio, half each. */
  const studio = {
    taskId: task.id,
    purpose: 'Studio rental',
    totalCents: 30_000,
    deadline,
    shares: [
      { userId: ada.userId, amountCents: 15_000 },
      { userId: grace.userId, amountCents: 15_000 },
    ],
  };
  return {
    ...testApp,
    call,
    ada,
    grace,
    project,
    task,
    deadline,
    studio,
    path: `/api/v1/projects/${project.id}/costs`,
  };
}

async function problemOf(response: Response, status: number): Promise<Problem> {
  expect(response.status).toBe(status);
  expect(response.headers.get('content-type')).toBe('application/problem+json');
  return (await response.json()) as Problem;
}

interface CostBody {
  readonly id: string;
  readonly version: number;
  readonly [field: string]: unknown;
}

describe('cost routes', () => {
  it('propose, read, counter and approve a cost', async () => {
    const { call, clock, path, ada, grace, project, task, deadline, studio } = await setup();
    const at = clock.now().toISOString();

    const proposed = await call('POST', path, 'grace', {
      ...studio,
      purpose: '  Studio rental ',
      receiptRequired: false,
    });
    expect(proposed.status).toBe(201);
    const body = (await proposed.json()) as CostBody;
    expect(body).toEqual({
      id: expect.any(String) as string,
      projectId: project.id,
      taskId: task.id,
      proposedBy: grace.userId,
      purpose: 'Studio rental',
      totalCents: 30_000,
      currency: 'usd',
      deadline,
      buyerId: grace.userId,
      receiptRequired: false,
      shares: studio.shares,
      version: 1,
      versionBy: grace.userId,
      approvals: [{ userId: grace.userId, at }],
      awaiting: [ada.userId],
      status: 'open',
      decidedBy: null,
      decidedAt: null,
      reason: null,
      lapseReason: null,
      fundedAt: null,
      releaseHeldAt: null,
      releasedAt: null,
      receipt: null,
      receiptRemindedAt: null,
      refundedAt: null,
      createdAt: at,
      updatedAt: at,
    });
    const read = await call('GET', `${path}/${body.id}`, 'ada');
    expect(read.status).toBe(200);
    expect(await read.json()).toEqual({ ...body, contributions: [] });
    const listed = await call('GET', path, 'ada');
    expect(listed.status).toBe(200);
    expect(await listed.json()).toEqual({ items: [body], nextCursor: null });

    clock.advance({ hours: 1 });
    const later = clock.now().toISOString();
    const countered = await call('POST', `${path}/${body.id}/counter`, 'ada', {
      basedOnVersion: 1,
      shares: [
        { userId: ada.userId, bps: 2_500 },
        { userId: grace.userId, bps: 7_500 },
      ],
    });
    expect(countered.status).toBe(200);
    const second = {
      ...body,
      shares: [
        { userId: ada.userId, amountCents: 7_500 },
        { userId: grace.userId, amountCents: 22_500 },
      ],
      version: 2,
      versionBy: ada.userId,
      approvals: [{ userId: ada.userId, at: later }],
      awaiting: [grace.userId],
      updatedAt: later,
    };
    expect(await countered.json()).toEqual(second);

    clock.advance({ minutes: 5 });
    const last = clock.now().toISOString();
    const approved = await call('POST', `${path}/${body.id}/approve`, 'grace', { version: 2 });
    expect(approved.status).toBe(200);
    const done = {
      ...second,
      approvals: [
        { userId: ada.userId, at: later },
        { userId: grace.userId, at: last },
      ],
      awaiting: [],
      status: 'approved',
      decidedBy: grace.userId,
      decidedAt: last,
      updatedAt: last,
    };
    expect(await approved.json()).toEqual(done);
    expect(await (await call('GET', `${path}?status=approved`, 'grace')).json()).toEqual({
      items: [done],
      nextCursor: null,
    });
    expect(await (await call('GET', `${path}?status=open`, 'grace')).json()).toEqual({
      items: [],
      nextCursor: null,
    });

    const cancelled = await call('POST', `${path}/${body.id}/cancel`, 'grace', {
      reason: 'We borrowed a studio.',
    });
    expect(cancelled.status).toBe(200);
    expect(await cancelled.json()).toMatchObject({
      status: 'cancelled',
      decidedBy: grace.userId,
      reason: 'We borrowed a studio.',
      lapseReason: null,
      awaiting: [],
    });
  });

  it('refuse a cost or an answer outside the rules', async () => {
    const { call, path, ada, grace, studio } = await setup();
    const incomplete = await call('POST', path, 'grace', {
      ...studio,
      shares: [{ userId: grace.userId, amountCents: 30_000 }],
    });
    expect(await problemOf(incomplete, 422)).toMatchObject({
      code: 'cost_invalid',
      errors: [expect.objectContaining({ path: 'shares', code: 'shares_incomplete' })],
    });
    const both = await call('POST', path, 'grace', {
      ...studio,
      shares: [
        { userId: ada.userId, amountCents: 15_000, bps: 5_000 },
        { userId: grace.userId, amountCents: 15_000 },
      ],
    });
    expect(await problemOf(both, 422)).toMatchObject({
      errors: [expect.objectContaining({ path: 'shares.0', code: 'share_amount_or_bps' })],
    });
    for (const broken of [
      { ...studio, extra: true },
      { ...studio, deadline: 'next week' },
      { ...studio, totalCents: 300.5 },
      { ...studio, taskId: 'one' },
      { taskId: studio.taskId, purpose: 'Studio rental' },
    ]) {
      expect((await call('POST', path, 'grace', broken)).status, JSON.stringify(broken)).toBe(400);
    }
    expect((await problemOf(await call('POST', path, 'ada', studio), 403)).code).toBe(
      'not_allowed',
    );
    expect(
      (await problemOf(await call('POST', path, 'grace', { ...studio, taskId: UNKNOWN }), 404))
        .code,
    ).toBe('task_not_found');

    const { id } = (await (await call('POST', path, 'grace', studio)).json()) as CostBody;
    expect((await problemOf(await call('GET', `${path}/${UNKNOWN}`, 'ada'), 404)).code).toBe(
      'cost_not_found',
    );
    expect((await call('GET', `${path}/one`, 'ada')).status).toBe(400);
    expect((await call('GET', `${path}?status=paused`, 'ada')).status).toBe(400);
    expect(
      (await call('POST', `${path}/${id}/counter`, 'ada', { basedOnVersion: 1, extra: 1 })).status,
    ).toBe(400);
    const unchanged = await call('POST', `${path}/${id}/counter`, 'ada', {
      basedOnVersion: 1,
      purpose: 'Studio rental',
    });
    expect(await problemOf(unchanged, 422)).toMatchObject({
      code: 'cost_invalid',
      errors: [expect.objectContaining({ path: 'basedOnVersion', code: 'counter_unchanged' })],
    });
    const own = await call('POST', `${path}/${id}/decline`, 'grace', {
      version: 1,
      reason: 'Never mind.',
    });
    expect((await problemOf(own, 409)).code).toBe('own_version');
    await call('POST', `${path}/${id}/counter`, 'ada', { basedOnVersion: 1, purpose: 'Stage' });
    const superseded = await call('POST', `${path}/${id}/approve`, 'grace', { version: 1 });
    expect(await problemOf(superseded, 409)).toMatchObject({
      code: 'cost_version_superseded',
      details: { version: 2 },
    });
    const noReason = await call('POST', `${path}/${id}/decline`, 'grace', {
      version: 2,
      reason: ' ',
    });
    expect((await problemOf(noReason, 422)).code).toBe('cost_reason_invalid');
    const declined = await call('POST', `${path}/${id}/decline`, 'grace', {
      version: 2,
      reason: 'We can borrow one.',
    });
    expect(declined.status).toBe(200);
    expect(await declined.json()).toMatchObject({
      status: 'declined',
      decidedBy: grace.userId,
      reason: 'We can borrow one.',
      awaiting: [],
    });
    const ended = await call('POST', `${path}/${id}/cancel`, 'ada', { reason: 'Gone.' });
    expect(await problemOf(ended, 409)).toMatchObject({
      code: 'cost_ended',
      details: { status: 'declined' },
    });
  });

  it('refuse Claude Code: its token works only at /mcp', async () => {
    const { app, call, path, studio } = await setup();
    const issued = await call('POST', '/api/v1/me/tokens', 'grace', { name: 'Studio MacBook' });
    expect(issued.status).toBe(201);
    const { secret } = (await issued.json()) as { secret: string };
    const cost = `${path}/${UNKNOWN}`;

    for (const [method, route, body] of [
      ['GET', path, undefined],
      ['GET', cost, undefined],
      ['POST', path, studio],
      ['POST', `${cost}/counter`, { basedOnVersion: 1, purpose: 'Stage' }],
      ['POST', `${cost}/approve`, { version: 1 }],
      ['POST', `${cost}/decline`, { version: 1, reason: 'No.' }],
      ['POST', `${cost}/cancel`, { reason: 'No.' }],
      ['POST', `${cost}/receipt`, { spentCents: 0 }],
      ['GET', `${cost}/history`, undefined],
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

  it("show a cost's receipt once its money is released, and read its history", async () => {
    const { call, clock, path, ada, grace, project, projects, studio } = await setup();
    await registerJobs(
      projects.costJobs,
      [fundCostJob, releaseCostJob],
      stubJobServices({
        contributions: projects.contributions,
        costReleases: projects.costReleases,
      }),
    );
    // Grace buys the studio and pays for all of it: nobody owes a share.
    const proposed = await call('POST', path, 'grace', {
      ...studio,
      shares: [
        { userId: ada.userId, amountCents: 0 },
        { userId: grace.userId, amountCents: 30_000 },
      ],
    });
    const { id } = (await proposed.json()) as CostBody;
    const receiptPath = `${path}/${id}/receipt`;
    const early = await call('POST', receiptPath, 'grace', { assetId: null, spentCents: 0 });
    expect(await problemOf(early, 409)).toMatchObject({
      code: 'cost_not_released',
      details: { status: 'open' },
    });

    clock.advance({ minutes: 1 });
    expect((await call('POST', `${path}/${id}/approve`, 'ada', { version: 1 })).status).toBe(200);
    await projects.costJobs.drain();
    const released = (await (await call('GET', `${path}/${id}`, 'ada')).json()) as CostBody;
    expect(released).toMatchObject({
      status: 'released',
      releasedAt: clock.now().toISOString(),
      receipt: null,
    });

    const bytes = new Uint8Array(64);
    bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const ticket = await projects.assets.requestUpload(grace, project.id, {
      filename: 'receipt.png',
      size: bytes.length,
    });
    await projects.storage.upload(ticket.upload, bytes);
    const file = await projects.assets.complete(grace, project.id, ticket.asset.id);

    // Only its buyer shows it, as the rules say.
    const byAda = await call('POST', receiptPath, 'ada', { assetId: file.id, spentCents: 1 });
    expect((await problemOf(byAda, 403)).code).toBe('not_allowed');
    for (const broken of [
      { assetId: file.id, spentCents: 1, extra: true },
      { assetId: 'one', spentCents: 1 },
      { assetId: file.id, spentCents: 1.5 },
      { assetId: file.id },
    ]) {
      expect(
        (await call('POST', receiptPath, 'grace', broken)).status,
        JSON.stringify(broken),
      ).toBe(400);
    }
    const invalid = await call('POST', receiptPath, 'grace', { spentCents: -1, note: ' ' });
    expect(await problemOf(invalid, 422)).toMatchObject({
      code: 'cost_receipt_invalid',
      errors: [
        expect.objectContaining({ path: 'assetId', code: 'receipt_missing' }),
        expect.objectContaining({ path: 'spentCents', code: 'spent_invalid' }),
        expect.objectContaining({ path: 'note', code: 'note_invalid' }),
      ],
    });
    const elsewhere = await call('POST', receiptPath, 'grace', { assetId: UNKNOWN, spentCents: 1 });
    expect((await problemOf(elsewhere, 404)).code).toBe('asset_not_found');

    clock.advance({ hours: 1 });
    const shown = await call('POST', receiptPath, 'grace', {
      assetId: file.id,
      spentCents: 29_000,
      note: 'Paid at the door.',
    });
    expect(shown.status).toBe(200);
    // The cost as a write returns it: without its shares.
    expect(await shown.json()).toEqual({
      ...released,
      contributions: undefined,
      status: 'completed',
      receipt: {
        assetId: file.id,
        spentCents: 29_000,
        note: 'Paid at the door.',
        at: clock.now().toISOString(),
      },
      updatedAt: clock.now().toISOString(),
    });
    const again = await call('POST', receiptPath, 'grace', { assetId: null, spentCents: 0 });
    expect(await problemOf(again, 409)).toMatchObject({
      code: 'cost_not_released',
      details: { status: 'completed' },
    });

    const history = await call('GET', `${path}/${id}/history`, 'ada');
    expect(history.status).toBe(200);
    const { items } = (await history.json()) as { items: Record<string, unknown>[] };
    expect(
      items.map(({ from, to, by, rule, details }) => ({ from, to, by, rule, details })),
    ).toEqual([
      {
        from: null,
        to: 'open',
        by: { userId: grace.userId, via: 'web' },
        rule: null,
        details: { totalCents: 30_000 },
      },
      {
        from: 'open',
        to: 'approved',
        by: { userId: ada.userId, via: 'web' },
        rule: null,
        details: {},
      },
      { from: 'approved', to: 'funded', by: null, rule: 'nothing_owed', details: {} },
      { from: 'funded', to: 'released', by: null, rule: 'released', details: { shares: 0 } },
      {
        from: 'released',
        to: 'completed',
        by: { userId: grace.userId, via: 'web' },
        rule: null,
        details: { spentCents: 29_000, withFile: true },
      },
    ]);
    expect(items[4]).toMatchObject({
      id: expect.any(String) as string,
      version: 1,
      at: clock.now().toISOString(),
    });
    expect(
      (await problemOf(await call('GET', `${path}/${UNKNOWN}/history`, 'ada'), 404)).code,
    ).toBe('cost_not_found');
    expect((await call('GET', `${path}/one/history`, 'ada')).status).toBe(400);
  });
});
