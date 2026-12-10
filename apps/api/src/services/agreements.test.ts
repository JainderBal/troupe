import { beforeEach, describe, expect, it } from 'vitest';
import { NotFound } from '../domain/errors.js';
import { encodeCursor } from '../domain/pagination.js';
import type { Project } from '../domain/projects.js';
import type { SplitLine } from '../domain/terms.js';
import type { Actor } from '../domain/users.js';
import type { OutboxEvent } from '../repositories/outbox.js';
import { FixedClock } from '../testing/fixed-clock.js';
import { createMemoryIdentity, type MemoryIdentity, signedInAs } from '../testing/identity.js';
import { MemoryLogger } from '../testing/memory-logger.js';
import { addMember, createMemoryProjects, type MemoryProjects } from '../testing/projects.js';
import { SequentialIds } from '../testing/sequential-ids.js';

describe('agreements', () => {
  let clock: FixedClock;
  let identity: MemoryIdentity;
  let memory: MemoryProjects;
  /** Owns the project. */
  let ada: Actor;
  /** A member. */
  let grace: Actor;
  /** Joins later in some tests. */
  let linus: Actor;
  let project: Project;

  beforeEach(async () => {
    clock = new FixedClock('2026-02-01T10:00:00.000Z');
    const logger = new MemoryLogger();
    const ids = new SequentialIds();
    identity = createMemoryIdentity({ clock, ids, logger });
    memory = createMemoryProjects(identity, { clock, ids, logger });
    [ada, grace, linus] = [await signIn('ada'), await signIn('grace'), await signIn('linus')];
    ({ project } = await memory.projects.create(ada, { title: 'Spring launch' }));
    await addMember(memory, project.id, grace.userId);
  });

  async function signIn(name: string): Promise<Actor> {
    const result = await identity.identity.authenticate(new Headers(signedInAs(name)));
    if (!result.ok) throw new Error(`could not sign ${name} in`);
    return result.actor;
  }

  function split(...shares: [Actor, number][]): SplitLine[] {
    return shares.map(([actor, bps]) => ({ userId: actor.userId, kind: 'share' as const, bps }));
  }

  /** Proposes terms as `by` (building on `basedOnVersion`), then the others accept. */
  async function agree(by: Actor, others: Actor[], lines: SplitLine[], basedOnVersion?: number) {
    const proposal = await memory.terms.propose(by, project.id, {
      ...(basedOnVersion === undefined ? {} : { basedOnVersion }),
      startDate: '2026-04-01',
      endDate: '2026-04-30',
      notes: 'The launch.',
      deliverables: [{ userId: grace.userId, description: 'Edit the launch film' }],
      split: lines,
    });
    for (const actor of others) await memory.terms.accept(actor, project.id, proposal.version);
    return proposal;
  }

  function events() {
    return [...identity.store.table<OutboxEvent>('outbox_events').values()]
      .filter(({ type }) => type === 'agreement.created')
      .map(({ audience, payload }) => ({ audience, payload }));
  }

  it('freezes the terms into version 1, money terms and all, when the last member accepts', async () => {
    const proposal = await memory.terms.propose(grace, project.id, {
      notes: 'The launch.',
      deliverables: [{ userId: grace.userId, description: 'Edit the launch film' }],
      split: [
        { userId: ada.userId, bps: 10_000 },
        { userId: grace.userId, kind: 'fixed', cents: 50_000 },
      ],
      releaseDate: '2026-05-01',
      currency: 'eur',
      sources: [
        { label: 'Pre-orders', kind: 'through_troupe' },
        { label: 'The shared upload', kind: 'settled_up', receiverId: grace.userId },
      ],
      costsRepaidFirst: false,
      conceptOwnerId: grace.userId,
      leaverRule: 'forfeit',
    });
    await expect(memory.agreements.current(ada, project.id)).rejects.toMatchObject({
      code: 'agreement_not_found',
    });
    clock.advance({ hours: 2 });

    await memory.terms.accept(ada, project.id, 1);

    const agreement = await memory.agreements.current(ada, project.id);
    expect(agreement).toEqual({
      id: expect.any(String) as string,
      projectId: project.id,
      version: 1,
      proposalId: proposal.id,
      proposalVersion: 1,
      effectiveFrom: clock.now(),
      startDate: null,
      endDate: null,
      notes: 'The launch.',
      deliverables: proposal.deliverables,
      split: [
        { userId: ada.userId, kind: 'share', bps: 10_000 },
        { userId: grace.userId, kind: 'fixed', cents: 50_000 },
      ],
      releaseDate: '2026-05-01',
      currency: 'eur',
      sources: proposal.sources,
      costsRepaidFirst: false,
      conceptOwnerId: grace.userId,
      leaverRule: 'forfeit',
      acceptedBy: [
        { userId: grace.userId, acceptedAt: proposal.createdAt },
        { userId: ada.userId, acceptedAt: clock.now() },
      ],
    });
    expect(events()).toEqual([
      {
        audience: { kind: 'everyone' },
        payload: {
          agreementId: agreement.id,
          version: 1,
          proposalVersion: 1,
          effectiveFrom: clock.now().toISOString(),
        },
      },
    ]);
  });

  it('makes an agreement at once in a project of one', async () => {
    const { project: solo } = await memory.projects.create(ada, { title: 'Solo' });
    await memory.terms.propose(ada, solo.id, { deliverables: [], split: split([ada, 10_000]) });

    expect(await memory.agreements.current(ada, solo.id)).toMatchObject({
      version: 1,
      effectiveFrom: clock.now(),
    });
  });

  it('makes an accepted amendment the next version, leaving the earlier one as it was', async () => {
    await agree(grace, [ada], split([ada, 6_000], [grace, 4_000]));
    const first = await memory.agreements.current(ada, project.id);
    await memory.lifecycle.activate(ada, project.id);
    clock.advance({ days: 10 });

    await agree(ada, [grace], split([ada, 5_000], [grace, 5_000]), 1);

    const amended = await memory.agreements.current(grace, project.id);
    expect(amended).toMatchObject({
      version: 2,
      proposalVersion: 2,
      effectiveFrom: clock.now(),
      split: split([ada, 5_000], [grace, 5_000]),
    });
    expect(await memory.agreements.get(grace, project.id, 1)).toEqual(first);
  });

  it('finds the version in force at a time, around an amendment', async () => {
    await agree(grace, [ada], split([ada, 6_000], [grace, 4_000]));
    const signed = clock.now();
    clock.advance({ days: 10 });
    await agree(ada, [grace], split([ada, 5_000], [grace, 5_000]), 1);
    const amended = clock.now();
    const at = (time: Date) => memory.agreements.at(grace, project.id, time);

    await expect(at(new Date(signed.getTime() - 1))).rejects.toMatchObject({
      code: 'agreement_not_found',
    });
    expect((await at(signed)).version).toBe(1);
    expect((await at(new Date(amended.getTime() - 1))).version).toBe(1);
    expect((await at(amended)).version).toBe(2);
    expect((await at(new Date('2030-01-01T00:00:00Z'))).version).toBe(2);
  });

  it('gives new members no share until an amendment names them, and leavers keep theirs', async () => {
    await agree(grace, [ada], split([ada, 6_000], [grace, 4_000]));
    await memory.lifecycle.activate(ada, project.id);
    await addMember(memory, project.id, linus.userId);
    await memory.members.leave(grace, project.id);

    // The agreement in force still splits between Ada and Grace.
    expect((await memory.agreements.current(ada, project.id)).split).toEqual(
      split([ada, 6_000], [grace, 4_000]),
    );
    // An amendment is for the members there are now: Linus in, Grace out.
    await expect(
      memory.terms.propose(ada, project.id, {
        deliverables: [],
        split: split([ada, 6_000], [grace, 4_000]),
      }),
    ).rejects.toMatchObject({ code: 'terms_invalid' });
    await memory.terms.propose(ada, project.id, {
      deliverables: [],
      split: split([ada, 7_000], [linus, 3_000]),
    });
    await memory.terms.accept(linus, project.id, 2);
    expect((await memory.agreements.current(ada, project.id)).split).toEqual(
      split([ada, 7_000], [linus, 3_000]),
    );
  });

  it('lists versions newest first, a page at a time, to members and their agents', async () => {
    await agree(grace, [ada], split([ada, 6_000], [grace, 4_000]));
    await agree(ada, [grace], split([ada, 5_000], [grace, 5_000]), 1);
    await agree(grace, [ada], split([ada, 4_000], [grace, 6_000]), 2);

    const page = await memory.agreements.list(grace, project.id, { limit: 2 });
    expect(page.items.map(({ version }) => version)).toEqual([3, 2]);
    const rest = await memory.agreements.list(grace, project.id, {
      limit: 2,
      cursor: page.nextCursor,
    });
    expect(rest.items.map(({ version }) => version)).toEqual([1]);
    expect(rest.nextCursor).toBeNull();
    // A member's own Claude Code may read the agreement it works under.
    const agent = { ...grace, via: 'claude_code' } as const;
    expect((await memory.agreements.current(agent, project.id)).version).toBe(3);

    await expect(
      memory.agreements.list(grace, project.id, { cursor: encodeCursor(['3']) }),
    ).rejects.toMatchObject({ code: 'invalid_cursor' });
    await expect(memory.agreements.get(grace, project.id, 4)).rejects.toMatchObject({
      code: 'agreement_not_found',
    });
    for (const work of [
      memory.agreements.list(linus, project.id),
      memory.agreements.current(linus, project.id),
      memory.agreements.get(linus, project.id, 1),
      memory.agreements.at(linus, project.id, clock.now()),
    ]) {
      await expect(work).rejects.toThrow(NotFound);
      await expect(work).rejects.toMatchObject({ code: 'project_not_found' });
    }
  });
});
