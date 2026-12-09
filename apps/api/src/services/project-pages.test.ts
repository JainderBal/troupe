import { beforeEach, describe, expect, it } from 'vitest';
import { InvalidState, NotFound, Validation } from '../domain/errors.js';
import type { Project, ProjectFields } from '../domain/projects.js';
import type { Actor } from '../domain/users.js';
import type { OutboxEvent } from '../repositories/outbox.js';
import { FixedClock } from '../testing/fixed-clock.js';
import { createMemoryIdentity, type MemoryIdentity, signedInAs } from '../testing/identity.js';
import { MemoryLogger } from '../testing/memory-logger.js';
import { addMember, createMemoryProjects, type MemoryProjects } from '../testing/projects.js';
import { SequentialIds } from '../testing/sequential-ids.js';
import { TEST_WEB_ORIGIN } from '../testing/web-origin.js';
import { pitchFingerprint } from './pitch.js';

describe('ProjectPageService', () => {
  let clock: FixedClock;
  let identity: MemoryIdentity;
  let memory: MemoryProjects;

  beforeEach(() => {
    clock = new FixedClock('2026-12-01T10:00:00.000Z');
    const logger = new MemoryLogger();
    const ids = new SequentialIds();
    identity = createMemoryIdentity({ clock, ids, logger });
    memory = createMemoryProjects(identity, { clock, ids, logger });
  });

  /** Signs the development user `name` in, creating them on first use. */
  async function signIn(name: string): Promise<Actor> {
    const result = await identity.identity.authenticate(new Headers(signedInAs(name)));
    if (!result.ok) throw new Error(`could not sign ${name} in`);
    return result.actor;
  }

  const agent = (actor: Actor): Actor => ({ ...actor, via: 'claude_code' });

  /** A project owned by `owner`, with a description unless told otherwise, and `members`. */
  async function project(
    owner: Actor,
    fields: ProjectFields = { description: 'Two channels, one film.', plan: 'Week one: scripts.' },
    ...members: Actor[]
  ): Promise<Project> {
    const { project: created } = await memory.projects.create(owner, {
      title: 'Spring launch',
      ...fields,
    });
    for (const member of members) await addMember(memory, created.id, member.userId);
    return created;
  }

  async function stored(projectId: string): Promise<Project> {
    const current = await memory.projectRepository.get(projectId);
    if (current === null) throw new Error('the project is gone');
    return current;
  }

  async function setStatus(projectId: string, status: Project['status']): Promise<void> {
    await memory.projectRepository.update({ ...(await stored(projectId)), status });
  }

  /** The page and pitch events recorded so far, oldest first. */
  function events(): Pick<OutboxEvent, 'type' | 'payload'>[] {
    return [...identity.store.table<OutboxEvent>('outbox_events').values()]
      .filter(({ type }) => type.startsWith('project.page_') || type === 'project.pitch_recorded')
      .map(({ type, payload }) => ({ type, payload }));
  }

  const opened = (pitch: Project) => [
    { type: 'project.page_opened', payload: {} },
    { type: 'project.pitch_recorded', payload: { sha256: pitchFingerprint(pitch) } },
  ];

  /** The page's token, from the link the service gave. */
  function tokenOf(url: string | null): string {
    const prefix = `${TEST_WEB_ORIGIN}/p/`;
    expect(url?.startsWith(prefix)).toBe(true);
    return (url ?? '').slice(prefix.length);
  }

  describe('get', () => {
    it('shows an owner a draft page, with no link yet', async () => {
      const ada = await signIn('ada');
      const created = await project(ada);

      expect(await memory.pages.get(ada, created.id)).toEqual({
        status: 'draft',
        url: null,
        openedAt: null,
        closedAt: null,
      });
    });

    it('refuses members, agents and strangers', async () => {
      const [ada, grace, linus] = [
        await signIn('ada'),
        await signIn('grace'),
        await signIn('linus'),
      ];
      const created = await project(ada, undefined, grace);

      await expect(memory.pages.get(grace, created.id)).rejects.toMatchObject({
        code: 'not_allowed',
        details: { action: 'page.read' },
      });
      await expect(memory.pages.get(agent(ada), created.id)).rejects.toMatchObject({
        code: 'agent_not_allowed',
      });
      await expect(memory.pages.get(linus, created.id)).rejects.toThrow(NotFound);
    });
  });

  describe('visits', () => {
    it("gives owners 90 days of visits, in the project's time zone", async () => {
      const ada = await signIn('ada');
      const created = await project(ada, {
        description: 'Two channels, one film.',
        timezone: 'America/Toronto',
      });
      const { url } = await memory.pages.open(ada, created.id);
      const visitor = { address: '203.0.113.7', userAgent: 'Firefox', ref: null, userId: null };
      await memory.publicPages.view(tokenOf(url), visitor);

      // 03:00 on 2 December in UTC is still 1 December in Toronto.
      clock.set('2026-12-02T03:00:00.000Z');
      expect(await memory.pages.visits(ada, created.id)).toEqual({
        from: '2026-09-03',
        to: '2026-12-01',
        items: [{ day: '2026-12-01', memberId: null, visits: 1 }],
      });

      // Ninety days on, that day has dropped out of the window.
      clock.advance({ days: 90 });
      expect(await memory.pages.visits(ada, created.id)).toEqual({
        from: '2026-12-02',
        to: '2027-03-01',
        items: [],
      });
    });

    it('refuses members, agents and strangers, and still answers once the project is done', async () => {
      const [ada, grace, linus] = [
        await signIn('ada'),
        await signIn('grace'),
        await signIn('linus'),
      ];
      const created = await project(ada, undefined, grace);

      await expect(memory.pages.visits(grace, created.id)).rejects.toMatchObject({
        code: 'not_allowed',
        details: { action: 'page.read' },
      });
      await expect(memory.pages.visits(agent(ada), created.id)).rejects.toMatchObject({
        code: 'agent_not_allowed',
      });
      await expect(memory.pages.visits(linus, created.id)).rejects.toThrow(NotFound);

      await setStatus(created.id, 'done');
      await expect(memory.pages.visits(ada, created.id)).resolves.toMatchObject({ items: [] });
    });
  });

  describe('open', () => {
    it('needs a description, which is what people with the link read', async () => {
      const ada = await signIn('ada');
      const created = await project(ada, { plan: 'All of it, in private.' });

      const error = await memory.pages.open(ada, created.id).catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(Validation);
      expect(error).toMatchObject({
        code: 'page_needs_description',
        fieldErrors: [{ path: 'description', code: 'page_needs_description' }],
      });
      expect((await stored(created.id)).pageStatus).toBe('draft');
      expect(events()).toEqual([]);
    });

    it('makes the link the first time, and records the pitch', async () => {
      const ada = await signIn('ada');
      const created = await project(ada);
      clock.advance({ minutes: 5 });

      const page = await memory.pages.open(ada, created.id);

      const token = tokenOf(page.url);
      expect(token).toMatch(/^[A-Za-z0-9_-]{22}$/);
      expect(page).toEqual({
        status: 'open',
        url: `${TEST_WEB_ORIGIN}/p/${token}`,
        openedAt: clock.now(),
        closedAt: null,
      });
      expect(await stored(created.id)).toEqual({
        ...created,
        pageStatus: 'open',
        pageToken: token,
        pageOpenedAt: clock.now(),
        pageClosedAt: null,
      });
      expect(events()).toEqual(opened(created));
    });

    it('keeps the link when an owner reopens it, and records the pitch again', async () => {
      const ada = await signIn('ada');
      const created = await project(ada);
      const first = await memory.pages.open(ada, created.id);
      await memory.pages.close(ada, created.id);
      clock.advance({ days: 1 });

      const again = await memory.pages.open(ada, created.id);

      expect(again).toEqual({
        status: 'open',
        url: first.url,
        openedAt: clock.now(),
        closedAt: null,
      });
      expect(events()).toEqual([
        ...opened(created),
        { type: 'project.page_closed', payload: {} },
        ...opened(created),
      ]);
    });

    it('changes nothing on an open page', async () => {
      const ada = await signIn('ada');
      const created = await project(ada);
      const first = await memory.pages.open(ada, created.id);
      clock.advance({ minutes: 1 });

      expect(await memory.pages.open(ada, created.id)).toEqual(first);
      expect(events()).toEqual(opened(created));
    });

    it("leaves the project's version alone, so an owner's If-Match stays good", async () => {
      const ada = await signIn('ada');
      const created = await project(ada);
      await memory.pages.open(ada, created.id);
      await memory.pages.rotate(ada, created.id);
      await memory.pages.close(ada, created.id);

      const current = await stored(created.id);
      expect(current.version).toBe(created.version);
      expect(current.updatedAt).toEqual(created.updatedAt);
      await expect(
        memory.projects.update(ada, created.id, created.version, { title: 'Summer launch' }),
      ).resolves.toMatchObject({ project: { title: 'Summer launch' } });
    });
  });

  describe('close', () => {
    it('stops the link working until an owner opens the page again', async () => {
      const ada = await signIn('ada');
      const created = await project(ada);
      const first = await memory.pages.open(ada, created.id);
      clock.advance({ hours: 2 });

      const page = await memory.pages.close(ada, created.id);

      expect(page).toEqual({
        status: 'closed',
        url: first.url,
        openedAt: first.openedAt,
        closedAt: clock.now(),
      });
      expect(events().at(-1)).toEqual({ type: 'project.page_closed', payload: {} });
    });

    it('changes nothing on a closed page', async () => {
      const ada = await signIn('ada');
      const created = await project(ada);
      await memory.pages.open(ada, created.id);
      const first = await memory.pages.close(ada, created.id);
      clock.advance({ minutes: 1 });

      expect(await memory.pages.close(ada, created.id)).toEqual(first);
      expect(events().filter(({ type }) => type === 'project.page_closed')).toHaveLength(1);
    });
  });

  describe('rotate', () => {
    it.each(['open', 'closed'] as const)(
      'gives an %s page a new link, and the old token is gone',
      async (status) => {
        const ada = await signIn('ada');
        const created = await project(ada);
        const first = await memory.pages.open(ada, created.id);
        if (status === 'closed') await memory.pages.close(ada, created.id);
        const before = await memory.pages.get(ada, created.id);

        const page = await memory.pages.rotate(ada, created.id);

        expect(page).toEqual({ ...before, url: expect.any(String) as string });
        const [oldToken, newToken] = [tokenOf(first.url), tokenOf(page.url)];
        expect(newToken).not.toBe(oldToken);
        expect((await stored(created.id)).pageToken).toBe(newToken);
        expect(events().at(-1)).toEqual({ type: 'project.page_rotated', payload: {} });
        // The link is the owners' to share: no event carries it.
        const recorded = JSON.stringify([...identity.store.table('outbox_events').values()]);
        expect(recorded).not.toContain(oldToken);
        expect(recorded).not.toContain(newToken);
      },
    );
  });

  it.each(['close', 'rotate'] as const)(
    'refuses to %s a page never opened, which has no link',
    async (action) => {
      const ada = await signIn('ada');
      const created = await project(ada);

      const error = await memory.pages[action](ada, created.id).catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(InvalidState);
      expect(error).toMatchObject({ code: 'page_not_opened' });
      expect(events()).toEqual([]);
    },
  );

  describe('who may change the page', () => {
    it.each([
      ['open', 'page.open'],
      ['close', 'page.close'],
      ['rotate', 'page.close'],
    ] as const)('lets only owners %s it', async (action, policy) => {
      const [ada, grace, linus] = [
        await signIn('ada'),
        await signIn('grace'),
        await signIn('linus'),
      ];
      const created = await project(ada, undefined, grace);
      await memory.pages.open(ada, created.id);
      const before = await stored(created.id);

      await expect(memory.pages[action](grace, created.id)).rejects.toMatchObject({
        code: 'not_allowed',
        details: { action: policy },
      });
      await expect(memory.pages[action](agent(ada), created.id)).rejects.toMatchObject({
        code: 'agent_not_allowed',
      });
      await expect(memory.pages[action](linus, created.id)).rejects.toThrow(NotFound);
      expect(await stored(created.id)).toEqual(before);
    });

    it('lets owners close the page of a done project, or rotate its link, but not open it', async () => {
      const ada = await signIn('ada');
      const created = await project(ada);
      await memory.pages.open(ada, created.id);
      await setStatus(created.id, 'done');

      await expect(memory.pages.rotate(ada, created.id)).resolves.toMatchObject({
        status: 'open',
      });
      await expect(memory.pages.close(ada, created.id)).resolves.toMatchObject({
        status: 'closed',
      });
      await expect(memory.pages.open(ada, created.id)).rejects.toMatchObject({
        code: 'project_done',
      });
      await expect(memory.pages.get(ada, created.id)).resolves.toMatchObject({
        status: 'closed',
      });
    });
  });

  describe('the pitch fingerprint', () => {
    it('holds only the hash: never the plan, the description or the link', async () => {
      const ada = await signIn('ada');
      const created = await project(ada, {
        description: 'Two channels, one film.',
        pitchVideoUrl: 'https://example.com/pitch',
        plan: 'The twist: both channels are the same person.',
      });

      await memory.pages.open(ada, created.id);

      const recorded = JSON.stringify([...identity.store.table('outbox_events').values()]);
      expect(recorded).toContain(pitchFingerprint(created));
      expect(recorded).not.toContain('The twist');
      expect(recorded).not.toContain('Two channels');
      expect(recorded).not.toContain('example.com/pitch');
    });

    it('records each version of the pitch while the page is open', async () => {
      const ada = await signIn('ada');
      const created = await project(ada);
      await memory.pages.open(ada, created.id);
      let version = created.version;

      const changes: ProjectFields[] = [
        { description: 'Two channels, one film, one night.' },
        { plan: 'Week one: scripts. Week two: the shoot.' },
        { pitchVideoUrl: 'https://example.com/pitch' },
        { pitchVideoUrl: null },
      ];
      const expected = [...opened(created)];
      for (const change of changes) {
        const { project: updated } = await memory.projects.update(ada, created.id, version, change);
        version = updated.version;
        expected.push({
          type: 'project.pitch_recorded',
          payload: { sha256: pitchFingerprint(updated) },
        });
      }

      expect(events()).toEqual(expected);
    });

    it('records nothing for a change that leaves the pitch as it was', async () => {
      const ada = await signIn('ada');
      const created = await project(ada);
      await memory.pages.open(ada, created.id);

      const { project: renamed } = await memory.projects.update(ada, created.id, created.version, {
        title: 'Summer launch',
        timezone: 'Europe/Paris',
      });
      await memory.projects.update(ada, created.id, renamed.version, {
        description: '  Two channels, one film.  ',
      });

      expect(events()).toEqual(opened(created));
    });

    it('records nothing while the page is a draft or closed', async () => {
      const ada = await signIn('ada');
      const created = await project(ada);
      const { project: changed } = await memory.projects.update(ada, created.id, 1, {
        description: 'A draft of the idea.',
      });
      await memory.pages.open(ada, created.id);
      await memory.pages.close(ada, created.id);

      await memory.projects.update(ada, created.id, changed.version, { plan: 'Private.' });

      expect(events()).toEqual([...opened(changed), { type: 'project.page_closed', payload: {} }]);
    });

    it('keeps the description of an open page, until an owner closes it', async () => {
      const ada = await signIn('ada');
      const created = await project(ada);
      await memory.pages.open(ada, created.id);

      const error = await memory.projects
        .update(ada, created.id, created.version, { description: null })
        .catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(Validation);
      expect(error).toMatchObject({ code: 'page_needs_description' });
      expect((await stored(created.id)).description).toBe(created.description);

      await memory.pages.close(ada, created.id);
      await expect(
        memory.projects.update(ada, created.id, created.version, { description: null }),
      ).resolves.toMatchObject({ project: { description: null } });
    });
  });
});
