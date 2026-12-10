import { describe, expect, it } from 'vitest';
import type { Actor } from '../../domain/users.js';
import { pledgeWithCard, readyToBack } from '../../testing/campaigns.js';
import { createTestApp } from '../../testing/http.js';
import { signedInAs } from '../../testing/identity.js';
import { addMember } from '../../testing/projects.js';
import type { Problem } from '../problem.js';

/** 30 days after the test app's clock. */
const DEADLINE = '2026-03-03T10:00:00.000Z';

const DRAFT = {
  goalCents: 100_000,
  deadline: DEADLINE,
  rewards: [{ title: 'Your name in the credits', minimumCents: 2_500, limit: 2 }],
};

/** Ada's project, with Grace in it, and no campaign yet. */
async function setup() {
  const testApp = createTestApp();
  const { app, identity, projects } = testApp;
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
  const path = `/api/v1/projects/${project.id}/campaign`;
  return { ...testApp, call, ada, grace, project, path };
}

async function problemOf(response: Response): Promise<Problem> {
  expect(response.headers.get('content-type')).toBe('application/problem+json');
  return (await response.json()) as Problem;
}

interface CampaignBody {
  readonly rewards: readonly { readonly id: string }[];
  readonly [field: string]: unknown;
}

describe('campaign routes', () => {
  it('drafts the campaign for an owner, with its version as the ETag, and only one', async () => {
    const { call, path, project, ada } = await setup();
    expect((await problemOf(await call('GET', path, 'ada'))).code).toBe('campaign_not_found');

    const response = await call('POST', path, 'ada', DRAFT);

    expect(response.status).toBe(201);
    expect(response.headers.get('etag')).toBe('"1"');
    const body = await response.json();
    expect(body).toEqual({
      id: expect.any(String) as string,
      projectId: project.id,
      status: 'draft',
      goalCents: 100_000,
      // No terms agree a currency yet.
      currency: null,
      deadline: DEADLINE,
      pledgesCloseAt: '2026-03-03T09:00:00.000Z',
      sourceKey: null,
      rewards: [
        {
          id: expect.any(String) as string,
          title: 'Your name in the credits',
          description: null,
          minimumCents: 2_500,
          limit: 2,
          backers: 0,
          pledgedCents: 0,
          held: 0,
        },
      ],
      backers: 0,
      pledgedCents: 0,
      collectedCents: 0,
      referrals: [],
      launchedAt: null,
      launchedBy: null,
      collectUntil: null,
      endedAt: null,
      endedBy: null,
      settledAt: null,
      createdBy: ada.userId,
      createdAt: '2026-02-01T10:00:00.000Z',
      updatedAt: '2026-02-01T10:00:00.000Z',
      version: 1,
    });
    const read = await call('GET', path, 'grace');
    expect(read.headers.get('etag')).toBe('"1"');
    expect(await read.json()).toEqual(body);

    const again = await call('POST', path, 'ada', DRAFT);
    expect(again.status).toBe(409);
    expect((await problemOf(again)).code).toBe('campaign_exists');
  });

  it('changes the draft as of the version in If-Match, then launches it', async () => {
    const { call, path, project, ada, grace, projects, clock } = await setup();
    const created = (await (await call('POST', path, 'ada', DRAFT)).json()) as CampaignBody;
    const changed = {
      ...DRAFT,
      goalCents: 250_000,
      rewards: [{ ...DRAFT.rewards[0], id: created.rewards[0]?.id }],
    };

    expect((await call('PUT', path, 'ada', changed)).status).toBe(400);
    const stale = await call('PUT', path, 'ada', changed, { 'If-Match': '"2"' });
    expect(stale.status).toBe(412);
    expect((await problemOf(stale)).code).toBe('stale_version');
    const put = await call('PUT', path, 'ada', changed, { 'If-Match': '"1"' });
    expect(put.status).toBe(200);
    expect(put.headers.get('etag')).toBe('"2"');
    expect(await put.json()).toMatchObject({
      goalCents: 250_000,
      rewards: [{ id: created.rewards[0]?.id }],
      version: 2,
    });

    const early = await call('POST', `${path}/launch`, 'ada', undefined, { 'If-Match': '"2"' });
    expect(early.status).toBe(409);
    expect((await problemOf(early)).code).toBe('project_not_active');

    await readyToBack(projects, project, ada, grace);
    clock.advance({ hours: 1 });
    const launched = await call('POST', `${path}/launch`, 'ada', undefined, { 'If-Match': '"2"' });
    expect(launched.status).toBe(200);
    expect(launched.headers.get('etag')).toBe('"3"');
    expect(await launched.json()).toMatchObject({
      status: 'live',
      currency: 'usd',
      sourceKey: expect.any(String) as string,
      launchedAt: '2026-02-01T11:00:00.000Z',
      launchedBy: ada.userId,
      version: 3,
    });

    const live = await call('PUT', path, 'ada', changed, { 'If-Match': '"3"' });
    expect(live.status).toBe(409);
    expect((await problemOf(live)).code).toBe('campaign_live');
  });

  it("reports every rule a draft breaks at once, and a deadline that isn't a time as a bad request", async () => {
    const { call, path } = await setup();

    const response = await call('POST', path, 'ada', {
      goalCents: 50,
      deadline: '2026-02-01T12:00:00.000Z',
      rewards: [],
    });

    expect(response.status).toBe(422);
    expect(await problemOf(response)).toMatchObject({
      code: 'campaign_invalid',
      errors: [
        expect.objectContaining({ path: 'goalCents', code: 'goal_invalid' }),
        expect.objectContaining({ path: 'deadline', code: 'deadline_too_soon' }),
      ],
    });
    expect((await call('POST', path, 'ada', { ...DRAFT, deadline: 'soon' })).status).toBe(400);
  });

  it("shows the people in the project what was pledged, per reward and per member's link, and never who", async () => {
    const { call, path, project, ada, grace, projects } = await setup();
    const pageToken = await readyToBack(projects, project, ada, grace);
    await call('POST', path, 'ada', DRAFT);
    await call('POST', `${path}/launch`, 'ada', undefined, { 'If-Match': '"1"' });
    const { campaign } = await projects.campaigns.get(ada, project.id);
    const graceCode = (await projects.membershipRepository.get(project.id, grace.userId))!.refCode;
    await pledgeWithCard(projects, projects.payments!, pageToken, {
      email: 'backer1@example.com',
      amountCents: 3_000,
      rewardId: campaign.rewards[0]?.id,
      ref: graceCode,
    });
    await pledgeWithCard(projects, projects.payments!, pageToken, {
      email: 'backer2@example.com',
      amountCents: 1_000,
    });

    const body = await (await call('GET', path, 'grace')).json();

    expect(body).toMatchObject({
      backers: 2,
      pledgedCents: 4_000,
      rewards: [{ backers: 1, pledgedCents: 3_000, held: 1 }],
      referrals: [
        { refCode: graceCode, userId: grace.userId, backers: 1, pledgedCents: 3_000 },
        { refCode: null, userId: null, backers: 1, pledgedCents: 1_000 },
      ],
    });
    expect(JSON.stringify(body)).not.toContain('@example.com');
  });

  it('cancels the live campaign for an owner, as of the version in If-Match, letting every pledge go', async () => {
    const { call, path, project, ada, grace, projects, clock } = await setup();
    const pageToken = await readyToBack(projects, project, ada, grace);
    await call('POST', path, 'ada', DRAFT);
    await call('POST', `${path}/launch`, 'ada', undefined, { 'If-Match': '"1"' });
    const { pledgeId } = await pledgeWithCard(projects, projects.payments!, pageToken, {
      email: 'backer1@example.com',
      amountCents: 3_000,
    });
    clock.advance({ days: 1 });

    expect((await call('POST', `${path}/cancel`, 'ada')).status).toBe(400);
    const member = await call('POST', `${path}/cancel`, 'grace', undefined, { 'If-Match': '"2"' });
    expect(member.status).toBe(403);
    const stale = await call('POST', `${path}/cancel`, 'ada', undefined, { 'If-Match': '"1"' });
    expect((await problemOf(stale)).code).toBe('stale_version');

    const cancelled = await call('POST', `${path}/cancel`, 'ada', undefined, { 'If-Match': '"2"' });
    expect(cancelled.status).toBe(200);
    expect(cancelled.headers.get('etag')).toBe('"3"');
    expect(await cancelled.json()).toMatchObject({
      status: 'cancelled',
      backers: 0,
      pledgedCents: 0,
      collectedCents: 0,
      collectUntil: null,
      endedAt: '2026-02-02T10:00:00.000Z',
      endedBy: ada.userId,
      settledAt: null,
      version: 3,
    });
    expect((await projects.pledgeRepository.get(pledgeId))?.status).toBe('released');

    const again = await call('POST', `${path}/cancel`, 'ada', undefined, { 'If-Match': '"3"' });
    expect(again.status).toBe(409);
    expect((await problemOf(again)).code).toBe('campaign_not_live');
    // Its page shows how it ended.
    expect((await call('GET', path, 'grace')).status).toBe(200);
  });
});
