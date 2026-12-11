import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { createTroupeClient, type TroupeClient } from '@troupe/client';
import { describe, expect, it } from 'vitest';
import { DEV_USER_HEADER } from '../src/ports/identity.js';
import { createTestApp } from '../src/testing/http.js';
import { TEST_API_URL } from '../src/testing/projects.js';
import { demoCalendar, TITLE, TRAILER } from '../scripts/demo/six-kitchens.js';
import { SeedFailed, seedDemo, type SeedOptions } from '../scripts/seed-demo.js';

const apiRoot = fileURLToPath(new URL('..', import.meta.url));

/** The real HTTP app, memory stores and Stripe faked, with the seed's options pointed at it. */
function demoApp() {
  // The deployment's body limit, not the tests' 1 KB: the terms and the pitch are longer.
  const test = createTestApp({
    settings: { bodyLimitBytes: 256 * 1024, rateLimit: { limit: 1_000, windowMs: 60_000 } },
  });
  const fetch: typeof globalThis.fetch = (input, init) =>
    Promise.resolve(test.app.request(input, init));
  const lines: string[] = [];
  const options: SeedOptions = {
    baseUrl: TEST_API_URL,
    fetch,
    now: test.clock.now(),
    campaignDays: 3,
    log: (line) => lines.push(line),
  };
  const as = (person: string): TroupeClient => {
    const client = createTroupeClient({ baseUrl: TEST_API_URL, fetch });
    client.use({
      onRequest({ request }) {
        request.headers.set(DEV_USER_HEADER, person);
        return request;
      },
    });
    return client;
  };
  return { ...test, options, lines, as };
}

/** Everything the seed makes, as Maya reads it through the API. */
async function everything(maya: TroupeClient, projectId: string) {
  const params = { path: { projectId } };
  const [project, members, roles, terms, tasks, channels, campaign, offers] = await Promise.all([
    maya.GET('/api/v1/projects/{projectId}', { params }),
    maya.GET('/api/v1/projects/{projectId}/members', { params }),
    maya.GET('/api/v1/projects/{projectId}/roles', { params }),
    maya.GET('/api/v1/projects/{projectId}/terms/proposals', { params }),
    maya.GET('/api/v1/projects/{projectId}/tasks', {
      params: { ...params, query: { limit: 100 } },
    }),
    maya.GET('/api/v1/projects/{projectId}/channels', { params }),
    maya.GET('/api/v1/projects/{projectId}/campaign', { params }),
    maya.GET('/api/v1/projects/{projectId}/offers', { params }),
  ]);
  const messages = await Promise.all(
    (channels.data?.items ?? []).map(async (channel) => {
      const read = await maya.GET('/api/v1/projects/{projectId}/channels/{channelId}/messages', {
        params: { path: { projectId, channelId: channel.id }, query: { limit: 100 } },
      });
      return read.data?.items.map((message) => message.body) ?? [];
    }),
  );
  return {
    project: project.data,
    members: members.data?.items,
    roles: roles.data?.items,
    terms: terms.data?.items,
    tasks: tasks.data?.items,
    messages,
    campaign: campaign.data,
    offers: offers.data?.items,
  };
}

describe('the demo seed (#153)', () => {
  it('builds Six Kitchens, One Night through the API, as its eight people would', async () => {
    const { options, lines, as, clock } = demoApp();

    const seeded = await seedDemo(options);

    expect(seeded.stoppedAt).toBeNull();
    const maya = as('maya');
    const all = await everything(maya, seeded.projectId);
    expect(all.project).toMatchObject({
      title: TITLE,
      status: 'active',
      createdBy: seeded.users.maya,
      timezone: 'America/Toronto',
    });
    expect(all.members).toHaveLength(8);
    expect(all.members?.filter((member) => member.role === 'joining')).toEqual([]);
    expect(all.roles?.map((role) => [role.title, role.status])).toEqual([
      ['Home cook', 'closed'],
      ['Editor', 'closed'],
      ['Illustrator', 'closed'],
      ['Camera help in Toronto', 'open'],
      ['Recipe tester', 'open'],
    ]);

    // The split everyone agreed: nothing kept back for costs.
    const agreed = await maya.GET('/api/v1/projects/{projectId}/agreements/current', {
      params: { path: { projectId: seeded.projectId } },
    });
    const { users } = seeded;
    expect(agreed.data).toMatchObject({
      currency: 'cad',
      costsRepaidFirst: false,
      split: [
        { userId: users.maya, kind: 'share', bps: 5_500 },
        { userId: users.theo, kind: 'fixed', cents: 60_000 },
        { userId: users.ana, kind: 'share', bps: 1_000 },
        { userId: users.kofi, kind: 'share', bps: 700 },
        { userId: users.jonah, kind: 'share', bps: 700 },
        { userId: users.lucia, kind: 'share', bps: 700 },
        { userId: users.priya, kind: 'share', bps: 700 },
        { userId: users.ines, kind: 'share', bps: 700 },
      ],
    });
    expect(agreed.data?.sources.map((source) => source.kind)).toEqual([
      'kept',
      'through_troupe',
      'settled_up',
    ]);

    // T-12 is the trailer, Theo's own, so his Claude Code may propose costs on it.
    expect(all.tasks).toHaveLength(21);
    const trailer = all.tasks?.find((task) => task.ref === 'T-12');
    const trailerKey = agreed.data?.deliverables.find(
      (deliverable) => deliverable.description === 'Trailer, 60 s vertical',
    )?.key;
    expect(trailer).toMatchObject({
      title: TRAILER,
      createdBy: users.theo,
      assigneeId: users.theo,
      status: 'in_progress',
      requiresReview: true,
      deliverableKey: trailerKey,
    });
    // The night's errand comes with its checklist.
    const night = all.tasks?.find((task) => task.ref === 'T-20');
    const ops = await maya.GET('/api/v1/projects/{projectId}/tasks/{taskId}/ops', {
      params: { path: { projectId: seeded.projectId, taskId: night?.id ?? '' } },
    });
    expect(night?.kind).toBe('ops');
    expect(ops.data?.checklist.map((item) => [item.text, item.done])).toEqual([
      ['Every kitchen confirms its start time', false],
      ['Phones charged, on tripods, filming vertical', false],
      ['The shared clock on every screen', false],
      ['A call open between all six kitchens', false],
      ['Footage on the shared drive the same night', false],
    ]);
    expect(all.messages.flat()).toHaveLength(10);

    // The campaign is live, and the cook-along's tickets are on sale.
    const calendar = demoCalendar(clock.now(), 3);
    expect(all.campaign).toMatchObject({
      status: 'live',
      goalCents: 150_000,
      currency: 'cad',
      deadline: calendar.deadline.toISOString(),
    });
    expect(all.campaign?.rewards).toHaveLength(3);
    expect(all.offers?.map((offer) => [offer.title, offer.status, offer.limit])).toEqual([
      ['Cook-along night, May 2', 'active', 60],
      ['The cookbook', 'draft', null],
    ]);

    // The page's link opens it, as a fan would see it.
    const token = new URL(seeded.pageUrl).pathname.split('/').at(-1) ?? '';
    const page = await createTroupeClient({ baseUrl: TEST_API_URL, fetch: options.fetch }).GET(
      '/api/v1/public/pages/{token}',
      { params: { path: { token } } },
    );
    expect(page.data?.title).toBe(TITLE);
    expect(page.data?.campaign?.goalCents).toBe(150_000);
    expect(page.data?.offers.map((offer) => [offer.title, offer.left])).toEqual([
      ['Cook-along night, May 2', 60],
    ]);

    expect(lines).toEqual([
      'People: 8 profiles set up',
      `Project: Maya pitched ${TITLE}`,
      'Roles: 5 posted',
      'Page: opened',
      'Team: Maya picked Theo, Ana, Kofi, Jonah, Lucía, Priya, Inês',
      'Terms: everyone agreed version 1',
      'Project: started',
      'Board: 21 tasks added; the trailer is T-12, Theo’s',
      'Chat: 10 messages posted',
      `Campaign: launched, until ${calendar.deadline.toISOString()}`,
      'Offers: wrote “Cook-along night, May 2”, put “Cook-along night, May 2” on sale, wrote “The cookbook”',
    ]);
  });

  it('changes nothing when run again', async () => {
    const { options, lines, as } = demoApp();
    const first = await seedDemo(options);
    const before = await everything(as('maya'), first.projectId);
    lines.length = 0;

    const second = await seedDemo(options);

    expect(second).toEqual(first);
    expect(await everything(as('maya'), second.projectId)).toEqual(before);
    expect(lines).toEqual([
      'People: all there',
      `Project: ${TITLE} is there`,
      'Roles: all there',
      'Page: open',
      'Team: all there',
      'Terms: version 1 agreed',
      'Board: all there; the trailer is T-12, Theo’s',
      'Chat: all there',
      'Campaign: live',
      'Offers: all there',
    ]);
  });

  it('stops with the terms waiting on Theo alone, and finishes when run again', async () => {
    const { options, lines, as } = demoApp();

    const stopped = await seedDemo({ ...options, until: 'terms' });

    expect(stopped.stoppedAt).toBe('terms');
    const maya = as('maya');
    const params = { path: { projectId: stopped.projectId } };
    const terms = await maya.GET('/api/v1/projects/{projectId}/terms/proposals', { params });
    expect(terms.data?.items.map((version) => [version.status, version.awaiting])).toEqual([
      ['open', [stopped.users.theo]],
    ]);
    expect((await maya.GET('/api/v1/projects/{projectId}', { params })).data?.status).toBe(
      'forming',
    );
    expect(lines.at(-1)).toBe('Terms: 7 of 8 agreed, waiting on Theo');

    // Theo agrees on camera, then the seed carries on.
    await as('theo').POST('/api/v1/projects/{projectId}/terms/proposals/{version}/accept', {
      params: { path: { projectId: stopped.projectId, version: 1 } },
    });
    const finished = await seedDemo(options);

    expect(finished).toEqual({ ...stopped, stoppedAt: null });
    expect((await maya.GET('/api/v1/projects/{projectId}', { params })).data?.status).toBe(
      'active',
    );
  });

  it('says how to start an API that takes development sign-in', async () => {
    const { options } = demoApp();
    const refusing: typeof globalThis.fetch = () =>
      Promise.resolve(
        Response.json(
          { type: 'about:blank', title: 'Unauthorized', status: 401, code: 'unauthenticated' },
          { status: 401, headers: { 'Content-Type': 'application/problem+json' } },
        ),
      );

    await expect(seedDemo({ ...options, fetch: refusing })).rejects.toThrow(
      new SeedFailed(
        `The API at ${TEST_API_URL} doesn't take development sign-in. Start it with AUTH_MODE=dev, the default outside production.`,
      ),
    );
  });

  it('names the step and the API’s problem when a step is refused', async () => {
    const { options, as } = demoApp();
    // Someone else holds Maya's handle.
    const other = await as('maya-elsewhere').GET('/api/v1/me');
    await as('maya-elsewhere').PATCH('/api/v1/me/profile', {
      params: { header: { 'if-match': `"${String(other.data?.version)}"` } },
      body: { handle: 'mayacooks' },
    });

    await expect(seedDemo(options)).rejects.toThrow(
      /^Setting up Maya’s profile: 409 handle_taken /,
    );
  });
});

describe('the calendar it counts from', () => {
  it('puts the night on the first Saturday at least nine days away', () => {
    const calendar = demoCalendar(new Date('2026-12-10T15:00:00Z'), 2);

    expect(calendar).toEqual({
      today: '2026-12-10',
      night: '2026-12-19',
      release: '2027-02-14',
      cookAlong: '2027-03-06',
      deadline: new Date('2026-12-12T16:00:00Z'),
    });
    // Late on a Saturday in Toronto, though Sunday already in UTC.
    expect(demoCalendar(new Date('2026-12-20T03:00:00Z'), 1)).toEqual({
      today: '2026-12-19',
      night: '2027-01-02',
      release: '2027-02-28',
      cookAlong: '2027-03-20',
      deadline: new Date('2026-12-21T04:00:00Z'),
    });
  });
});

describe('its command line', () => {
  /** Runs the seed as a person does, with tsx. */
  async function seed(args: readonly string[]) {
    const child = spawn(`${apiRoot}node_modules/.bin/tsx`, ['scripts/seed-demo.ts', ...args], {
      cwd: apiRoot,
      env: { PATH: process.env.PATH ?? '' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stderr = '';
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
      stderr += chunk;
    });
    const [code] = (await once(child, 'close')) as [number | null];
    return { code, stderr };
  }

  it('refuses what it does not take', async () => {
    expect(await seed(['--until', 'campaign'])).toMatchObject({
      code: 2,
      stderr: expect.stringContaining('--until takes only terms.') as string,
    });
    expect(await seed(['--campaign-days', '61'])).toMatchObject({
      code: 2,
      stderr: expect.stringContaining(
        '--campaign-days must be a whole number from 1 to 60.',
      ) as string,
    });
    expect(await seed(['--api', 'ftp://localhost'])).toMatchObject({
      code: 2,
      stderr: expect.stringContaining('--api must be an http(s) URL.') as string,
    });
  });

  it('says to start the API when nothing answers', async () => {
    // Port 9 is the discard port: nothing listens on it.
    expect(await seed(['--api', 'http://127.0.0.1:9'])).toEqual({
      code: 1,
      stderr: 'Nothing answers at http://127.0.0.1:9: start the API with corepack pnpm dev.\n',
    });
  });
});
