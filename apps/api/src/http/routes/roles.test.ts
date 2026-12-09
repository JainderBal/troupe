import { describe, expect, it } from 'vitest';
import { createTestApp } from '../../testing/http.js';
import { signedInAs } from '../../testing/identity.js';
import { addMember } from '../../testing/projects.js';
import type { Problem } from '../problem.js';

interface RoleBody {
  readonly id: string;
  readonly title: string;
  readonly status: string;
  readonly version: number;
}

async function setup() {
  const testApp = createTestApp();
  const { app, clock } = testApp;
  const call = (method: string, path: string, name: string, body?: unknown, version?: string) =>
    app.request(path, {
      method,
      headers: {
        ...signedInAs(name),
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...(version === undefined ? {} : { 'If-Match': version }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const created = await call('POST', '/api/v1/projects', 'ada', { title: 'Spring launch' });
  const { id: projectId } = (await created.json()) as { id: string };
  const grace = (await (await call('GET', '/api/v1/me', 'grace')).json()) as { id: string };
  await addMember(testApp.projects, projectId, grace.id);
  const roles = `/api/v1/projects/${projectId}/roles`;
  /** Ada opens a role with these fields, and gets it back. */
  const open = async (fields: Record<string, unknown>) => {
    const response = await call('POST', roles, 'ada', { pay: { kind: 'credit' }, ...fields });
    expect(response.status).toBe(201);
    return (await response.json()) as RoleBody;
  };
  return { call, clock, open, projectId, roles };
}

async function problemOf(response: Response, status: number): Promise<Problem> {
  expect(response.status).toBe(status);
  expect(response.headers.get('content-type')).toBe('application/problem+json');
  return (await response.json()) as Problem;
}

describe('the role routes', () => {
  it('open a role with what it pays, and list it for members', async () => {
    const { call, clock, projectId, roles } = await setup();

    const response = await call('POST', roles, 'ada', {
      title: 'Editor',
      description: 'Cuts the film.',
      pay: { kind: 'fixed', cents: 50_000, currency: 'USD' },
      slots: 2,
      questions: ['What have you cut?'],
    });

    expect(response.status).toBe(201);
    expect(response.headers.get('etag')).toBe('"1"');
    const editor = (await response.json()) as RoleBody;
    expect(editor).toEqual({
      id: expect.any(String) as string,
      projectId,
      title: 'Editor',
      description: 'Cuts the film.',
      pay: { kind: 'fixed', cents: 50_000, currency: 'usd' },
      slots: 2,
      adultsOnly: true,
      inPerson: false,
      location: null,
      questions: ['What have you cut?'],
      videoRequired: true,
      status: 'open',
      position: expect.any(String) as string,
      createdAt: clock.now().toISOString(),
      updatedAt: clock.now().toISOString(),
      version: 1,
    });
    const listed = await call('GET', roles, 'grace');
    expect(listed.status).toBe(200);
    expect(await listed.json()).toEqual({ items: [editor] });
  });

  it('refuse pay out of range with 422, and pay of no known shape with 400', async () => {
    const { call, open, roles } = await setup();
    const opened = (fields: Record<string, unknown>) =>
      call('POST', roles, 'ada', { title: 'Editor', ...fields });

    for (const [pay, path, code] of [
      [{ kind: 'share', bps: 10_001 }, 'pay.bps', 'share_invalid'],
      [{ kind: 'share', bps: 0 }, 'pay.bps', 'share_invalid'],
      [{ kind: 'fixed', cents: -5_000, currency: 'usd' }, 'pay.cents', 'amount_invalid'],
      [{ kind: 'fixed', cents: 5_000, currency: 'jpy' }, 'pay.currency', 'unsupported_currency'],
    ] as const) {
      expect(await problemOf(await opened({ pay }), 422)).toMatchObject({
        code: 'role_invalid',
        errors: [{ path, code }],
      });
    }
    for (const fields of [
      { pay: { kind: 'equity', bps: 500 } },
      { pay: { kind: 'share', bps: 500, cents: 100 } },
      { pay: { kind: 'share', bps: 12.5 } },
      { pay: { kind: 'credit' }, salary: 100 },
      {},
    ]) {
      expect((await opened(fields)).status).toBe(400);
    }

    await open({ title: 'Director', pay: { kind: 'share', bps: 6_000 } });
    expect(
      await problemOf(await opened({ pay: { kind: 'share', bps: 2_001 }, slots: 2 }), 422),
    ).toMatchObject({
      code: 'role_invalid',
      errors: [{ path: 'pay.bps', code: 'shares_over_total' }],
    });
  });

  it('keep a paid or in-person role for adults, and an in-person role somewhere', async () => {
    const { call, roles } = await setup();

    const refused = await call('POST', roles, 'ada', {
      title: 'Grip',
      pay: { kind: 'share', bps: 500 },
      inPerson: true,
      adultsOnly: false,
    });

    expect(await problemOf(refused, 422)).toMatchObject({
      code: 'role_invalid',
      errors: [
        { path: 'location', code: 'location_required' },
        { path: 'adultsOnly', code: 'adults_only_required' },
      ],
    });
  });

  it('change a role as of the version in If-Match, and refuse a stale one with 412', async () => {
    const { call, open, roles } = await setup();
    const runner = await open({ title: 'Runner' });
    const role = `${roles}/${runner.id}`;

    const changed = await call('PATCH', role, 'ada', { title: 'Lead runner' }, '"1"');
    expect(changed.status).toBe(200);
    expect(changed.headers.get('etag')).toBe('"2"');
    expect(await changed.json()).toMatchObject({ title: 'Lead runner', version: 2 });

    const stale = await call('PATCH', role, 'ada', { title: 'Again' }, '"1"');
    expect(await problemOf(stale, 412)).toMatchObject({ code: 'stale_version' });
    expect((await call('PATCH', role, 'ada', { title: 'Again' })).status).toBe(400);
    expect((await call('PATCH', role, 'ada', {}, '"2"')).status).toBe(400);
    expect((await call('PATCH', role, 'ada', { status: 'closed' }, '"2"')).status).toBe(400);
  });

  it('close, reopen and move roles', async () => {
    const { call, open, roles } = await setup();
    const director = await open({ title: 'Director' });
    const editor = await open({ title: 'Editor' });
    const at = (role: RoleBody, action: string) => `${roles}/${role.id}/${action}`;

    const closed = await call('POST', at(editor, 'close'), 'ada');
    expect(closed.status).toBe(200);
    expect(closed.headers.get('etag')).toBe('"2"');
    expect(await closed.json()).toMatchObject({ status: 'closed', version: 2 });
    const reopened = await call('POST', at(editor, 'reopen'), 'ada');
    expect(await reopened.json()).toMatchObject({ status: 'open', version: 3 });

    const moved = await call('POST', at(editor, 'move'), 'ada', { afterId: null });
    expect(moved.status).toBe(200);
    expect(moved.headers.get('etag')).toBe('"4"');
    const listed = (await (await call('GET', roles, 'ada')).json()) as { items: RoleBody[] };
    expect(listed.items.map(({ title }) => title)).toEqual(['Editor', 'Director']);

    const misplaced = await call('POST', at(director, 'move'), 'ada', { afterId: director.id });
    expect(await problemOf(misplaced, 422)).toMatchObject({
      code: 'role_invalid',
      errors: [{ path: 'afterId', code: 'position_invalid' }],
    });
    expect((await call('POST', at(director, 'move'), 'ada', { afterId: 'first' })).status).toBe(
      400,
    );
  });
});
