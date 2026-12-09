import { beforeEach, describe, expect, it } from 'vitest';
import { type Brief, renderBrief, templateSummary } from '../domain/briefs.js';
import type { Project } from '../domain/projects.js';
import type { Actor } from '../domain/users.js';
import { BriefWriterFailed } from '../ports/brief-writer.js';
import type { OutboxEvent } from '../repositories/outbox.js';
import { FixedClock } from '../testing/fixed-clock.js';
import { createMemoryIdentity, type MemoryIdentity, signedInAs } from '../testing/identity.js';
import { MemoryLogger } from '../testing/memory-logger.js';
import { addMember, createMemoryProjects, type MemoryProjects } from '../testing/projects.js';
import { SequentialIds } from '../testing/sequential-ids.js';
import { BRIEF_REQUESTS_PER_DAY, type BriefJob, WRITE_BRIEF_QUEUE } from './briefs.js';

describe('BriefService', () => {
  let clock: FixedClock;
  let logger: MemoryLogger;
  let identity: MemoryIdentity;
  let memory: MemoryProjects;
  /** Owns the project. */
  let ada: Actor;
  let grace: Actor;
  let spring: Project;
  const signal = new AbortController().signal;

  beforeEach(async () => {
    // 08:00 in London, where the project is, on Monday 9 February 2026.
    clock = new FixedClock('2026-02-09T08:00:00.000Z');
    logger = new MemoryLogger();
    const ids = new SequentialIds();
    identity = createMemoryIdentity({ clock, ids, logger });
    memory = createMemoryProjects(identity, { clock, ids, logger });
    [ada, grace] = [await signIn('ada'), await signIn('grace')];
    ({ project: spring } = await memory.projects.create(ada, {
      title: 'Spring launch',
      timezone: 'Europe/London',
    }));
    await addMember(memory, spring.id, grace.userId);
  });

  async function signIn(name: string): Promise<Actor> {
    const result = await identity.identity.authenticate(new Headers(signedInAs(name)));
    if (!result.ok) throw new Error(`could not sign ${name} in`);
    return result.actor;
  }

  /** What Troupe posted in the project's channel, oldest first. */
  async function notices(): Promise<{ body: string; authorId: string | null; via: string }[]> {
    const channel = (await memory.chat.channels(ada, spring.id)).find(
      ({ channel }) => channel.kind === 'project',
    )!.channel;
    const page = await memory.chat.messages(ada, spring.id, channel.id);
    return page.items
      .map(({ message }) => ({ body: message.body, authorId: message.authorId, via: message.via }))
      .filter(({ via }) => via === 'system')
      .reverse();
  }

  function postedEvents() {
    return [...identity.store.table<OutboxEvent>('outbox_events').values()]
      .filter(({ type }) => type === 'message.posted')
      .map(({ actorId, via }) => ({ actorId, via }));
  }

  function daily(day = '2026-02-09'): BriefJob {
    return { kind: 'daily', projectId: spring.id, day };
  }

  async function addWork(): Promise<void> {
    await memory.tasks.create(ada, spring.id, { title: 'Cut the trailer', status: 'in_progress' });
  }

  describe('request', () => {
    it("queues the brief an owner asks for, keyed by the brief's id", async () => {
      const { briefId } = await memory.briefs.request(ada, spring.id);
      expect(memory.briefJobs.jobs).toEqual([
        expect.objectContaining({
          name: WRITE_BRIEF_QUEUE,
          payload: { kind: 'on_demand', projectId: spring.id, briefId, requestedBy: ada.userId },
          key: `brief:${spring.id}:${briefId}`,
        }),
      ]);
    });

    it('is for owners in the web app only', async () => {
      await expect(memory.briefs.request(grace, spring.id)).rejects.toMatchObject({
        code: 'not_allowed',
      });
      await expect(
        memory.briefs.request({ ...ada, via: 'claude_code' }, spring.id),
      ).rejects.toMatchObject({ code: 'agent_not_allowed' });
      expect(memory.briefJobs.jobs).toEqual([]);
    });

    it(`allows ${String(BRIEF_REQUESTS_PER_DAY)} a day, then says when the next day starts`, async () => {
      for (let n = 0; n < BRIEF_REQUESTS_PER_DAY; n += 1) {
        await memory.briefs.request(ada, spring.id);
      }
      // The day is counted in UTC: 16 hours from 08:00.
      await expect(memory.briefs.request(ada, spring.id)).rejects.toMatchObject({
        kind: 'quota',
        code: 'brief_quota',
        retryAfterSeconds: 16 * 60 * 60,
      });
      expect(memory.briefJobs.jobs).toHaveLength(BRIEF_REQUESTS_PER_DAY);
      clock.advance({ hours: 16 });
      await expect(memory.briefs.request(ada, spring.id)).resolves.toMatchObject({});
    });
  });

  describe('write', () => {
    it('writes the brief asked for and posts it as Troupe, on behalf of who asked', async () => {
      await addWork();
      const { briefId } = await memory.briefs.request(ada, spring.id);
      await memory.briefJobs.drain();

      const brief = await memory.briefRepository.get(spring.id, briefId);
      expect(brief).toMatchObject({
        kind: 'on_demand',
        day: '2026-02-09',
        // Before its first brief, a project looks back a day.
        since: new Date('2026-02-08T08:00:00.000Z'),
        writer: 'template',
        model: null,
        requestedBy: ada.userId,
        createdAt: clock.now(),
        messageId: expect.any(String) as unknown,
      });
      const { facts, summary } = brief!;
      expect(summary).toBe(templateSummary(facts));
      expect(facts.inProgress.items.map(({ title }) => title)).toEqual(['Cut the trailer']);
      expect(await notices()).toEqual([
        {
          body: renderBrief({ kind: 'on_demand', facts, summary }),
          authorId: null,
          via: 'system',
        },
      ]);
      expect(postedEvents()).toEqual([{ actorId: ada.userId, via: 'system' }]);
      // The writer ran outside any unit of work.
      expect(memory.briefWriter.insideUnit).toEqual([false]);
    });

    it('writes a brief once, however often its job runs', async () => {
      await addWork();
      const first = await memory.briefs.write(daily(), signal);
      expect(first).not.toBeNull();
      expect(await memory.briefs.write(daily(), signal)).toBeNull();
      expect(await notices()).toHaveLength(1);
      expect(memory.briefWriter.given).toHaveLength(1);
    });

    it("posts a daily brief on behalf of the project's earliest owner", async () => {
      await addWork();
      const brief = await memory.briefs.write(daily(), signal);
      expect(brief).toMatchObject({ kind: 'daily', requestedBy: null });
      expect(postedEvents()).toEqual([{ actorId: ada.userId, via: 'system' }]);
      expect((await notices())[0]?.body).toMatch(/^\*\*Daily brief · Mon 9 Feb\*\*/);
    });

    it('keeps a quiet day without posting it, and asks no writer', async () => {
      const brief = await memory.briefs.write(daily(), signal);
      expect(brief).toMatchObject({ kind: 'daily', messageId: null, writer: 'template' });
      expect(await memory.briefRepository.findDaily(spring.id, '2026-02-09')).toEqual(brief);
      expect(await notices()).toEqual([]);
      expect(memory.briefWriter.given).toEqual([]);
    });

    it('counts the work done since the last brief', async () => {
      await addWork();
      const monday = (await memory.briefs.write(daily(), signal))!;
      clock.advance({ hours: 3 });
      const task = await memory.tasks.create(ada, spring.id, { title: 'Book the bus' });
      await memory.tasks.move(ada, spring.id, task.id, { status: 'done', afterId: null });
      clock.advance({ hours: 21 });

      const tuesday = (await memory.briefs.write(daily('2026-02-10'), signal))!;
      expect(tuesday.since).toEqual(monday.createdAt);
      expect(tuesday.facts.done.items.map(({ title }) => title)).toEqual(['Book the bus']);
    });

    it("keeps a model's summary, with the model that wrote it", async () => {
      await addWork();
      memory.briefWriter.answer = () =>
        Promise.resolve({
          summary: 'T-1 Cut the trailer is in progress.',
          writer: 'claude',
          model: 'claude-opus-5-5',
        });
      const brief = await memory.briefs.write(daily(), signal);
      expect(brief).toMatchObject({
        summary: 'T-1 Cut the trailer is in progress.',
        writer: 'claude',
        model: 'claude-opus-5-5',
      });
      expect((await notices())[0]?.body).toContain('T-1 Cut the trailer is in progress.');
    });

    it('lets the template word the summary when the writer gives up', async () => {
      await addWork();
      memory.briefWriter.answer = () =>
        Promise.reject(new BriefWriterFailed('unchecked', 'unknown_number'));
      const brief = await memory.briefs.write(daily(), signal);
      expect(brief).toMatchObject({ writer: 'template', model: null });
      expect(brief?.summary).toBe(templateSummary(brief!.facts));
      expect(logger.entries).toContainEqual(
        expect.objectContaining({
          level: 'warn',
          fields: expect.objectContaining({
            reason: 'unchecked',
            err: 'unchecked (unknown_number)',
          }) as unknown,
        }),
      );
    });

    it('keeps nothing when the writer fails otherwise, so the job runs again', async () => {
      await addWork();
      memory.briefWriter.answer = () => Promise.reject(new Error('stopped'));
      await expect(memory.briefs.write(daily(), signal)).rejects.toThrow('stopped');
      expect(await memory.briefRepository.findDaily(spring.id, '2026-02-09')).toBeNull();
      expect(await notices()).toEqual([]);
    });

    it('writes nothing for a project that is gone', async () => {
      await addWork();
      await memory.projectRepository.delete(spring.id);
      expect(await memory.briefs.write(daily(), signal)).toBeNull();
      expect(memory.briefWriter.given).toEqual([]);
    });
  });

  describe('sweep', () => {
    let tokyo: Project;
    let losAngeles: Project;

    beforeEach(async () => {
      ({ project: tokyo } = await memory.projects.create(ada, {
        title: 'Tokyo tour',
        timezone: 'Asia/Tokyo',
      }));
      ({ project: losAngeles } = await memory.projects.create(ada, {
        title: 'LA shoot',
        timezone: 'America/Los_Angeles',
      }));
    });

    function queued(): string[] {
      return memory.briefJobs.jobs.map(({ key }) => key ?? '');
    }

    it("queues each project's daily brief in its morning, once a day", async () => {
      // 08:00 in London; 17:00 in Tokyo, past its morning; midnight in Los Angeles.
      expect(await memory.briefs.sweep()).toBe(1);
      expect(memory.briefJobs.jobs.map(({ payload }) => payload)).toEqual([
        { kind: 'daily', projectId: spring.id, day: '2026-02-09' },
      ]);
      expect(await memory.briefs.sweep()).toBe(0);
      // London's is written (quietly), so its day is done.
      await memory.briefJobs.drain();

      clock.set('2026-02-09T16:00:00.000Z');
      // 08:00 in Los Angeles.
      expect(await memory.briefs.sweep()).toBe(1);
      clock.set('2026-02-09T23:30:00.000Z');
      // 08:30 on Tuesday in Tokyo.
      expect(await memory.briefs.sweep()).toBe(1);
      expect(queued()).toEqual([
        `brief:${spring.id}:2026-02-09`,
        `brief:${losAngeles.id}:2026-02-09`,
        `brief:${tokyo.id}:2026-02-10`,
      ]);
    });

    it('skips a morning it missed: the next brief counts the work done since', async () => {
      // Noon in London, evening in Tokyo, 04:00 in Los Angeles.
      clock.set('2026-02-09T12:00:00.000Z');
      expect(await memory.briefs.sweep()).toBe(0);
      clock.set('2026-02-10T08:00:00.000Z');
      expect(await memory.briefs.sweep()).toBe(1);
      expect(queued()).toEqual([`brief:${spring.id}:2026-02-10`]);
    });
  });

  describe('reading', () => {
    it('lists the briefs to every member, newest first, and gives the latest', async () => {
      await addWork();
      const monday = (await memory.briefs.write(daily(), signal))!;
      clock.advance({ hours: 2 });
      const { briefId } = await memory.briefs.request(ada, spring.id);
      await memory.briefJobs.drain();

      const page = await memory.briefs.list(grace, spring.id, { limit: 1 });
      expect(page.items.map(({ id }) => id)).toEqual([briefId]);
      const next = await memory.briefs.list(grace, spring.id, { cursor: page.nextCursor });
      expect(next.items.map(({ id }: Brief) => id)).toEqual([monday.id]);
      expect((await memory.briefs.latest(grace, spring.id))?.id).toBe(briefId);
    });
  });
});
