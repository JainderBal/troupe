import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createTestApp } from '../../testing/http.js';
import { signedInAs } from '../../testing/identity.js';
import { addMember } from '../../testing/projects.js';
import type { Problem } from '../problem.js';

const CUT = 'https://youtu.be/nightmarket';
const NOT_AGREED = ['deliverable_not_agreed'];

/**
 * Ada's film, with Grace and Alan in it under agreed terms that ask Grace for the trailer, and
 * the trailer's work, handed in by Grace with one link.
 */
async function setup() {
  const testApp = createTestApp();
  const { app, projects } = testApp;
  const call = (method: string, path: string, name: string, body?: unknown) =>
    app.request(path, {
      method,
      headers: {
        ...signedInAs(name),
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
  const split = [
    { userId: ada, bps: 4_000 },
    { userId: grace, bps: 4_000 },
    { userId: alan, bps: 2_000 },
  ];
  /** Ada proposes terms with these deliverables for Grace; Grace and Alan accept them. */
  const agree = async (version: number, descriptions: string[]) => {
    const proposed = (await json(
      await call('POST', proposals, 'ada', {
        ...(version === 1 ? {} : { basedOnVersion: version - 1 }),
        deliverables: descriptions.map((description) => ({ userId: grace, description })),
        split,
      }),
      201,
    )) as { deliverables: { key: string }[] };
    for (const name of ['grace', 'alan']) {
      await json(await call('POST', `${proposals}/${String(version)}/accept`, name), 200);
    }
    return proposed.deliverables;
  };
  const [deliverable] = await agree(1, ['Cut the trailer']);
  const trailer = (await json(
    await call('POST', `${project}/tasks`, 'ada', {
      title: 'Cut the trailer',
      assigneeId: grace,
      deliverableKey: deliverable!.key,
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
    agree,
    projectId,
    project,
    ada,
    grace,
    alan,
    deliverable: deliverable!,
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

describe('checks routes', () => {
  it('gives the rule checks, and holds approval until the submitter escalates', async () => {
    const { call, json, agree, grace, deliverable, handedIn, submission } = await setup();

    expect(await json(await call('GET', `${submission}/findings`, 'alan'), 200)).toEqual({
      submissionId: handedIn.id,
      revision: 1,
      deliverable: {
        key: deliverable.key,
        userId: grace,
        description: 'Cut the trailer',
        quantity: 1,
        dueDate: null,
      },
      findings: [
        {
          source: 'rules',
          severity: 'info',
          code: 'link_unchecked',
          message: 'Troupe never opens links: check this one yourself.',
          target: 'links.0',
        },
      ],
      blocking: [],
      held: false,
      escalation: null,
    });

    // The terms change: the trailer gives way to a poster.
    await agree(2, ['Design the poster']);

    expect(await json(await call('GET', `${submission}/findings`, 'alan'), 200)).toMatchObject({
      deliverable: null,
      findings: [{ severity: 'blocking', code: 'deliverable_not_agreed' }, { target: 'links.0' }],
      blocking: NOT_AGREED,
      held: true,
    });
    const held = await problemOf(
      await call('POST', `${submission}/reviews`, 'ada', { revision: 1, decision: 'approve' }),
      409,
    );
    expect(held).toMatchObject({ code: 'blocking_findings', details: { codes: NOT_AGREED } });
    expect((await problemOf(await call('POST', `${submission}/escalate`, 'alan'), 403)).code).toBe(
      'not_allowed',
    );

    const escalated = await json(await call('POST', `${submission}/escalate`, 'grace'), 200);

    expect(escalated).toMatchObject({
      submission: { id: handedIn.id, status: 'open' },
      checks: {
        blocking: NOT_AGREED,
        held: false,
        escalation: {
          codes: NOT_AGREED,
          escalatedBy: { userId: grace },
          createdAt: expect.any(String) as string,
        },
      },
    });
    expect((await problemOf(await call('POST', `${submission}/escalate`, 'grace'), 409)).code).toBe(
      'already_escalated',
    );
    expect(
      await json(
        await call('POST', `${submission}/reviews`, 'ada', { revision: 1, decision: 'approve' }),
        201,
      ),
    ).toMatchObject({ submission: { status: 'approved' } });
  });

  it('refuses to escalate work the checks do not hold', async () => {
    const { call, submission } = await setup();

    const refused = await problemOf(await call('POST', `${submission}/escalate`, 'grace'), 409);

    expect(refused.code).toBe('nothing_to_escalate');
  });

  it("asks teammates' Claude Code for reviews once, and reads what they found", async () => {
    const { call, json, projects, alan, grace, handedIn, projectId, submission } = await setup();

    expect(
      (await problemOf(await call('POST', `${submission}/review-requests`, 'alan'), 403)).code,
    ).toBe('not_allowed');
    const made = await json(await call('POST', `${submission}/review-requests`, 'grace'), 201);
    expect(made).toEqual({
      id: expect.any(String) as string,
      submissionId: handedIn.id,
      requestedBy: expect.objectContaining({ userId: grace }) as unknown,
      createdAt: expect.any(String) as string,
    });
    expect(await json(await call('POST', `${submission}/review-requests`, 'ada'), 200)).toEqual(
      made,
    );

    // Alan's Claude Code reviews the work, through MCP.
    await projects.agentReviews.review(
      { userId: alan, via: 'claude_code' },
      projectId,
      String(handedIn.id),
      {
        revision: 1,
        verdict: 'fail',
        findings: [{ severity: 'warning', code: 'audio_clipping', message: 'Clips at 0:42.' }],
      },
    );

    expect(await json(await call('GET', `${submission}/agent-reviews`, 'ada'), 200)).toEqual({
      request: made,
      items: [
        {
          id: expect.any(String) as string,
          submissionId: handedIn.id,
          revision: 1,
          reviewer: expect.objectContaining({ userId: alan }) as unknown,
          verdict: 'fail',
          findings: [
            {
              source: 'agent',
              severity: 'warning',
              code: 'audio_clipping',
              message: 'Clips at 0:42.',
              target: null,
            },
          ],
          createdAt: expect.any(String) as string,
        },
      ],
    });
  });

  it('answers work it does not know with a 404', async () => {
    const { call, project } = await setup();

    for (const path of ['findings', 'agent-reviews']) {
      const unknown = await problemOf(
        await call('GET', `${project}/submissions/${randomUUID()}/${path}`, 'ada'),
        404,
      );
      expect(unknown.code).toBe('submission_not_found');
    }
  });
});
