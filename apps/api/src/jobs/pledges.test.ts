import { beforeEach, describe, expect, it } from 'vitest';
import type { Actor } from '../domain/users.js';
import {
  campaignInput,
  launchCampaign,
  pledgeWithCard,
  readyToBack,
} from '../testing/campaigns.js';
import { FixedClock } from '../testing/fixed-clock.js';
import { createMemoryIdentity, type MemoryIdentity, signedInAs } from '../testing/identity.js';
import { stubJobServices } from '../testing/jobs.js';
import { MemoryLogger } from '../testing/memory-logger.js';
import { FakePayments } from '../testing/payments.js';
import { addMember, createMemoryProjects, type MemoryProjects } from '../testing/projects.js';
import { SequentialIds } from '../testing/sequential-ids.js';
import { registerJobs } from './definition.js';
import { queueSpecs } from './index.js';
import { releasePledgeCardJob } from './pledges.js';

describe('releasePledgeCardJob', () => {
  let clock: FixedClock;
  let identity: MemoryIdentity;
  let memory: MemoryProjects;
  let stripe: FakePayments;
  let pageToken: string;

  beforeEach(async () => {
    clock = new FixedClock('2026-12-10T10:00:00.000Z');
    const logger = new MemoryLogger();
    const ids = new SequentialIds();
    identity = createMemoryIdentity({ clock, ids, logger });
    stripe = new FakePayments();
    memory = createMemoryProjects(identity, { clock, ids, logger }, { payments: stripe });
    const [ada, grace] = [await signIn('ada'), await signIn('grace')];
    const { project } = await memory.projects.create(ada, {
      title: 'Night Market',
      description: 'A short film shot across two channels.',
    });
    await addMember(memory, project.id, grace.userId);
    pageToken = await readyToBack(memory, project, ada, grace);
    await launchCampaign(memory, ada, project.id, campaignInput(clock.now()));
    await registerJobs(
      memory.pledgeJobs,
      [releasePledgeCardJob],
      stubJobServices({ pledges: memory.pledges }),
    );
  });

  async function signIn(name: string): Promise<Actor> {
    const result = await identity.identity.authenticate(new Headers(signedInAs(name)));
    if (!result.ok) throw new Error(`could not sign ${name} in`);
    return result.actor;
  }

  it('tries five times, a minute apart and then doubling, about half an hour in all', () => {
    const [spec] = queueSpecs([releasePledgeCardJob]);
    expect(spec).toMatchObject({ name: 'pledge.release-card', attempts: 5 });
    const pauses = Array.from(
      { length: 4 },
      (_, retry) => (spec?.retryDelaySeconds ?? 0) * 2 ** retry,
    );
    expect(pauses.reduce((sum, pause) => sum + pause, 0) / 60).toBe(15);
  });

  it("takes a cancelled pledge's card off in Stripe, trying again while Stripe fails", async () => {
    const { pledgeId, token } = await pledgeWithCard(memory, stripe, pageToken, {
      email: 'backer@example.com',
      amountCents: 500,
    });
    const card = (await memory.pledgeRepository.get(pledgeId))!.paymentMethodId!;
    await memory.pledges.cancel(token);

    stripe.failing = new Error('Stripe is down');
    expect(await memory.pledgeJobs.drain()).toEqual({ completed: 0, retried: 1, failed: 0 });
    expect(stripe.cards.get(card)?.customerId).not.toBeNull();

    stripe.failing = null;
    clock.advance({ minutes: 1 });
    expect(await memory.pledgeJobs.drain()).toEqual({ completed: 1, retried: 0, failed: 0 });
    expect(stripe.cards.get(card)).toEqual({ customerId: null });
  });
});
