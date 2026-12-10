import { describe, expect, it } from 'vitest';
import type { Actor } from '../domain/users.js';
import type { OutboxEvent } from '../repositories/outbox.js';
import { FixedClock } from '../testing/fixed-clock.js';
import { createMemoryIdentity, signedInAs } from '../testing/identity.js';
import { stubJobServices } from '../testing/jobs.js';
import { MemoryLogger } from '../testing/memory-logger.js';
import { addMember, createMemoryProjects } from '../testing/projects.js';
import { SequentialIds } from '../testing/sequential-ids.js';
import { remindReleaseJob } from './kits.js';

describe('remindReleaseJob', () => {
  it("runs every quarter of an hour and reminds members on their project's release day", async () => {
    const clock = new FixedClock('2026-12-01T15:00:00.000Z');
    const logger = new MemoryLogger();
    const ids = new SequentialIds();
    const identity = createMemoryIdentity({ clock, ids, logger });
    const memory = createMemoryProjects(identity, { clock, ids, logger });
    const signIn = async (name: string): Promise<Actor> => {
      const result = await identity.identity.authenticate(new Headers(signedInAs(name)));
      if (!result.ok) throw new Error(`could not sign ${name} in`);
      return result.actor;
    };
    const [ada, grace] = [await signIn('ada'), await signIn('grace')];
    const { project } = await memory.projects.create(ada, {
      title: 'Night Market',
      timezone: 'Europe/London',
    });
    await addMember(memory, project.id, grace.userId);
    const proposal = await memory.terms.propose(ada, project.id, {
      notes: 'The film.',
      deliverables: [],
      split: [
        { userId: ada.userId, bps: 5_000 },
        { userId: grace.userId, bps: 5_000 },
      ],
      releaseDate: '2026-12-12',
    });
    await memory.terms.accept(grace, project.id, proposal.version);
    const services = stubJobServices({ kits: memory.kits });
    const run = () =>
      remindReleaseJob.handle(
        {},
        { id: 'j1', name: remindReleaseJob.name, attempt: 1, signal: new AbortController().signal },
        services,
      );
    const reminded = () =>
      [...identity.store.table<OutboxEvent>('outbox_events').values()]
        .filter(({ type }) => type === 'release.reminded')
        .map(({ audience }) => audience);

    expect(remindReleaseJob).toMatchObject({ cron: '*/15 * * * *', attempts: 1 });
    clock.set('2026-12-12T08:45:00.000Z');
    await run();
    expect(reminded()).toEqual([]);
    clock.set('2026-12-12T09:00:00.000Z');
    await run();
    await run();
    expect(reminded()).toEqual([
      { kind: 'users', userIds: [ada.userId] },
      { kind: 'users', userIds: [grace.userId] },
    ]);
  });
});
