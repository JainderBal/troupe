import { describe, expect, it } from 'vitest';
import { createTestApp } from '../../testing/http.js';
import { signedInAs } from '../../testing/identity.js';
import { addMember } from '../../testing/projects.js';
import type { Problem } from '../problem.js';

interface ProjectBody {
  id: string;
  title: string;
  version: number;
  role: string;
  [field: string]: unknown;
}

function setup() {
  const testApp = createTestApp();
  const { app } = testApp;
  const call = (method: string, path: string, name: string, body?: unknown, version?: string) =>
    app.request(path, {
      method,
      headers: {
        ...signedInAs(name),
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...(version === undefined ? {} : { 'If-Match': version }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const create = async (name: string, body: unknown = { title: 'Spring launch' }) => {
    const response = await call('POST', '/api/v1/projects', name, body);
    expect(response.status).toBe(201);
    return (await response.json()) as ProjectBody;
  };
  /** Puts `name` in the project as a member, or as someone still joining (#94). */
  const join = async (projectId: string, name: string, role: 'member' | 'joining' = 'member') => {
    const me = (await (await call('GET', '/api/v1/me', name)).json()) as { id: string };
    await addMember(testApp.projects, projectId, me.id, role);
  };
  return { app, call, create, join };
}

async function problemOf(response: Response): Promise<Problem> {
  expect(response.headers.get('content-type')).toBe('application/problem+json');
  return (await response.json()) as Problem;
}

describe('POST /api/v1/projects', () => {
  it('creates a forming project owned by the caller, with its version as the ETag', async () => {
    const { call } = setup();

    const response = await call('POST', '/api/v1/projects', 'ada', {
      title: 'Spring launch',
      description: 'Two channels, one film.',
      pitchVideoUrl: 'https://www.youtube.com/watch?v=abc123',
      plan: 'Week one: scripts.',
      timezone: 'Europe/London',
    });

    expect(response.status).toBe(201);
    expect(response.headers.get('etag')).toBe('"1"');
    // Exactly these fields: the page and its link are only for owners, at their own route.
    expect(await response.json()).toEqual({
      id: expect.any(String) as string,
      title: 'Spring launch',
      description: 'Two channels, one film.',
      pitchVideoUrl: 'https://www.youtube.com/watch?v=abc123',
      plan: 'Week one: scripts.',
      timezone: 'Europe/London',
      status: 'forming',
      activatedAt: null,
      completedAt: null,
      cancelledAt: null,
      createdBy: expect.any(String) as string,
      createdAt: '2026-02-01T10:00:00.000Z',
      updatedAt: '2026-02-01T10:00:00.000Z',
      version: 1,
      role: 'owner',
    });
  });

  it('answers 422 for broken rules and 400 for a body of the wrong shape', async () => {
    const { call } = setup();
    const invalid = await call('POST', '/api/v1/projects', 'ada', {
      title: ' ',
      pitchVideoUrl: 'http://example.com/pitch',
      timezone: 'Nowhere',
    });
    expect(invalid.status).toBe(422);
    expect((await problemOf(invalid)).errors).toEqual([
      expect.objectContaining({ path: 'title', code: 'title_empty' }),
      expect.objectContaining({ path: 'pitchVideoUrl', code: 'url_not_https' }),
      expect.objectContaining({ path: 'timezone', code: 'timezone_unknown' }),
    ]);
    for (const body of [
      {},
      { title: 'Launch', status: 'active' },
      { title: 7 },
      { title: 'Launch', story: 'The old name.' },
      { title: 'Launch', pageToken: 'mine' },
    ]) {
      const response = await call('POST', '/api/v1/projects', 'ada', body);
      expect(response.status, JSON.stringify(body)).toBe(400);
    }
  });
});

describe('GET /api/v1/projects', () => {
  it("lists the caller's projects newest first, by state, a page at a time", async () => {
    const { call, create, join } = setup();
    const first = await create('ada', { title: 'First' });
    const graces = await create('grace', { title: 'Grace’s' });
    await join(graces.id, 'ada');
    await create('grace', { title: 'Not Ada’s' });

    const page = (await (await call('GET', '/api/v1/projects?limit=1', 'ada')).json()) as {
      items: ProjectBody[];
      nextCursor: string;
    };
    expect(page.items.map(({ title, role }) => [title, role])).toEqual([['Grace’s', 'member']]);
    const rest = await call('GET', `/api/v1/projects?limit=1&cursor=${page.nextCursor}`, 'ada');
    expect(await rest.json()).toEqual({
      items: [expect.objectContaining({ id: first.id, role: 'owner' })],
      nextCursor: null,
    });

    const active = await call('GET', '/api/v1/projects?status=active', 'ada');
    expect(await active.json()).toEqual({ items: [], nextCursor: null });
    expect((await call('GET', '/api/v1/projects?status=archived', 'ada')).status).toBe(400);
  });
});

describe('GET /api/v1/projects/{projectId}', () => {
  it('shows the project to members, and is a 404 to everyone else', async () => {
    const { call, create, join } = setup();
    const created = await create('ada');
    await join(created.id, 'grace');

    const asMember = await call('GET', `/api/v1/projects/${created.id}`, 'grace');
    expect(asMember.status).toBe(200);
    expect(asMember.headers.get('etag')).toBe('"1"');
    expect(await asMember.json()).toEqual({ ...created, role: 'member' });

    const asStranger = await call('GET', `/api/v1/projects/${created.id}`, 'linus');
    expect(asStranger.status).toBe(404);
    expect((await problemOf(asStranger)).code).toBe('project_not_found');
    expect((await call('GET', '/api/v1/projects/not-a-uuid', 'ada')).status).toBe(400);
  });

  it('leaves the plan out for someone still joining (#94)', async () => {
    const { call, create, join } = setup();
    const created = await create('ada', { title: 'Spring launch', plan: 'Shoot in March.' });
    await join(created.id, 'alan', 'joining');

    const asJoining = await call('GET', `/api/v1/projects/${created.id}`, 'alan');
    expect(asJoining.status).toBe(200);
    expect(await asJoining.json()).toEqual({ ...created, plan: null, role: 'joining' });
  });
});

describe('PATCH /api/v1/projects/{projectId}', () => {
  it('changes the project as of the version in If-Match', async () => {
    const { call, create } = setup();
    const created = await create('ada');
    const path = `/api/v1/projects/${created.id}`;

    const response = await call('PATCH', path, 'ada', { title: 'Summer launch' }, '"1"');
    expect(response.status).toBe(200);
    expect(response.headers.get('etag')).toBe('"2"');
    expect(await response.json()).toMatchObject({ title: 'Summer launch', version: 2 });

    const stale = await call('PATCH', path, 'ada', { plan: 'Late.' }, '"1"');
    expect(stale.status).toBe(412);
    expect(await problemOf(stale)).toMatchObject({
      code: 'stale_version',
      details: { currentVersion: 2 },
    });
    expect((await call('PATCH', path, 'ada', { plan: 'No version.' })).status).toBe(400);
    expect((await call('PATCH', path, 'ada', {}, '"2"')).status).toBe(400);
  });

  it("answers 403 to a member, naming the action they can't take", async () => {
    const { call, create, join } = setup();
    const created = await create('ada');
    await join(created.id, 'grace');

    const response = await call(
      'PATCH',
      `/api/v1/projects/${created.id}`,
      'grace',
      { title: 'Mine' },
      '"1"',
    );

    expect(response.status).toBe(403);
    expect(await problemOf(response)).toMatchObject({
      code: 'not_allowed',
      details: { action: 'project.update' },
    });
  });
});

describe('DELETE /api/v1/projects/{projectId}', () => {
  it('deletes a forming project only its owner is in', async () => {
    const { call, create } = setup();
    const created = await create('ada');
    const path = `/api/v1/projects/${created.id}`;

    const response = await call('DELETE', path, 'ada');

    expect(response.status).toBe(204);
    expect((await call('GET', path, 'ada')).status).toBe(404);
  });

  it('answers 409 while anyone else is in the project', async () => {
    const { call, create, join } = setup();
    const created = await create('ada');
    await join(created.id, 'grace');

    const response = await call('DELETE', `/api/v1/projects/${created.id}`, 'ada');

    expect(response.status).toBe(409);
    expect((await problemOf(response)).code).toBe('project_has_members');
  });
});

describe('GET /api/v1/projects/{projectId}/permissions', () => {
  it("returns the caller's role and the actions it allows", async () => {
    const { call, create, join } = setup();
    const created = await create('ada');
    await join(created.id, 'grace');

    const response = await call('GET', `/api/v1/projects/${created.id}/permissions`, 'grace');

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      role: 'member',
      actions: [
        'project.read',
        'workspace.read',
        'project.leave',
        'kit.edit',
        'member.show',
        'member.hide',
        'invite.suggest',
        'terms.propose',
        'terms.respond',
        'task.create',
        'submission.agent_review',
        'task.propose',
        'note.add',
        'message.post',
        'chat.mark_read',
        'asset.add',
        'money.read',
        'campaign.read',
        'cancel_request.read',
        'cancel_request.decide',
        'cost.read',
        'cost.respond',
        'cost.remind',
        'payout.read',
        'payout.respond',
        'offer.read',
        'settle_up.read',
        'settle_up.declare',
      ],
      ownActions: [
        'terms.withdraw',
        'task.update',
        'task.delete',
        'submission.create',
        'submission.withdraw',
        'submission.request_agent_review',
        'submission.escalate',
        'message.edit',
        'message.delete',
        'asset.delete',
        'cancel_request.withdraw',
        'cost.propose',
        'cost.cancel',
        'cost.receipt',
        'settle_up.pay',
        'settle_up.cancel',
      ],
    });
  });

  it('gives someone still joining the project, its terms and leaving (#94)', async () => {
    const { call, create, join } = setup();
    const created = await create('ada');
    await join(created.id, 'alan', 'joining');

    const response = await call('GET', `/api/v1/projects/${created.id}/permissions`, 'alan');

    expect(await response.json()).toEqual({
      role: 'joining',
      actions: [
        'project.read',
        'project.leave',
        'kit.edit',
        'member.hide',
        'terms.propose',
        'terms.respond',
      ],
      ownActions: ['terms.withdraw'],
    });
  });
});
