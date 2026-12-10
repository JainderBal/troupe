import { describe, expect, it } from 'vitest';
import { encodeCursor } from '../../domain/pagination.js';
import { createTestApp } from '../../testing/http.js';
import { signedInAs } from '../../testing/identity.js';
import type { Problem } from '../problem.js';

interface ActivityBody {
  id: string;
  projectId: string;
  type: string;
  actor: { userId: string; displayName: string; handle: string | null } | null;
  via: string;
  object: { kind: string; id: string } | null;
  data: Record<string, unknown>;
  audience: { kind: string; userIds?: string[] };
  createdAt: string;
}

interface ActivityPageBody {
  items: ActivityBody[];
  nextCursor: string | null;
}

async function setup() {
  const testApp = createTestApp();
  const { app, clock } = testApp;
  const call = (method: string, path: string, name: string, body?: unknown, version?: number) =>
    app.request(path, {
      method,
      headers: {
        ...signedInAs(name),
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...(version === undefined ? {} : { 'If-Match': `"${version}"` }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const me = async (name: string) =>
    (await (await call('GET', '/api/v1/me', name)).json()) as { id: string; version: number };
  const created = await call('POST', '/api/v1/projects', 'ada', { title: 'Spring launch' });
  const { id: projectId } = (await created.json()) as { id: string };
  const project = `/api/v1/projects/${projectId}`;
  const { id: ada } = await me('ada');
  // Grace takes a handle, is invited by it and accepts: she is joining (#94).
  const { id: grace, version } = await me('grace');
  clock.advance({ minutes: 1 });
  expect(
    (await call('PATCH', '/api/v1/me/profile', 'grace', { handle: 'grace' }, version)).status,
  ).toBe(200);
  const invited = await call('POST', `${project}/invitations`, 'ada', { handle: 'grace' });
  const { id: invitationId } = (await invited.json()) as { id: string };
  clock.advance({ minutes: 1 });
  expect((await call('POST', `/api/v1/invitations/${invitationId}/accept`, 'grace')).status).toBe(
    200,
  );
  await testApp.projects.relayActivity();
  const activity = async (name: string, query = '') => {
    const response = await call('GET', `${project}/activity${query}`, name);
    expect(response.status).toBe(200);
    return (await response.json()) as ActivityPageBody;
  };
  return { ...testApp, call, project, projectId, ada, grace, invitationId, activity };
}

async function problemOf(response: Response): Promise<Problem> {
  expect(response.headers.get('content-type')).toBe('application/problem+json');
  return (await response.json()) as Problem;
}

describe('activity routes', () => {
  it("lists the project's activity newest first, as each member may see it", async () => {
    const { activity, call, project, projects, projectId, ada, grace, invitationId } =
      await setup();

    const owners = await activity('ada');
    expect(owners.items.map(({ type }) => type)).toEqual([
      'member.joining',
      'invitation.accepted',
      'invitation.sent',
      'project.created',
    ]);
    expect(owners.nextCursor).toBeNull();
    const joining = owners.items[0]!;
    const membershipId = joining.object?.id;
    expect(joining).toEqual({
      id: joining.id,
      projectId,
      type: 'member.joining',
      actor: { userId: grace, displayName: 'grace', handle: 'grace', avatarUrl: null },
      via: 'web',
      object: { kind: 'membership', id: membershipId },
      data: { membershipId, userId: grace, invitationId },
      audience: { kind: 'everyone' },
      createdAt: '2026-02-01T10:02:00.000Z',
    });
    expect(membershipId).toMatch(/^[0-9a-f-]{36}$/);
    expect(owners.items.find(({ type }) => type === 'invitation.sent')).toMatchObject({
      actor: { userId: ada },
      object: { kind: 'invitation', id: invitationId },
      audience: { kind: 'owners' },
    });

    // Grace reads the feed once terms that name her are agreed (#94).
    const refused = await call('GET', `${project}/activity`, 'grace');
    expect(refused.status).toBe(403);
    expect((await problemOf(refused)).code).toBe('not_allowed');
    const proposals = `${project}/terms/proposals`;
    const split = [
      { userId: ada, bps: 5_000 },
      { userId: grace, bps: 5_000 },
    ];
    expect((await call('POST', proposals, 'ada', { deliverables: [], split })).status).toBe(201);
    expect((await call('POST', `${proposals}/1/accept`, 'grace')).status).toBe(200);
    await projects.relayActivity();

    const members = await activity('grace');
    expect(members.items.map(({ type }) => type)).toEqual([
      'member.joined',
      'agreement.created',
      'terms.accepted',
      'terms.member_accepted',
      'terms.proposed',
      'member.joining',
      'invitation.accepted',
      'project.created',
    ]);
  });

  it('pages with the cursor and narrows by type, subject and person', async () => {
    const { activity, grace } = await setup();

    const first = await activity('ada', '?limit=3');
    expect(first.items).toHaveLength(3);
    const rest = await activity('ada', `?limit=3&cursor=${first.nextCursor!}`);
    expect(rest.items.map(({ type }) => type)).toEqual(['project.created']);
    expect(rest.nextCursor).toBeNull();

    const types = async (query: string) =>
      (await activity('ada', query)).items.map(({ type }) => type);
    expect(await types('?type=invitation')).toEqual(['invitation.accepted', 'invitation.sent']);
    expect(await types('?type=invitation.sent')).toEqual(['invitation.sent']);
    expect(await types(`?actorId=${grace}`)).toEqual(['member.joining', 'invitation.accepted']);
    expect(await types(`?type=member&actorId=${grace}`)).toEqual(['member.joining']);
  });

  it('refuses filters and cursors it cannot use', async () => {
    const { call, project } = await setup();

    for (const query of [
      '?type=Terms',
      '?type=terms.*',
      `?type=${'a'.repeat(101)}`,
      '?actorId=ada',
    ]) {
      const response = await call('GET', `${project}/activity${query}`, 'ada');
      expect(response.status).toBe(400);
      expect((await problemOf(response)).code).toBe('invalid_request');
    }
    const cursor = encodeCursor(['2026-02-01T10:00:00Z', '00000000-0000-7000-8000-000000000001']);
    const stale = await call('GET', `${project}/activity?cursor=${cursor}`, 'ada');
    expect(stale.status).toBe(422);
    expect((await problemOf(stale)).code).toBe('invalid_cursor');
  });

  it('hides the activity of a project from everyone outside it', async () => {
    const { call, project } = await setup();

    const response = await call('GET', `${project}/activity`, 'linus');
    expect(response.status).toBe(404);
    expect((await problemOf(response)).code).toBe('project_not_found');
  });
});
