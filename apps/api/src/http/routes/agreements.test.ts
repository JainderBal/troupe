import { describe, expect, it } from 'vitest';
import { createTestApp } from '../../testing/http.js';
import { signedInAs } from '../../testing/identity.js';
import { addMember } from '../../testing/projects.js';
import type { Problem } from '../problem.js';

interface ProjectBody {
  status: string;
  activatedAt: string | null;
  completedAt: string | null;
  cancelledAt: string | null;
  version: number;
}

async function setup() {
  const testApp = createTestApp();
  const { app, clock } = testApp;
  const call = (method: string, path: string, name: string, body?: unknown) =>
    app.request(path, {
      method,
      headers: {
        ...signedInAs(name),
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const idOf = async (name: string) =>
    ((await (await call('GET', '/api/v1/me', name)).json()) as { id: string }).id;
  const created = await call('POST', '/api/v1/projects', 'ada', { title: 'Spring launch' });
  const { id: projectId } = (await created.json()) as { id: string };
  const [ada, grace] = [await idOf('ada'), await idOf('grace')];
  await addMember(testApp.projects, projectId, grace);
  const project = `/api/v1/projects/${projectId}`;
  /** Proposes a split as `by`; the other accepts it. */
  const agree = async (by: 'ada' | 'grace', adaBps: number, basedOnVersion?: number) => {
    const proposed = await call('POST', `${project}/terms/proposals`, by, {
      ...(basedOnVersion === undefined ? {} : { basedOnVersion }),
      deliverables: [{ userId: grace, description: 'Edit the launch film' }],
      split: [
        { userId: ada, bps: adaBps },
        { userId: grace, bps: 10_000 - adaBps },
      ],
    });
    expect(proposed.status).toBe(201);
    const { version } = (await proposed.json()) as { version: number };
    const other = by === 'ada' ? 'grace' : 'ada';
    expect((await call('POST', `${project}/terms/proposals/${version}/accept`, other)).status).toBe(
      200,
    );
  };
  return { ...testApp, call, project, ada, grace, agree, clock };
}

async function problemOf(response: Response): Promise<Problem> {
  expect(response.headers.get('content-type')).toBe('application/problem+json');
  return (await response.json()) as Problem;
}

describe('agreement routes', () => {
  it('has no agreement until the members agree, then shows it', async () => {
    const { call, project, agree, ada, grace, clock } = await setup();
    const none = await call('GET', `${project}/agreements/current`, 'grace');
    expect(none.status).toBe(404);
    expect((await problemOf(none)).code).toBe('agreement_not_found');

    await agree('grace', 6_000);

    const current = await call('GET', `${project}/agreements/current`, 'grace');
    expect(current.status).toBe(200);
    expect(await current.json()).toEqual({
      id: expect.any(String) as string,
      version: 1,
      proposalVersion: 1,
      effectiveFrom: clock.now().toISOString(),
      startDate: null,
      endDate: null,
      releaseDate: null,
      notes: null,
      deliverables: [
        {
          key: expect.any(String) as string,
          userId: grace,
          description: 'Edit the launch film',
          quantity: 1,
          dueDate: null,
        },
      ],
      split: [
        { userId: ada, kind: 'share', bps: 6_000 },
        { userId: grace, kind: 'share', bps: 4_000 },
      ],
      currency: 'usd',
      sources: [
        {
          key: 'own_channels',
          label: "Each member's own channels",
          kind: 'kept',
          receiverId: null,
        },
      ],
      costsRepaidFirst: false,
      conceptOwnerId: ada,
      leaverRule: 'keep_approved',
      acceptedBy: [
        { userId: ada, acceptedAt: clock.now().toISOString() },
        { userId: grace, acceptedAt: clock.now().toISOString() },
      ],
    });
    const one = await call('GET', `${project}/agreements/1`, 'ada');
    expect(await one.json()).toMatchObject({ version: 1 });
    expect((await call('GET', `${project}/agreements/2`, 'ada')).status).toBe(404);
  });

  it('answers which version was in force at a time, around an amendment', async () => {
    const { call, project, agree, clock } = await setup();
    await agree('grace', 6_000);
    const signed = clock.now();
    clock.advance({ days: 7 });
    await agree('ada', 5_000, 1);
    const at = async (time: string) => call('GET', `${project}/agreements/at?time=${time}`, 'ada');

    const before = await at(new Date(signed.getTime() - 1_000).toISOString());
    expect(before.status).toBe(404);
    expect((await problemOf(before)).code).toBe('agreement_not_found');
    expect(await (await at(signed.toISOString())).json()).toMatchObject({ version: 1 });
    // Offsets are fine: one second before the amendment, written in New York time.
    const amended = clock.now();
    const newYork = new Date(amended.getTime() - 1_000 - 5 * 3_600_000)
      .toISOString()
      .replace('.000Z', '-05:00');
    expect(await (await at(encodeURIComponent(newYork))).json()).toMatchObject({ version: 1 });
    expect(await (await at(amended.toISOString())).json()).toMatchObject({ version: 2 });

    for (const time of ['', 'yesterday', '2026-02-01']) {
      expect((await at(time)).status).toBe(400);
    }
    const list = await call('GET', `${project}/agreements?limit=1`, 'grace');
    const page = (await list.json()) as { items: { version: number }[]; nextCursor: string };
    expect(page.items.map(({ version }) => version)).toEqual([2]);
    expect(page.nextCursor).toEqual(expect.any(String));
  });
});

describe('lifecycle routes', () => {
  it('activates a project with an agreement and two members, then completes it', async () => {
    const { app, call, project, agree, clock } = await setup();
    const early = await call('POST', `${project}/activate`, 'ada');
    expect(early.status).toBe(409);
    expect((await problemOf(early)).code).toBe('agreement_missing');
    await agree('grace', 6_000);

    const member = await call('POST', `${project}/activate`, 'grace');
    expect(member.status).toBe(403);
    const activated = await call('POST', `${project}/activate`, 'ada');
    expect(activated.status).toBe(200);
    expect(activated.headers.get('etag')).toBe('"2"');
    expect(await activated.json()).toMatchObject({
      status: 'active',
      activatedAt: clock.now().toISOString(),
      completedAt: null,
      cancelledAt: null,
      version: 2,
    } satisfies Partial<ProjectBody>);
    const again = await call('POST', `${project}/activate`, 'ada');
    expect((await problemOf(again)).code).toBe('project_active');

    clock.advance({ days: 30 });
    const completed = await call('POST', `${project}/complete`, 'ada');
    expect(completed.status).toBe(200);
    expect(await completed.json()).toMatchObject({
      status: 'done',
      completedAt: clock.now().toISOString(),
      version: 3,
    } satisfies Partial<ProjectBody>);

    // Done: it still reads, and no longer changes.
    expect((await call('GET', project, 'grace')).status).toBe(200);
    const rename = await app.request(project, {
      method: 'PATCH',
      headers: { ...signedInAs('ada'), 'Content-Type': 'application/json', 'If-Match': '"3"' },
      body: JSON.stringify({ title: 'Again' }),
    });
    expect(rename.status).toBe(409);
    expect((await problemOf(rename)).code).toBe('project_done');
  });

  it('needs two members to start, and an active project to complete', async () => {
    const { call, project, ada } = await setup();
    const leave = await call('POST', `${project}/leave`, 'grace');
    expect(leave.status).toBe(204);
    const solo = await call('POST', `${project}/terms/proposals`, 'ada', {
      deliverables: [],
      split: [{ userId: ada, bps: 10_000 }],
    });
    expect(await solo.json()).toMatchObject({ status: 'accepted' });

    const completeEarly = await call('POST', `${project}/complete`, 'ada');
    expect(completeEarly.status).toBe(409);
    expect((await problemOf(completeEarly)).code).toBe('project_forming');
    const alone = await call('POST', `${project}/activate`, 'ada');
    expect(alone.status).toBe(409);
    expect(await problemOf(alone)).toMatchObject({
      code: 'too_few_members',
      details: { members: 1, minimum: 2 },
    });
  });
});
