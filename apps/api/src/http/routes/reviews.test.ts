import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createTestApp } from '../../testing/http.js';
import { signedInAs } from '../../testing/identity.js';
import { addMember } from '../../testing/projects.js';
import type { Problem } from '../problem.js';

const CUT = 'https://youtu.be/nightmarket';
const SHORTER_CUT = 'https://youtu.be/nightmarket-short';
const CHANGES = 'Tighten the first 5 seconds.';

/**
 * Ada's film, with Grace and Alan in it under agreed terms that ask Grace for the trailer, and
 * the trailer's work, handed in by Grace for review.
 */
async function setup() {
  const testApp = createTestApp();
  const { app, projects } = testApp;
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
  const json = async (response: Response, status: number) => {
    expect(response.status).toBe(status);
    return (await response.json()) as Record<string, unknown>;
  };
  const userId = async (name: string) =>
    (await json(await call('GET', '/api/v1/me', name), 200)).id as string;

  const { id: projectId } = (await json(
    await call('POST', '/api/v1/projects', 'ada', { title: 'Night Market' }),
    201,
  )) as { id: string };
  const [ada, grace, alan] = [await userId('ada'), await userId('grace'), await userId('alan')];
  await addMember(projects, projectId, grace);
  await addMember(projects, projectId, alan);
  const project = `/api/v1/projects/${projectId}`;
  const proposals = `${project}/terms/proposals`;
  const proposed = (await json(
    await call('POST', proposals, 'ada', {
      deliverables: [{ userId: grace, description: 'Cut the trailer' }],
      split: [
        { userId: ada, bps: 4_000 },
        { userId: grace, bps: 4_000 },
        { userId: alan, bps: 2_000 },
      ],
    }),
    201,
  )) as { deliverables: { key: string }[] };
  await json(await call('POST', `${proposals}/1/accept`, 'grace'), 200);
  await json(await call('POST', `${proposals}/1/accept`, 'alan'), 200);
  const deliverable = proposed.deliverables[0]!;
  const trailer = (await json(
    await call('POST', `${project}/tasks`, 'ada', {
      title: 'Cut the trailer',
      assigneeId: grace,
      deliverableKey: deliverable.key,
      requiresReview: true,
      status: 'in_progress',
    }),
    201,
  )) as { id: string; ref: string };
  const handedIn = await json(
    await call('POST', `${project}/submissions`, 'grace', { taskId: trailer.id, links: [CUT] }),
    201,
  );
  const submission = `${project}/submissions/${String(handedIn.id)}`;

  return {
    ...testApp,
    call,
    json,
    project,
    ada,
    grace,
    alan,
    deliverable,
    trailer,
    handedIn,
    submission,
  };
}

async function problemOf(response: Response, status: number): Promise<Problem> {
  expect(response.status).toBe(status);
  expect(response.headers.get('content-type')).toBe('application/problem+json');
  return (await response.json()) as Problem;
}

const person = (userId: string, displayName: string) => ({
  userId,
  displayName,
  handle: null,
  avatarUrl: null,
});

describe('review routes', () => {
  it('asks for changes, approves the revision that makes them, and counts the part delivered', async () => {
    const { call, json, project, ada, grace, deliverable, trailer, handedIn, submission } =
      await setup();
    const reviews = `${submission}/reviews`;

    const asked = await json(
      await call('POST', reviews, 'ada', {
        revision: 1,
        decision: 'request_changes',
        comment: CHANGES,
      }),
      201,
    );

    const changes = {
      id: (asked.review as { id: string }).id,
      submissionId: handedIn.id,
      revision: 1,
      reviewer: person(ada, 'ada'),
      decision: 'request_changes',
      comment: CHANGES,
      selfApproval: false,
      createdAt: expect.any(String) as string,
    };
    expect(asked).toEqual({
      review: changes,
      submission: {
        ...Object.fromEntries(Object.entries(handedIn).filter(([key]) => key !== 'revisions')),
        task: { id: trailer.id, ref: trailer.ref, title: 'Cut the trailer', status: 'in_progress' },
        status: 'changes_requested',
        updatedAt: expect.any(String) as string,
        version: 2,
      },
      approval: null,
    });

    await json(
      await call('POST', `${submission}/revisions`, 'grace', { links: [SHORTER_CUT] }),
      201,
    );
    expect(await json(await call('GET', reviews, 'alan'), 200)).toEqual({
      items: [changes],
      approval: {
        revision: 2,
        required: 1,
        selfApproval: false,
        approvedBy: [],
        waitingOn: [person(ada, 'ada')],
      },
    });

    // A retry with the same key gives back the same review, and gives no second one.
    const key = { 'Idempotency-Key': randomUUID() };
    const body = { revision: 2, decision: 'approve' };
    const approved = await json(await call('POST', reviews, 'ada', body, key), 201);
    const retried = await call('POST', reviews, 'ada', body, key);
    expect(retried.headers.get('idempotent-replayed')).toBe('true');
    expect(await json(retried, 201)).toEqual(approved);

    expect(approved).toMatchObject({
      review: { revision: 2, decision: 'approve', comment: null, selfApproval: false },
      submission: { status: 'approved', task: { status: 'done' }, version: 4 },
      approval: null,
    });
    const listed = await json(await call('GET', reviews, 'grace'), 200);
    expect(listed).toEqual({ items: [approved.review, changes], approval: null });

    const delivered = await json(await call('GET', `${project}/deliverables`, 'grace'), 200);
    expect(delivered).toEqual({
      agreement: { id: expect.any(String) as string, version: 1 },
      members: [
        {
          userId: grace,
          member: person(grace, 'grace'),
          complete: true,
          deliverables: [
            {
              deliverable: {
                key: deliverable.key,
                userId: grace,
                description: 'Cut the trailer',
                quantity: 1,
                dueDate: null,
              },
              delivered: 1,
              complete: true,
              approved: [
                {
                  submissionId: handedIn.id,
                  task: { id: trailer.id, ref: trailer.ref, title: 'Cut the trailer' },
                  submittedBy: person(grace, 'grace'),
                  revision: 2,
                  pieces: 1,
                  approvedAt: (approved.submission as { updatedAt: string }).updatedAt,
                },
              ],
            },
          ],
        },
      ],
    });
  });

  it('answers what the rules refuse with problems', async () => {
    const { call, project, submission } = await setup();
    const review = (name: string, body: unknown) =>
      call('POST', `${submission}/reviews`, name, body);

    const invalid = await problemOf(
      await review('ada', { revision: 1, decision: 'request_changes', comment: ' ' }),
      422,
    );
    expect(invalid).toMatchObject({ code: 'review_invalid' });
    expect(invalid.errors?.map(({ path, code }) => [path, code])).toEqual([
      ['comment', 'comment_required'],
    ]);
    await problemOf(await review('ada', { revision: 1, decision: 'reject' }), 400);
    await problemOf(await review('ada', { revision: 1, decision: 'approve', extra: 1 }), 400);
    expect(
      await problemOf(await review('ada', { revision: 2, decision: 'approve' }), 409),
    ).toMatchObject({ code: 'stale_revision', details: { currentRevision: 1 } });
    expect(
      (await problemOf(await review('grace', { revision: 1, decision: 'approve' }), 403)).code,
    ).toBe('not_allowed');
    expect(
      (await problemOf(await review('linus', { revision: 1, decision: 'approve' }), 404)).code,
    ).toBe('project_not_found');
    expect(
      (
        await problemOf(
          await call('POST', `${project}/submissions/${randomUUID()}/reviews`, 'ada', {
            revision: 1,
            decision: 'approve',
          }),
          404,
        )
      ).code,
    ).toBe('submission_not_found');
    expect((await problemOf(await call('GET', `${submission}/reviews`, 'linus'), 404)).code).toBe(
      'project_not_found',
    );

    expect((await review('ada', { revision: 1, decision: 'approve' })).status).toBe(201);
    expect(
      (await problemOf(await review('ada', { revision: 1, decision: 'approve' }), 409)).code,
    ).toBe('submission_closed');
  });

  it('shows no deliverables before the team agrees terms', async () => {
    const { call, json } = await setup();
    const { id } = (await json(
      await call('POST', '/api/v1/projects', 'ada', { title: 'Next season' }),
      201,
    )) as { id: string };

    expect(
      await json(await call('GET', `/api/v1/projects/${id}/deliverables`, 'ada'), 200),
    ).toEqual({ agreement: null, members: [] });
  });
});
