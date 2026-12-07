import { describe, expect, it } from 'vitest';
import { BRIEF_REQUESTS_PER_DAY } from '../../services/briefs.js';
import { createTestApp } from '../../testing/http.js';
import { signedInAs } from '../../testing/identity.js';
import { addMember } from '../../testing/projects.js';
import type { Problem } from '../problem.js';

/** Ada's project, with Grace in it and a task for Grace due tomorrow. */
async function setup() {
  const { app, projects, clock } = createTestApp();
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
  await addMember(projects, projectId, grace);
  const task = await call('POST', `/api/v1/projects/${projectId}/tasks`, 'ada', {
    title: 'Cut the trailer',
    assigneeId: grace,
    dueDate: '2026-02-02',
  });
  const { id: taskId } = (await task.json()) as { id: string };
  return {
    call,
    clock,
    projects,
    projectId,
    ada,
    grace,
    taskId,
    briefs: `/api/v1/projects/${projectId}/briefs`,
  };
}

async function problemOf(response: Response, status: number): Promise<Problem> {
  expect(response.status).toBe(status);
  expect(response.headers.get('content-type')).toBe('application/problem+json');
  return (await response.json()) as Problem;
}

const NONE = { items: [], total: 0 };

describe('brief routes', () => {
  it("let an owner ask for a brief, written in the background and posted in the project's channel", async () => {
    const { call, projects, projectId, ada, grace, taskId, briefs } = await setup();

    const asked = await call('POST', briefs, 'ada');
    expect(asked.status).toBe(202);
    const { briefId } = (await asked.json()) as { briefId: string };
    // Nothing is written until its job runs.
    expect(await (await call('GET', briefs, 'grace')).json()).toEqual({
      items: [],
      nextCursor: null,
    });

    await projects.briefJobs.drain();

    const listed = await call('GET', briefs, 'grace');
    expect(listed.status).toBe(200);
    const page = (await listed.json()) as {
      items: { summary: string; messageId: string }[];
      nextCursor: string | null;
    };
    expect(page).toEqual({
      items: [
        {
          id: briefId,
          projectId,
          kind: 'on_demand',
          day: '2026-02-01',
          // Before its first brief, a project looks back a day.
          since: '2026-01-31T10:00:00.000Z',
          summary: expect.any(String) as string,
          writer: 'template',
          model: null,
          messageId: expect.any(String) as string,
          requestedBy: ada,
          facts: {
            day: '2026-02-01',
            since: '2026-01-31T10:00:00.000Z',
            done: NONE,
            inProgress: NONE,
            blocked: NONE,
            inReview: NONE,
            overdue: NONE,
            dueSoon: {
              items: [
                {
                  taskId,
                  ref: 'T-1',
                  title: 'Cut the trailer',
                  assignee: { userId: grace, name: 'grace' },
                  dueDate: '2026-02-02',
                },
              ],
              total: 1,
            },
            proposals: NONE,
            terms: null,
          },
          createdAt: '2026-02-01T10:00:00.000Z',
        },
      ],
      nextCursor: null,
    });
    const [brief] = page.items;

    // Troupe posted it in the project's channel, as itself.
    const channels = await call('GET', `/api/v1/projects/${projectId}/channels`, 'grace');
    const [general] = ((await channels.json()) as { items: { id: string }[] }).items;
    const messages = await call(
      'GET',
      `/api/v1/projects/${projectId}/channels/${general!.id}/messages`,
      'grace',
    );
    const [posted] = (
      (await messages.json()) as { items: { id: string; author: unknown; via: string }[] }
    ).items;
    expect(posted).toMatchObject({ id: brief!.messageId, author: null, via: 'system' });
  });

  it('page the briefs, newest first', async () => {
    const { call, clock, projects, briefs } = await setup();
    const ids: string[] = [];
    for (let i = 0; i < 2; i += 1) {
      const asked = await call('POST', briefs, 'ada');
      ids.push(((await asked.json()) as { briefId: string }).briefId);
      await projects.briefJobs.drain();
      clock.advance({ hours: 1 });
    }

    const first = await call('GET', `${briefs}?limit=1`, 'grace');
    const page = (await first.json()) as {
      items: { id: string; since: string }[];
      nextCursor: string | null;
    };
    // The second brief counts work done since the first.
    expect(page.items).toEqual([
      expect.objectContaining({ id: ids[1], since: '2026-02-01T10:00:00.000Z' }),
    ]);
    const next = await call('GET', `${briefs}?limit=1&cursor=${page.nextCursor!}`, 'grace');
    expect(await next.json()).toEqual({
      items: [expect.objectContaining({ id: ids[0] })],
      nextCursor: null,
    });
  });

  it(`let owners only ask, ${String(BRIEF_REQUESTS_PER_DAY)} times a day between them`, async () => {
    const { call, clock, briefs } = await setup();
    expect((await problemOf(await call('POST', briefs, 'grace'), 403)).code).toBe('not_allowed');

    for (let i = 0; i < BRIEF_REQUESTS_PER_DAY; i += 1) {
      expect((await call('POST', briefs, 'ada')).status).toBe(202);
    }
    const refused = await call('POST', briefs, 'ada');
    expect((await problemOf(refused, 429)).code).toBe('brief_quota');
    // Until midnight UTC.
    expect(refused.headers.get('retry-after')).toBe(String(14 * 60 * 60));

    clock.advance({ hours: 14 });
    expect((await call('POST', briefs, 'ada')).status).toBe(202);
  });
});
