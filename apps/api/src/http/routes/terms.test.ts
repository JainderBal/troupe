import { describe, expect, it } from 'vitest';
import { createTestApp } from '../../testing/http.js';
import { signedInAs } from '../../testing/identity.js';
import { addMember } from '../../testing/projects.js';
import type { Problem } from '../problem.js';

interface DeliverableBody {
  key: string;
  userId: string;
  description: string;
  quantity: number;
  dueDate: string | null;
}

type PayLineBody =
  | { userId: string; kind: 'share'; bps: number }
  | { userId: string; kind: 'fixed'; cents: number }
  | { userId: string; kind: 'credit' };

interface SourceBody {
  key: string;
  label: string;
  kind: string;
  receiverId: string | null;
}

interface ProposalBody {
  id: string;
  version: number;
  parentVersion: number | null;
  proposedBy: string;
  status: string;
  startDate: string | null;
  endDate: string | null;
  releaseDate: string | null;
  notes: string | null;
  deliverables: DeliverableBody[];
  split: PayLineBody[];
  currency: string;
  sources: SourceBody[];
  costsRepaidFirst: boolean;
  conceptOwnerId: string;
  leaverRule: string;
  acceptances: { userId: string; acceptedAt: string }[];
  awaiting: string[];
  createdAt: string;
  closedAt: string | null;
}

async function setup() {
  const testApp = createTestApp();
  const { app } = testApp;
  const call = (method: string, path: string, name: string | null, body?: unknown) =>
    app.request(path, {
      method,
      headers: {
        ...(name === null ? {} : signedInAs(name)),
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
  const base = `/api/v1/projects/${projectId}/terms/proposals`;
  const terms = (overrides: Record<string, unknown> = {}) => ({
    startDate: '2026-04-01',
    endDate: '2026-04-30',
    deliverables: [{ userId: grace, description: 'Edit the launch film', dueDate: '2026-04-20' }],
    split: [
      { userId: ada, bps: 6_000 },
      { userId: grace, bps: 4_000 },
    ],
    ...overrides,
  });
  const propose = async (name: string, body: unknown) => {
    const response = await call('POST', base, name, body);
    expect(response.status).toBe(201);
    return (await response.json()) as ProposalBody;
  };
  return { ...testApp, call, idOf, projectId, base, ada, grace, terms, propose };
}

async function problemOf(response: Response): Promise<Problem> {
  expect(response.headers.get('content-type')).toBe('application/problem+json');
  return (await response.json()) as Problem;
}

describe('terms routes', () => {
  it('proposes terms and shows who has yet to accept them', async () => {
    const { propose, terms, ada, grace } = await setup();

    const proposal = await propose('grace', terms({ notes: 'One film.' }));

    expect(proposal).toEqual({
      id: expect.any(String) as string,
      version: 1,
      parentVersion: null,
      proposedBy: grace,
      status: 'open',
      startDate: '2026-04-01',
      endDate: '2026-04-30',
      releaseDate: null,
      notes: 'One film.',
      deliverables: [
        {
          key: expect.any(String) as string,
          userId: grace,
          description: 'Edit the launch film',
          quantity: 1,
          dueDate: '2026-04-20',
        },
      ],
      split: [
        { userId: ada, kind: 'share', bps: 6_000 },
        { userId: grace, kind: 'share', bps: 4_000 },
      ],
      // The money terms left out take their defaults; the idea is the creator's.
      currency: 'usd',
      sources: [
        {
          key: 'own_channels',
          label: "Each member's own channels",
          kind: 'kept',
          receiverId: null,
        },
      ],
      costsRepaidFirst: true,
      conceptOwnerId: ada,
      leaverRule: 'keep_approved',
      acceptances: [{ userId: grace, acceptedAt: expect.any(String) as string }],
      awaiting: [ada],
      createdAt: expect.any(String) as string,
      closedAt: null,
    });
  });

  it('refuses a split that does not add up to 10,000, or leaves out a member, with 422', async () => {
    const { call, base, terms, ada, grace } = await setup();

    const short = await call(
      'POST',
      base,
      'grace',
      terms({
        split: [
          { userId: ada, bps: 6_000 },
          { userId: grace, bps: 3_000 },
        ],
      }),
    );
    expect(short.status).toBe(422);
    expect(await problemOf(short)).toMatchObject({
      code: 'terms_invalid',
      errors: [{ path: 'split', code: 'split_total' }],
    });

    const missing = await call(
      'POST',
      base,
      'grace',
      terms({ split: [{ userId: ada, bps: 10_000 }] }),
    );
    expect(missing.status).toBe(422);
    expect(await problemOf(missing)).toMatchObject({
      errors: [{ path: 'split', code: 'member_missing' }],
    });
  });

  it('refuses fields it does not know, and versions that are not numbers, with 400', async () => {
    const { call, base, terms } = await setup();

    const unknown = await call('POST', base, 'grace', terms({ budget: 100 }));
    expect(unknown.status).toBe(400);
    expect((await problemOf(unknown)).code).toBe('invalid_request');

    const nested = await call(
      'POST',
      base,
      'grace',
      terms({ split: [{ userId: 'x', bps: 10_000, note: 'mine' }] }),
    );
    expect(nested.status).toBe(400);
    // A fixed line has cents, not basis points; a source is one of three kinds.
    for (const body of [
      terms({ split: [{ userId: 'x', kind: 'fixed', bps: 10_000 }] }),
      terms({ sources: [{ label: 'Ads', kind: 'ads' }] }),
      terms({ leaverRule: 'keep_everything' }),
    ]) {
      expect((await call('POST', base, 'grace', body)).status).toBe(400);
    }

    for (const version of ['latest', '0', '1.5']) {
      expect((await call('GET', `${base}/${version}`, 'grace')).status).toBe(400);
    }
  });

  it('proposes how the money works, and says it back', async () => {
    const { propose, terms, ada, grace } = await setup();

    const proposal = await propose(
      'grace',
      terms({
        split: [
          { userId: ada, kind: 'share', bps: 10_000 },
          { userId: grace, kind: 'fixed', cents: 50_000 },
        ],
        releaseDate: '2026-05-01',
        currency: 'EUR',
        sources: [
          { label: 'Pre-orders', kind: 'through_troupe' },
          { label: 'The shared upload', kind: 'settled_up', receiverId: grace },
        ],
        costsRepaidFirst: false,
        conceptOwnerId: grace,
        leaverRule: 'forfeit',
      }),
    );

    expect(proposal).toMatchObject({
      split: [
        { userId: ada, kind: 'share', bps: 10_000 },
        { userId: grace, kind: 'fixed', cents: 50_000 },
      ],
      releaseDate: '2026-05-01',
      currency: 'eur',
      sources: [
        { label: 'Pre-orders', kind: 'through_troupe', receiverId: null },
        { label: 'The shared upload', kind: 'settled_up', receiverId: grace },
      ],
      costsRepaidFirst: false,
      conceptOwnerId: grace,
      leaverRule: 'forfeit',
    });
  });

  it('refuses terms with no share, or a settled-up source with no member to land with', async () => {
    const { call, base, terms, idOf, ada, grace } = await setup();

    const noShare = await call(
      'POST',
      base,
      'grace',
      terms({
        split: [
          { userId: ada, kind: 'fixed', cents: 10_000 },
          { userId: grace, kind: 'credit' },
        ],
      }),
    );
    expect(noShare.status).toBe(422);
    expect(await problemOf(noShare)).toMatchObject({
      code: 'terms_invalid',
      errors: [{ path: 'split', code: 'share_missing' }],
    });

    const linus = await idOf('linus');
    for (const [source, code] of [
      [{ label: 'The shared upload', kind: 'settled_up' }, 'receiver_missing'],
      [{ label: 'The shared upload', kind: 'settled_up', receiverId: linus }, 'not_a_member'],
    ] as const) {
      const response = await call('POST', base, 'grace', terms({ sources: [source] }));
      expect(response.status).toBe(422);
      expect(await problemOf(response)).toMatchObject({
        code: 'terms_invalid',
        errors: [{ path: 'sources.0.receiverId', code }],
      });
    }
  });

  it("drafts the terms from what the members' roles offer", async () => {
    const { call, projects, projectId, idOf, ada, grace } = await setup();
    const created = await call('POST', `/api/v1/projects/${projectId}/roles`, 'ada', {
      title: 'Editor',
      pay: { kind: 'fixed', cents: 30_000, currency: 'gbp' },
    });
    expect(created.status).toBe(201);
    const { id: roleId } = (await created.json()) as { id: string };
    const linus = await idOf('linus');
    await addMember(projects, projectId, linus, 'joining', roleId);

    const response = await call('GET', `/api/v1/projects/${projectId}/terms/draft`, 'linus');

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      startDate: null,
      endDate: null,
      releaseDate: null,
      notes: null,
      deliverables: [],
      split: [
        { userId: ada, kind: 'share', bps: 5_000 },
        { userId: grace, kind: 'share', bps: 5_000 },
        { userId: linus, kind: 'fixed', cents: 30_000 },
      ],
      currency: 'gbp',
      sources: [
        {
          key: 'own_channels',
          label: "Each member's own channels",
          kind: 'kept',
          receiverId: null,
        },
      ],
      costsRepaidFirst: true,
      conceptOwnerId: ada,
      leaverRule: 'keep_approved',
    });
  });

  it('answers only the open version: accepting a superseded one is a 409', async () => {
    const { call, base, propose, terms } = await setup();
    await propose('grace', terms());

    // Proposing again without naming the open version is a conflict too.
    const unnamed = await call('POST', base, 'ada', terms());
    expect(unnamed.status).toBe(409);
    expect(await problemOf(unnamed)).toMatchObject({
      code: 'proposal_open',
      details: { openVersion: 1 },
    });

    const counter = await propose('ada', { ...terms(), basedOnVersion: 1 });
    expect(counter).toMatchObject({ version: 2, parentVersion: 1, status: 'open' });

    const stale = await call('POST', `${base}/1/accept`, 'grace');
    expect(stale.status).toBe(409);
    expect(await problemOf(stale)).toMatchObject({
      code: 'proposal_superseded',
      status: 409,
    });

    const accepted = await call('POST', `${base}/2/accept`, 'grace');
    expect(accepted.status).toBe(200);
    expect(await accepted.json()).toMatchObject({ status: 'accepted', awaiting: [] });
  });

  it('declines and withdraws', async () => {
    const { call, base, propose, terms } = await setup();
    await propose('grace', terms());

    const own = await call('POST', `${base}/1/decline`, 'grace');
    expect(own.status).toBe(409);
    expect((await problemOf(own)).code).toBe('own_proposal');
    const declined = await call('POST', `${base}/1/decline`, 'ada');
    expect(declined.status).toBe(200);
    expect(await declined.json()).toMatchObject({ status: 'declined', awaiting: [] });

    await propose('ada', terms());
    const withdrawn = await call('POST', `${base}/2/withdraw`, 'ada');
    expect(withdrawn.status).toBe(200);
    expect(await withdrawn.json()).toMatchObject({ status: 'withdrawn' });
  });

  it('lists versions and shows one; strangers get a 404', async () => {
    const { call, base, propose, terms } = await setup();
    await propose('grace', terms());
    await propose('ada', { ...terms(), basedOnVersion: 1 });

    const list = await call('GET', `${base}?limit=1`, 'grace');
    expect(list.status).toBe(200);
    const page = (await list.json()) as { items: ProposalBody[]; nextCursor: string | null };
    expect(page.items.map(({ version }) => version)).toEqual([2]);
    expect(page.nextCursor).not.toBeNull();

    const one = await call('GET', `${base}/1`, 'grace');
    expect(await one.json()).toMatchObject({ version: 1, status: 'superseded', awaiting: [] });
    const missing = await call('GET', `${base}/3`, 'grace');
    expect(missing.status).toBe(404);
    expect((await problemOf(missing)).code).toBe('proposal_not_found');

    const stranger = await call('GET', `${base}/1`, 'linus');
    expect(stranger.status).toBe(404);
    expect((await problemOf(stranger)).code).toBe('project_not_found');
  });

  it('lists the changed dates, deliverables and split lines between two versions', async () => {
    const { call, base, propose, terms, ada, grace } = await setup();
    const first = await propose('grace', terms());
    const film = first.deliverables[0]!;
    await propose('ada', {
      ...terms({
        endDate: '2026-05-15',
        split: [
          { userId: ada, bps: 5_000 },
          { userId: grace, bps: 5_000 },
        ],
      }),
      basedOnVersion: 1,
      deliverables: [
        { key: film.key, userId: grace, description: film.description, dueDate: '2026-05-01' },
        { userId: ada, description: 'Three posts', quantity: 3 },
      ],
    });

    const response = await call('GET', `${base}/2/diff`, 'grace');

    expect(response.status).toBe(200);
    const diff = (await response.json()) as {
      deliverables: { key: string; change: string; fields: string[] }[];
    };
    expect(diff).toMatchObject({
      fromVersion: 1,
      toVersion: 2,
      startDate: null,
      endDate: { from: '2026-04-30', to: '2026-05-15' },
      notes: null,
      split: [
        { userId: ada, from: { kind: 'share', bps: 6_000 }, to: { kind: 'share', bps: 5_000 } },
        { userId: grace, from: { kind: 'share', bps: 4_000 }, to: { kind: 'share', bps: 5_000 } },
      ],
      currency: null,
      sources: [],
      costsRepaidFirst: null,
      conceptOwnerId: null,
      leaverRule: null,
    });
    expect(diff.deliverables.map(({ key, change, fields }) => [key, change, fields])).toEqual([
      [film.key, 'changed', ['dueDate']],
      [expect.any(String), 'added', []],
    ]);

    const against = await call('GET', `${base}/1/diff?against=2`, 'grace');
    expect(await against.json()).toMatchObject({ fromVersion: 2, toVersion: 1 });
    const unanswered = await call('GET', `${base}/1/diff`, 'grace');
    expect(unanswered.status).toBe(422);
    expect((await problemOf(unanswered)).code).toBe('diff_base_missing');
  });
});
