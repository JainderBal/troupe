import { describe, expect, it } from 'vitest';
import { createTestApp } from '../../testing/http.js';
import { signedInAs } from '../../testing/identity.js';
import { addMember } from '../../testing/projects.js';
import type { Problem } from '../problem.js';

interface ProposalBody {
  id: string;
  status: string;
}

async function setup() {
  const { app, projects } = createTestApp();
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
  const grace = await idOf('grace');
  await addMember(projects, projectId, grace);
  /** Grace's Claude Code proposes, as its tool would. */
  const propose = async (...titles: string[]) =>
    (
      await projects.taskProposals.propose(
        { userId: grace, via: 'claude_code' },
        projectId,
        titles.map((title) => ({ title, suggestedAssigneeId: grace })),
      )
    ).map(({ proposal }) => proposal.id);
  const proposals = `/api/v1/projects/${projectId}/task-proposals`;
  return { call, propose, proposals, projectId, grace };
}

async function problemOf(response: Response, status: number): Promise<Problem> {
  expect(response.status).toBe(status);
  expect(response.headers.get('content-type')).toBe('application/problem+json');
  return (await response.json()) as Problem;
}

describe('task proposal routes', () => {
  it('list proposals with the tasks they may repeat, and decide them', async () => {
    const { call, propose, proposals, projectId, grace } = await setup();
    const board = await call('POST', `/api/v1/projects/${projectId}/tasks`, 'ada', {
      title: 'Cut the trailer',
    });
    const { id: existing } = (await board.json()) as { id: string };
    const [trailer, bus] = await propose('Cut the trailer', 'Book the bus');

    const listed = await call('GET', `${proposals}?status=pending`, 'grace');
    expect(listed.status).toBe(200);
    const page = (await listed.json()) as {
      items: { proposal: ProposalBody; duplicates: { id: string; ref: string }[] }[];
      nextCursor: string | null;
    };
    expect(page.nextCursor).toBeNull();
    expect(page.items.map(({ proposal }) => proposal.id)).toEqual([bus, trailer]);
    expect(page.items[1]).toEqual({
      proposal: {
        id: trailer,
        projectId,
        title: 'Cut the trailer',
        description: null,
        kind: 'work',
        suggestedAssigneeId: grace,
        dueDate: null,
        sourceMessageIds: [],
        status: 'pending',
        proposedBy: grace,
        via: 'claude_code',
        createdAt: '2026-02-01T10:00:00.000Z',
        decidedBy: null,
        decidedAt: null,
        taskId: null,
        rejectReason: null,
        version: 1,
      },
      duplicates: [expect.objectContaining({ id: existing, ref: 'T-1' })],
    });

    // Accepting needs no body: the proposal goes on the board as it is.
    const accepted = await call('POST', `${proposals}/${bus!}/accept`, 'ada');
    expect(accepted.status).toBe(200);
    const { proposal, task } = (await accepted.json()) as {
      proposal: ProposalBody & { taskId: string; decidedAt: string };
      task: { id: string };
    };
    expect(proposal).toMatchObject({ id: bus, status: 'accepted', taskId: task.id });
    expect(proposal.decidedAt).toBe('2026-02-01T10:00:00.000Z');
    expect(task).toMatchObject({ ref: 'T-2', title: 'Book the bus', assigneeId: grace });

    const rejected = await call('POST', `${proposals}/${trailer!}/reject`, 'grace', {
      reason: 'We have it.',
    });
    expect(rejected.status).toBe(200);
    expect(await rejected.json()).toMatchObject({
      id: trailer,
      status: 'rejected',
      rejectReason: 'We have it.',
      taskId: null,
    });

    const decided = await call('GET', proposals, 'ada');
    const all = (await decided.json()) as { items: { proposal: ProposalBody; duplicates: [] }[] };
    expect(all.items.map(({ proposal: { status }, duplicates }) => [status, duplicates])).toEqual([
      ['accepted', []],
      ['rejected', []],
    ]);
  });

  it('let a member propose from the chat, naming who and when', async () => {
    const { call, proposals, projectId, grace } = await setup();
    const made = await call('POST', proposals, 'ada', {
      proposals: [{ title: 'Cut the trailer', suggestedAssigneeId: grace, dueDate: '2026-02-20' }],
    });
    expect(made.status).toBe(201);
    const { items } = (await made.json()) as {
      items: { proposal: ProposalBody & Record<string, unknown>; duplicates: [] }[];
    };
    expect(items).toHaveLength(1);
    expect(items[0]!.proposal).toMatchObject({
      projectId,
      title: 'Cut the trailer',
      suggestedAssigneeId: grace,
      dueDate: '2026-02-20',
      status: 'pending',
      via: 'web',
    });
    expect(items[0]!.duplicates).toEqual([]);

    const stranger = await call('POST', proposals, 'ada', {
      proposals: [{ title: 'Book the bus', suggestedAssigneeId: projectId }],
    });
    expect((await problemOf(stranger, 422)).code).toBe('task_proposal_invalid');
    const empty = await call('POST', proposals, 'ada', { proposals: [] });
    expect(empty.status).toBe(400);
    const outsider = await call('POST', proposals, 'linus', { proposals: [{ title: 'x' }] });
    expect(outsider.status).toBe(404);
  });

  it('answer with problems for what cannot be done', async () => {
    const { call, propose, proposals } = await setup();
    const [trailer] = await propose('Cut the trailer');
    const accept = `${proposals}/${trailer!}/accept`;

    for (const response of [
      await call('GET', `${proposals}?status=maybe`, 'ada'),
      // A proposal goes on the board in To do, so it takes no blocked reason.
      await call('POST', accept, 'ada', { blockedReason: 'Waiting' }),
      await call('POST', accept, 'ada', { assigneeId: 'grace' }),
    ]) {
      expect((await problemOf(response, 400)).code).toBe('invalid_request');
    }
    expect(
      await problemOf(
        await call('POST', `${proposals}/${trailer!}/reject`, 'ada', { reason: 'x'.repeat(501) }),
        422,
      ),
    ).toMatchObject({
      code: 'task_proposal_invalid',
      errors: [{ path: 'reason', code: 'reason_too_long' }],
    });
    expect((await call('POST', accept, 'grace', { title: 'Cut the teaser' })).status).toBe(200);
    expect(await problemOf(await call('POST', accept, 'ada'), 409)).toMatchObject({
      code: 'task_proposal_decided',
      details: { status: 'accepted' },
    });
    expect(
      (
        await problemOf(
          await call('POST', `${proposals}/00000000-0000-7000-8000-0000000000ff/reject`, 'ada'),
          404,
        )
      ).code,
    ).toBe('task_proposal_not_found');
  });
});
