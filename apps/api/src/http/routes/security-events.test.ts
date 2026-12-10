import { describe, expect, it } from 'vitest';
import type { Actor } from '../../domain/users.js';
import { createTestApp } from '../../testing/http.js';
import { signedInAs } from '../../testing/identity.js';
import type { Problem } from '../problem.js';

interface EntryJson {
  readonly id: string;
  readonly type: string;
  readonly [field: string]: unknown;
}

interface PageJson {
  readonly items: EntryJson[];
  readonly nextCursor: string | null;
}

/** Ada, who made an agent token, used it from Claude Code, and revoked it. */
async function setup() {
  const testApp = createTestApp();
  const { identity, projects, clock } = testApp;
  clock.set('2027-03-01T15:00:00.000Z');
  const actor = async (name: string): Promise<Actor> => {
    const result = await identity.identity.authenticate(new Headers(signedInAs(name)));
    if (!result.ok) throw new Error(`could not sign ${name} in`);
    return result.actor;
  };
  const ada = await actor('ada');
  await actor('grace');
  const { token, secret } = await projects.agentTokens.create(ada, { name: 'Laptop' });
  clock.advance({ minutes: 1 });
  expect((await projects.agentTokens.authenticate(`Bearer ${secret}`)).ok).toBe(true);
  clock.advance({ minutes: 1 });
  await projects.agentTokens.revoke(ada, token.id);
  for (const event of await projects.relayActivity()) {
    await projects.unitOfWork.run(() => projects.securityEvents.record(event));
  }
  const list = (name: string, query = '') =>
    testApp.app.request(`/api/v1/me/security-events${query}`, { headers: signedInAs(name) });
  return { ...testApp, ada, token, secret, list };
}

describe('security event routes', () => {
  it("lists the caller's own log, newest first, a page at a time, never a secret", async () => {
    const { ada, token, secret, list } = await setup();

    const response = await list('ada', '?limit=2');
    expect(response.status).toBe(200);
    const first = (await response.json()) as PageJson;
    expect(first.items).toEqual([
      {
        id: expect.any(String) as string,
        type: 'agent_token.revoked',
        projectId: null,
        actor: { userId: ada.userId, displayName: 'ada', handle: null, avatarUrl: null },
        via: 'web',
        details: {
          tokenId: token.id,
          prefix: `trp_${token.prefix}`,
          limitedTo: null,
          reason: 'revoked',
        },
        occurredAt: '2027-03-01T15:02:00.000Z',
      },
      expect.objectContaining({
        type: 'agent_token.first_used',
        via: 'claude_code',
        occurredAt: '2027-03-01T15:01:00.000Z',
      }),
    ]);
    expect(first.nextCursor).toEqual(expect.any(String));

    const rest = (await (
      await list('ada', `?limit=2&cursor=${encodeURIComponent(first.nextCursor!)}`)
    ).json()) as PageJson;
    expect(rest.items.map(({ type }) => type)).toEqual(['agent_token.created']);
    expect(rest.nextCursor).toBeNull();
    expect(JSON.stringify([first, rest])).not.toContain(secret);
  });

  it("shows no one else's log", async () => {
    const { list } = await setup();

    const response = await list('grace');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ items: [], nextCursor: null });
  });

  it('refuses a cursor no page handed out, and a limit out of range', async () => {
    const { list } = await setup();

    const badCursor = await list('ada', '?cursor=not-a-cursor');
    expect(badCursor.status).toBe(422);
    expect(((await badCursor.json()) as Problem).code).toBe('invalid_cursor');
    expect((await list('ada', '?limit=0')).status).toBe(400);
  });
});
