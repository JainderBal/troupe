import { describe, expect, it } from 'vitest';
import { INVITATION_TTL_MS } from '../../domain/invitations.js';
import { createTestApp, type TestAppOptions } from '../../testing/http.js';
import { signedInAs } from '../../testing/identity.js';
import { addMember } from '../../testing/projects.js';
import type { Problem } from '../problem.js';

interface PersonBody {
  userId: string;
  displayName: string;
  handle: string | null;
  avatarUrl: string | null;
}

interface InvitationBody {
  id: string;
  project: { id: string; title: string };
  status: string;
  invitee: PersonBody | null;
  inviteeEmail: string | null;
  sentBy: PersonBody | null;
  suggestedBy: PersonBody | null;
  expiresAt: string;
  createdAt: string;
  respondedAt: string | null;
}

async function setup(options: TestAppOptions = {}) {
  const testApp = createTestApp(options);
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
  const me = async (name: string) =>
    (await (await call('GET', '/api/v1/me', name)).json()) as { id: string; version: number };
  const created = await call('POST', '/api/v1/projects', 'ada', { title: 'Spring launch' });
  const { id: projectId } = (await created.json()) as { id: string };
  const base = `/api/v1/projects/${projectId}`;
  /** Gives `name` a handle, through the profile API. */
  const handle = async (name: string) => {
    const { version } = await me(name);
    const response = await app.request('/api/v1/me/profile', {
      method: 'PATCH',
      headers: {
        ...signedInAs(name),
        'Content-Type': 'application/json',
        'If-Match': `"${version}"`,
      },
      body: JSON.stringify({ handle: name }),
    });
    expect(response.status).toBe(200);
  };
  const invite = async (name: string, body: unknown) => {
    const response = await call('POST', `${base}/invitations`, name, body);
    expect(response.status).toBe(201);
    return (await response.json()) as InvitationBody;
  };
  /** The token in the link of the newest email in the development mailbox. */
  const lastToken = async () => {
    const mailbox = (await (await call('GET', '/api/dev/mailbox', null)).json()) as {
      emails: { text: string | null }[];
    };
    const token = /#token=([\w-]+)/.exec(mailbox.emails[0]?.text ?? '')?.[1];
    if (token === undefined) throw new Error('the newest email has no link with a token');
    return token;
  };
  const join = async (name: string) => addMember(testApp.projects, projectId, (await me(name)).id);
  return { ...testApp, call, me, handle, invite, lastToken, join, projectId, base };
}

async function problemOf(response: Response): Promise<Problem> {
  expect(response.headers.get('content-type')).toBe('application/problem+json');
  return (await response.json()) as Problem;
}

describe('POST /api/v1/projects/{projectId}/invitations', () => {
  it("sends an owner's invitation by handle, showing who is invited and by whom", async () => {
    const { handle, invite, me, projectId } = await setup();
    await handle('grace');
    const grace = await me('grace');
    const ada = await me('ada');

    const invitation = await invite('ada', { handle: 'grace' });

    expect(invitation).toEqual({
      id: expect.any(String) as string,
      project: { id: projectId, title: 'Spring launch' },
      status: 'pending',
      invitee: { userId: grace.id, displayName: 'grace', handle: 'grace', avatarUrl: null },
      inviteeEmail: null,
      // Only while email is off does an owner get a link to pass on.
      link: null,
      sentBy: { userId: ada.id, displayName: 'ada', handle: null, avatarUrl: null },
      suggestedBy: null,
      expiresAt: new Date(Date.parse('2026-02-01T10:00:00.000Z') + INVITATION_TTL_MS).toISOString(),
      createdAt: '2026-02-01T10:00:00.000Z',
      respondedAt: null,
    });
  });

  it('refuses a body naming nobody, or with fields it does not know', async () => {
    const { call, base } = await setup();

    const empty = await call('POST', `${base}/invitations`, 'ada', {});
    expect(empty.status).toBe(422);
    expect(await problemOf(empty)).toMatchObject({
      code: 'invitation_invalid',
      errors: [{ path: 'handle', code: 'invitee_missing' }],
    });

    const unknown = await call('POST', `${base}/invitations`, 'ada', {
      email: 'grace@example.com',
      role: 'owner',
    });
    expect(unknown.status).toBe(400);
    expect((await problemOf(unknown)).code).toBe('invalid_request');
  });

  it("turns a member's invitation into a suggestion that an owner approves", async () => {
    const { call, base, invite, join, me } = await setup();
    await join('grace');

    const suggested = await invite('grace', { email: 'newcomer@example.com' });
    expect(suggested).toMatchObject({
      status: 'suggested',
      inviteeEmail: 'newcomer@example.com',
      sentBy: null,
      suggestedBy: { userId: (await me('grace')).id },
    });

    const refused = await call('POST', `${base}/invitations/${suggested.id}/approve`, 'grace');
    expect(refused.status).toBe(403);
    const approved = await call('POST', `${base}/invitations/${suggested.id}/approve`, 'ada');
    expect(approved.status).toBe(200);
    expect(await approved.json()).toMatchObject({
      status: 'pending',
      sentBy: { displayName: 'ada' },
      suggestedBy: { displayName: 'grace' },
    });
  });
});

describe('an invitation by email, from link to membership', () => {
  it('previews signed out, is claimed by the address it went to, and joins on accept', async () => {
    const { call, base, invite, lastToken, me } = await setup();
    const sent = await invite('ada', { email: 'linus@dev.troupe.localhost' });
    const token = await lastToken();

    const preview = await call('POST', '/api/v1/public/invitations/preview', null, { token });
    expect(preview.status).toBe(200);
    expect(await preview.json()).toEqual({
      projectTitle: 'Spring launch',
      inviterName: 'ada',
      emailHint: 'l…@dev.troupe.localhost',
      expiresAt: sent.expiresAt,
    });

    const wrongPerson = await call('POST', '/api/v1/invitations/claim', 'grace', { token });
    expect(wrongPerson.status).toBe(403);
    expect((await problemOf(wrongPerson)).code).toBe('email_mismatch');

    const claimed = await call('POST', '/api/v1/invitations/claim', 'linus', { token });
    expect(claimed.status).toBe(200);
    const linus = await me('linus');
    expect(await claimed.json()).toMatchObject({ id: sent.id, invitee: { userId: linus.id } });

    const mine = await call('GET', '/api/v1/me/invitations', 'linus');
    expect(mine.status).toBe(200);
    expect(((await mine.json()) as { items: InvitationBody[] }).items.map(({ id }) => id)).toEqual([
      sent.id,
    ]);

    const accepted = await call('POST', `/api/v1/invitations/${sent.id}/accept`, 'linus');
    expect(accepted.status).toBe(200);
    expect(await accepted.json()).toMatchObject({
      status: 'accepted',
      respondedAt: '2026-02-01T10:00:00.000Z',
    });
    const members = await call('GET', `${base}/members`, 'linus');
    expect(members.status).toBe(200);
  });

  it('keeps the token out of URLs: a malformed one is refused before any lookup', async () => {
    const { call } = await setup();
    const short = await call('POST', '/api/v1/public/invitations/preview', null, { token: 'x' });
    expect(short.status).toBe(400);
    const unknown = await call('POST', '/api/v1/public/invitations/preview', null, {
      token: 'x'.repeat(43),
    });
    expect(unknown.status).toBe(404);
    expect((await problemOf(unknown)).code).toBe('invitation_not_found');
  });

  it('stops working once revoked, and is gone once expired', async () => {
    const { call, base, invite, lastToken, clock } = await setup();
    const revoked = await invite('ada', { email: 'first@example.com' });
    const revokedToken = await lastToken();
    const revoke = await call('POST', `${base}/invitations/${revoked.id}/revoke`, 'ada');
    expect(revoke.status).toBe(200);
    const afterRevoke = await call('POST', '/api/v1/public/invitations/preview', null, {
      token: revokedToken,
    });
    expect(afterRevoke.status).toBe(409);
    expect((await problemOf(afterRevoke)).code).toBe('invitation_revoked');

    await invite('ada', { email: 'second@example.com' });
    const expiringToken = await lastToken();
    clock.advance({ ms: INVITATION_TTL_MS });
    const expired = await call('POST', '/api/v1/public/invitations/preview', null, {
      token: expiringToken,
    });
    expect(expired.status).toBe(410);
    expect(await problemOf(expired)).toMatchObject({ code: 'invitation_expired', status: 410 });
  });
});

describe('invitations while email is off (EMAIL_MODE=disabled)', () => {
  /** A link's token, as the web app reads it from the fragment. */
  const tokenOf = (link: string) => new URL(link).hash.replace(/^#token=/, '');

  it('give the owner each link to pass on, kept nowhere, which only the invited address claims', async () => {
    const { call, base, join } = await setup({ projects: { emailDisabled: true } });

    const created = await call('POST', `${base}/invitations`, 'ada', {
      email: 'linus@dev.troupe.localhost',
    });
    expect(created.status).toBe(201);
    // The link carries the token: no cache and no idempotency replay may keep it.
    expect(created.headers.get('cache-control')).toBe('no-store');
    const sent = (await created.json()) as InvitationBody & { link: string };
    expect(sent.link).toMatch(/^https:\/\/app\.troupe\.test\/invitations\/claim#token=[\w-]{43}$/);
    const mailbox = await call('GET', '/api/dev/mailbox', null);
    expect(((await mailbox.json()) as { emails: unknown[] }).emails).toEqual([]);

    const token = tokenOf(sent.link);
    const wrongPerson = await call('POST', '/api/v1/invitations/claim', 'grace', { token });
    expect((await problemOf(wrongPerson)).code).toBe('email_mismatch');
    const claimed = await call('POST', '/api/v1/invitations/claim', 'linus', { token });
    expect(claimed.status).toBe(200);

    // A member's suggestion has no link until an owner sends it; sending it again makes a new one.
    await join('grace');
    const suggested = await call('POST', `${base}/invitations`, 'grace', {
      email: 'alan@example.com',
    });
    expect(suggested.headers.get('cache-control')).toBeNull();
    const suggestion = (await suggested.json()) as InvitationBody & { link: string | null };
    expect(suggestion).toMatchObject({ status: 'suggested', link: null });
    const approved = await call('POST', `${base}/invitations/${suggestion.id}/approve`, 'ada');
    expect(approved.headers.get('cache-control')).toBe('no-store');
    const { link: first } = (await approved.json()) as { link: string };
    const resent = await call('POST', `${base}/invitations/${suggestion.id}/resend`, 'ada');
    expect(resent.headers.get('cache-control')).toBe('no-store');
    const { link: second } = (await resent.json()) as { link: string };
    expect(second).not.toBe(first);
    const old = await call('POST', '/api/v1/public/invitations/preview', null, {
      token: tokenOf(first),
    });
    expect(old.status).toBe(404);
    const current = await call('POST', '/api/v1/public/invitations/preview', null, {
      token: tokenOf(second),
    });
    expect(current.status).toBe(200);
  });
});

describe('answering and listing invitations', () => {
  it('declines, and an answered invitation cannot be answered again', async () => {
    const { call, handle, invite } = await setup();
    await handle('grace');
    const sent = await invite('ada', { handle: 'grace' });

    const declined = await call('POST', `/api/v1/invitations/${sent.id}/decline`, 'grace');
    expect(declined.status).toBe(200);
    expect(await declined.json()).toMatchObject({ status: 'declined' });

    const again = await call('POST', `/api/v1/invitations/${sent.id}/accept`, 'grace');
    expect(again.status).toBe(409);
    expect((await problemOf(again)).code).toBe('invitation_declined');
    const stranger = await call('POST', `/api/v1/invitations/${sent.id}/accept`, 'linus');
    expect(stranger.status).toBe(404);
  });

  it('resends with a new link', async () => {
    const { call, base, invite, lastToken } = await setup();
    const sent = await invite('ada', { email: 'newcomer@example.com' });
    const first = await lastToken();

    const resent = await call('POST', `${base}/invitations/${sent.id}/resend`, 'ada');

    expect(resent.status).toBe(200);
    expect(await lastToken()).not.toBe(first);
  });

  it("lists a project's invitations newest first, by status, a page at a time", async () => {
    const { call, base, invite, join } = await setup();
    await join('grace');
    const first = await invite('ada', { email: 'a@example.com' });
    const second = await invite('grace', { email: 'b@example.com' });

    const page = await call('GET', `${base}/invitations?limit=1`, 'grace');
    expect(page.status).toBe(200);
    const body = (await page.json()) as { items: InvitationBody[]; nextCursor: string | null };
    expect(body.items.map(({ id }) => id)).toEqual([second.id]);
    const next = await call(
      'GET',
      `${base}/invitations?limit=1&cursor=${encodeURIComponent(body.nextCursor ?? '')}`,
      'grace',
    );
    expect(((await next.json()) as { items: InvitationBody[] }).items.map(({ id }) => id)).toEqual([
      first.id,
    ]);

    const suggested = await call('GET', `${base}/invitations?status=suggested`, 'ada');
    expect(
      ((await suggested.json()) as { items: InvitationBody[] }).items.map(({ id }) => id),
    ).toEqual([second.id]);
    const badStatus = await call('GET', `${base}/invitations?status=lost`, 'ada');
    expect(badStatus.status).toBe(400);
  });
});
