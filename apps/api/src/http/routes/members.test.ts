import { describe, expect, it } from 'vitest';
import { createTestApp } from '../../testing/http.js';
import { signedInAs } from '../../testing/identity.js';
import { addMember } from '../../testing/projects.js';
import type { Problem } from '../problem.js';

interface MemberBody {
  id: string;
  userId: string;
  role: string;
  roleId: string | null;
  displayName: string;
  showOnPage: boolean;
}

async function setup() {
  const testApp = createTestApp();
  const { app } = testApp;
  const call = (method: string, path: string, name: string, body?: unknown) =>
    app.request(path, {
      method,
      headers: {
        ...signedInAs(name),
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const created = await call('POST', '/api/v1/projects', 'ada', { title: 'Spring launch' });
  const { id: projectId } = (await created.json()) as { id: string };
  /** Puts `name` in the project and returns their membership id. */
  const join = async (
    name: string,
    role: 'owner' | 'member' | 'joining' = 'member',
    roleId: string | null = null,
  ) => {
    const me = (await (await call('GET', '/api/v1/me', name)).json()) as { id: string };
    return (await addMember(testApp.projects, projectId, me.id, role, roleId)).id;
  };
  const members = async (name = 'ada') => {
    const response = await call('GET', `/api/v1/projects/${projectId}/members`, name);
    expect(response.status).toBe(200);
    return ((await response.json()) as { items: MemberBody[] }).items;
  };
  /** Marks the project done, as if its team had shipped it (activating needs terms agreed). */
  const finish = async () => {
    const project = await testApp.projects.projectRepository.get(projectId);
    if (project === null) throw new Error('the project is gone');
    await testApp.projects.projectRepository.update({ ...project, status: 'done' });
  };
  const base = `/api/v1/projects/${projectId}`;
  return { call, join, members, finish, base };
}

async function problemOf(response: Response): Promise<Problem> {
  expect(response.headers.get('content-type')).toBe('application/problem+json');
  return (await response.json()) as Problem;
}

describe('GET /api/v1/projects/{projectId}/members', () => {
  it('lists members with public user fields, earliest joined first', async () => {
    const { join, members } = await setup();
    await join('grace');

    expect(await members('grace')).toEqual([
      {
        id: expect.any(String) as string,
        userId: expect.any(String) as string,
        role: 'owner',
        roleId: null,
        joinedAt: '2026-02-01T10:00:00.000Z',
        displayName: 'ada',
        handle: null,
        avatarUrl: null,
        showOnPage: false,
        // No agreement is in force yet, so the terms pay nobody.
        payoutReady: null,
      },
      expect.objectContaining({ role: 'member', displayName: 'grace', payoutReady: null }),
    ]);
  });
});

describe('PATCH /api/v1/projects/{projectId}/members/{memberId}', () => {
  it("changes a member's role", async () => {
    const { call, join, base } = await setup();
    const graceId = await join('grace');

    const response = await call('PATCH', `${base}/members/${graceId}`, 'ada', { role: 'owner' });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ id: graceId, role: 'owner' });
  });

  it('answers 409 when the last owner would step down, and 400 to an unknown role', async () => {
    const { call, members, base } = await setup();
    const [ada] = await members();

    const response = await call('PATCH', `${base}/members/${ada!.id}`, 'ada', { role: 'member' });
    expect(response.status).toBe(409);
    expect((await problemOf(response)).code).toBe('last_owner');
    const unknown = await call('PATCH', `${base}/members/${ada!.id}`, 'ada', { role: 'admin' });
    expect(unknown.status).toBe(400);
  });

  it('leaves someone still joining to the terms: 409, and 400 to making anyone joining (#94)', async () => {
    const { call, join, base } = await setup();
    const alanId = await join('alan', 'joining');

    const promoted = await call('PATCH', `${base}/members/${alanId}`, 'ada', { role: 'member' });
    expect(promoted.status).toBe(409);
    expect((await problemOf(promoted)).code).toBe('member_joining');
    const demoted = await call('PATCH', `${base}/members/${alanId}`, 'ada', { role: 'joining' });
    expect(demoted.status).toBe(400);
  });
});

describe('DELETE /api/v1/projects/{projectId}/members/{memberId}', () => {
  it('removes a member, and answers 404 for one not in the project', async () => {
    const { call, join, members, base } = await setup();
    const graceId = await join('grace');

    expect((await call('DELETE', `${base}/members/${graceId}`, 'ada')).status).toBe(204);
    expect((await members()).map(({ displayName }) => displayName)).toEqual(['ada']);
    const again = await call('DELETE', `${base}/members/${graceId}`, 'ada');
    expect(again.status).toBe(404);
    expect((await problemOf(again)).code).toBe('member_not_found');
  });
});

describe('POST /api/v1/projects/{projectId}/leave', () => {
  it('lets a member leave, after which the project is a 404 to them', async () => {
    const { call, join, base } = await setup();
    await join('grace');

    expect((await call('POST', `${base}/leave`, 'grace')).status).toBe(204);
    expect((await call('GET', base, 'grace')).status).toBe(404);
    const owner = await call('POST', `${base}/leave`, 'ada');
    expect(owner.status).toBe(409);
    expect((await problemOf(owner)).code).toBe('last_owner');
  });
});

describe('POST /api/v1/projects/{projectId}/transfer-ownership', () => {
  it('hands the project over and returns the members', async () => {
    const { call, join, base } = await setup();
    const graceId = await join('grace');

    const response = await call('POST', `${base}/transfer-ownership`, 'ada', { memberId: graceId });

    expect(response.status).toBe(200);
    const { items } = (await response.json()) as { items: MemberBody[] };
    expect(items.map(({ displayName, role }) => [displayName, role])).toEqual([
      ['ada', 'member'],
      ['grace', 'owner'],
    ]);
  });

  it('answers 409 for handing it to someone still joining (#94)', async () => {
    const { call, join, base } = await setup();
    const alanId = await join('alan', 'joining');
    const response = await call('POST', `${base}/transfer-ownership`, 'ada', { memberId: alanId });
    expect(response.status).toBe(409);
    expect((await problemOf(response)).code).toBe('member_joining');
  });

  it('answers 422 for handing it to yourself', async () => {
    const { call, members, base } = await setup();
    const [ada] = await members();
    const response = await call('POST', `${base}/transfer-ownership`, 'ada', { memberId: ada!.id });
    expect(response.status).toBe(422);
    expect((await problemOf(response)).code).toBe('transfer_to_self');
  });
});

describe('PATCH /api/v1/projects/{projectId}/members/me', () => {
  it('puts the caller on the project page and takes them off it', async () => {
    const { call, join, members, base } = await setup();
    const graceId = await join('grace');

    const shown = await call('PATCH', `${base}/members/me`, 'grace', { showOnPage: true });
    expect(shown.status).toBe(200);
    expect(await shown.json()).toMatchObject({
      id: graceId,
      displayName: 'grace',
      showOnPage: true,
    });
    expect(
      (await members()).map(({ displayName, showOnPage }) => [displayName, showOnPage]),
    ).toEqual([
      ['ada', false],
      ['grace', true],
    ]);

    const hidden = await call('PATCH', `${base}/members/me`, 'grace', { showOnPage: false });
    expect(await hidden.json()).toMatchObject({ id: graceId, showOnPage: false });
  });

  it('answers 400 to anything but the choice, and is never taken for a member id', async () => {
    const { call, join, base } = await setup();
    await join('grace');

    for (const body of [
      {},
      { showOnPage: 'yes' },
      { showOnPage: true, role: 'owner' },
      { role: 'owner' },
    ]) {
      const response = await call('PATCH', `${base}/members/me`, 'grace', body);
      expect(response.status).toBe(400);
      expect((await problemOf(response)).code).toBe('invalid_request');
    }
  });

  it('answers 409 to going on the page of a done project, but takes people off it', async () => {
    const { call, join, finish, base } = await setup();
    await join('grace');
    await call('PATCH', `${base}/members/me`, 'grace', { showOnPage: true });
    await finish();

    const shown = await call('PATCH', `${base}/members/me`, 'ada', { showOnPage: true });
    expect(shown.status).toBe(409);
    expect((await problemOf(shown)).code).toBe('project_done');
    const hidden = await call('PATCH', `${base}/members/me`, 'grace', { showOnPage: false });
    expect(hidden.status).toBe(200);
  });
});

describe('GET /api/v1/projects/{projectId}/members/me', () => {
  it('says whether the caller is still joining, and the role they were picked for (#94)', async () => {
    const { call, join, base } = await setup();
    const opened = await call('POST', `${base}/roles`, 'ada', {
      title: 'Editor',
      pay: { kind: 'credit' },
    });
    const { id: roleId } = (await opened.json()) as { id: string };
    const alanId = await join('alan', 'joining', roleId);

    const alan = await call('GET', `${base}/members/me`, 'alan');
    expect(alan.status).toBe(200);
    expect(await alan.json()).toMatchObject({
      id: alanId,
      role: 'joining',
      roleId,
      displayName: 'alan',
    });
    expect(await (await call('GET', `${base}/members/me`, 'ada')).json()).toMatchObject({
      role: 'owner',
      roleId: null,
    });
    const stranger = await call('GET', `${base}/members/me`, 'linus');
    expect(stranger.status).toBe(404);
    expect((await problemOf(stranger)).code).toBe('project_not_found');
  });
});

describe('GET /api/v1/projects/{projectId}/members/me/referral', () => {
  it("returns the caller's own code", async () => {
    const { call, join, base } = await setup();
    await join('grace');

    const adas = (await (await call('GET', `${base}/members/me/referral`, 'ada')).json()) as {
      refCode: string;
    };
    const graces = await call('GET', `${base}/members/me/referral`, 'grace');

    expect(adas).toEqual({
      refCode: expect.stringMatching(/^[2-9A-HJKMNP-TV-Z]{8}$/) as string,
      queryParameter: 'ref',
    });
    expect(((await graces.json()) as { refCode: string }).refCode).not.toBe(adas.refCode);
  });
});
