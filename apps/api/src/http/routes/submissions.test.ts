import { describe, expect, it } from 'vitest';
import { createTestApp } from '../../testing/http.js';
import { signedInAs } from '../../testing/identity.js';
import { addMember } from '../../testing/projects.js';
import type { Problem } from '../problem.js';

const CUT = 'https://youtu.be/nightmarket';
const SHORTER_CUT = 'https://youtu.be/nightmarket-short';
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** A PNG's first bytes, then zeros up to `size`. */
function png(size = 64): Uint8Array {
  const bytes = new Uint8Array(size);
  bytes.set(PNG_SIGNATURE);
  return bytes;
}

interface TicketBody {
  asset: { id: string };
  upload: { url: string; headers: Record<string, string> };
}

/** Ada's film, with Grace and Alan in it, and Grace's trailer at work, which needs review. */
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
  const trailer = (await json(
    await call('POST', `${project}/tasks`, 'ada', {
      title: 'Cut the trailer',
      assigneeId: grace,
      requiresReview: true,
      status: 'in_progress',
    }),
    201,
  )) as { id: string; ref: string };

  /** Uploads a file through the three steps, as the signed-in member's browser does. */
  const upload = async (name: string, bytes = png(), filename = 'Cover art.png') => {
    const ticket = (await json(
      await call('POST', `${project}/assets/uploads`, name, { filename, size: bytes.length }),
      201,
    )) as unknown as TicketBody;
    const sent = await app.request(new URL(ticket.upload.url).pathname, {
      method: 'PUT',
      headers: { 'Content-Length': String(bytes.length), ...ticket.upload.headers },
      body: bytes,
    });
    expect(sent.status).toBe(204);
    return json(await call('POST', `${project}/assets/${ticket.asset.id}/complete`, name), 200);
  };

  return { ...testApp, call, json, projectId, project, ada, grace, alan, trailer, upload };
}

async function problemOf(response: Response, status: number): Promise<Problem> {
  expect(response.status).toBe(status);
  expect(response.headers.get('content-type')).toBe('application/problem+json');
  return (await response.json()) as Problem;
}

describe('submission routes', () => {
  it("hands in a task's work, a revision of it, and withdraws it", async () => {
    const { call, json, project, projectId, grace, trailer, upload } = await setup();
    const cover = await upload('grace');

    const created = await json(
      await call('POST', `${project}/submissions`, 'grace', {
        taskId: trailer.id,
        note: 'The cut, 1:12.',
        links: [CUT],
        assetIds: [cover.id],
      }),
      201,
    );

    const submitted = {
      id: created.id,
      projectId,
      task: { id: trailer.id, ref: trailer.ref, title: 'Cut the trailer', status: 'in_review' },
      deliverableKey: null,
      submittedBy: {
        userId: grace,
        displayName: 'grace',
        handle: null,
        avatarUrl: null,
      },
      status: 'open',
      currentRevision: 1,
      withdrawnReason: null,
      createdAt: expect.any(String) as string,
      updatedAt: expect.any(String) as string,
      version: 1,
    };
    const first = {
      number: 1,
      note: 'The cut, 1:12.',
      links: [CUT],
      files: [cover],
      via: 'web',
      submittedAt: created.createdAt,
    };
    expect(created).toEqual({ ...submitted, revisions: [first] });
    const submission = `${project}/submissions/${String(created.id)}`;
    expect(await json(await call('GET', submission, 'alan'), 200)).toEqual(created);

    const revised = await json(
      await call('POST', `${submission}/revisions`, 'grace', { links: [SHORTER_CUT] }),
      201,
    );
    expect(revised).toMatchObject({ currentRevision: 2, version: 2, status: 'open' });
    expect(revised.revisions).toEqual([
      {
        number: 2,
        note: null,
        links: [SHORTER_CUT],
        files: [],
        via: 'web',
        submittedAt: expect.any(String) as string,
      },
      first,
    ]);

    const listed = await json(await call('GET', `${project}/submissions`, 'ada'), 200);
    expect(listed).toEqual({
      items: [{ ...submitted, currentRevision: 2, version: 2, updatedAt: revised.updatedAt }],
      nextCursor: null,
    });

    const withdrawn = await json(await call('POST', `${submission}/withdraw`, 'ada'), 200);
    expect(withdrawn).toMatchObject({
      status: 'withdrawn',
      withdrawnReason: 'withdrawn',
      task: { status: 'in_progress' },
      version: 3,
    });
    const open = await json(await call('GET', `${project}/submissions?status=open`, 'ada'), 200);
    expect(open.items).toEqual([]);
  });

  it('answers what the rules refuse with problems', async () => {
    const { call, json, project, trailer } = await setup();
    const submit = (name: string, body: unknown) =>
      call('POST', `${project}/submissions`, name, body);

    const invalid = await problemOf(
      await submit('grace', { taskId: trailer.id, links: ['http://example.com/cut', CUT, CUT] }),
      422,
    );
    expect(invalid).toMatchObject({ code: 'submission_invalid' });
    expect(invalid.errors?.map(({ path, code }) => [path, code])).toEqual([
      ['links.0', 'url_not_https'],
      ['links.2', 'link_repeated'],
    ]);
    expect((await problemOf(await submit('grace', { taskId: trailer.id }), 422)).errors).toEqual([
      expect.objectContaining({ path: 'links', code: 'proof_required' }),
    ]);
    await problemOf(await submit('grace', { taskId: trailer.id, links: [CUT], extra: 1 }), 400);
    expect(
      (await problemOf(await submit('ada', { taskId: trailer.id, links: [CUT] }), 403)).code,
    ).toBe('not_allowed');
    expect(
      (await problemOf(await submit('linus', { taskId: trailer.id, links: [CUT] }), 404)).code,
    ).toBe('project_not_found');

    const { id } = (await json(
      await submit('grace', { taskId: trailer.id, links: [CUT] }),
      201,
    )) as {
      id: string;
    };

    expect(
      await problemOf(await submit('grace', { taskId: trailer.id, links: [CUT] }), 409),
    ).toMatchObject({
      code: 'submission_exists',
      details: { submissionId: id },
    });
    const move = await call('POST', `${project}/tasks/${trailer.id}/move`, 'ada', {
      status: 'done',
      afterId: null,
    });
    expect((await problemOf(move, 409)).code).toBe('task_in_review');
    const removed = await call('DELETE', `${project}/tasks/${trailer.id}`, 'ada');
    expect((await problemOf(removed, 409)).code).toBe('task_has_submission');
    expect(
      (await problemOf(await call('GET', `${project}/submissions/nope`, 'grace'), 404)).code,
    ).toBe('submission_not_found');
    await problemOf(await call('GET', `${project}/submissions?status=sent`, 'grace'), 400);
    await problemOf(await call('GET', `${project}/submissions?taskId=T-1`, 'grace'), 400);
    expect(
      (await problemOf(await call('POST', `${project}/submissions/${id}/withdraw`, 'alan'), 403))
        .code,
    ).toBe('not_allowed');
  });

  it('keeps the review policy, its version as the ETag, for owners to change with If-Match', async () => {
    const { call, json, project, ada } = await setup();
    const policy = `${project}/review-policy`;
    const patch = (name: string, body: unknown, version?: string) =>
      call('PATCH', policy, name, body, version === undefined ? {} : { 'If-Match': version });

    const read = await call('GET', policy, 'grace');

    expect(read.headers.get('etag')).toBe('"1"');
    expect(await json(read, 200)).toEqual({
      requiredOwnerApprovals: 1,
      allowSoleOwnerSelfApproval: true,
      updatedBy: null,
      updatedAt: null,
      version: 1,
    });

    await problemOf(await patch('ada', { allowSoleOwnerSelfApproval: false }), 400);
    await problemOf(
      await patch('ada', { allowSoleOwnerSelfApproval: false, extra: 1 }, '"1"'),
      400,
    );
    expect((await problemOf(await patch('grace', {}, '"1"'), 403)).code).toBe('not_allowed');

    const changed = await patch('ada', { allowSoleOwnerSelfApproval: false }, '"1"');

    expect(changed.headers.get('etag')).toBe('"2"');
    expect(await json(changed, 200)).toEqual({
      requiredOwnerApprovals: 1,
      allowSoleOwnerSelfApproval: false,
      updatedBy: ada,
      updatedAt: expect.any(String) as string,
      version: 2,
    });
    expect((await problemOf(await patch('ada', {}, '"1"'), 412)).code).toBe('stale_version');
    const tooMany = await problemOf(await patch('ada', { requiredOwnerApprovals: 2 }, '"2"'), 422);
    expect(tooMany).toMatchObject({
      code: 'review_policy_invalid',
      errors: [
        expect.objectContaining({ path: 'requiredOwnerApprovals', code: 'more_than_owners' }),
      ],
    });
  });
});
