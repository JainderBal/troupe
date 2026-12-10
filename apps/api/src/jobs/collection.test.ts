import { beforeEach, describe, expect, it } from 'vitest';
import type { Campaign } from '../domain/campaigns.js';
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
import { chargePledgeJob, refundPledgeJob, sweepCampaignsJob } from './collection.js';
import { registerJobs } from './definition.js';
import { JOBS, queueSpecs } from './index.js';
import { releasePledgeCardJob } from './pledges.js';

describe('collection jobs', () => {
  let clock: FixedClock;
  let identity: MemoryIdentity;
  let memory: MemoryProjects;
  let stripe: FakePayments;
  let pageToken: string;
  let campaign: Campaign;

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
    ({ campaign } = await launchCampaign(
      memory,
      ada,
      project.id,
      campaignInput(clock.now(), { goalCents: 5_000 }),
    ));
    await registerJobs(
      memory.pledgeJobs,
      [releasePledgeCardJob, chargePledgeJob, refundPledgeJob],
      stubJobServices({ pledges: memory.pledges, collection: memory.collection }),
    );
  });

  async function signIn(name: string): Promise<Actor> {
    const result = await identity.identity.authenticate(new Headers(signedInAs(name)));
    if (!result.ok) throw new Error(`could not sign ${name} in`);
    return result.actor;
  }

  it('sweeps every five minutes, once a run: the next run replaces one that failed', () => {
    expect(sweepCampaignsJob).toMatchObject({
      name: 'campaign.sweep',
      cron: '*/5 * * * *',
      attempts: 1,
      timeoutSeconds: 300,
    });
    expect(JOBS.map(({ name }) => name)).toEqual(
      expect.arrayContaining(['campaign.sweep', 'pledge.charge', 'pledge.refund']),
    );
  });

  it('charges and refunds a pledge in five tries, a minute apart and then doubling', () => {
    for (const spec of queueSpecs([chargePledgeJob, refundPledgeJob])) {
      expect(spec).toMatchObject({ attempts: 5, retryDelaySeconds: 60, timeoutSeconds: 60 });
      const pauses = Array.from({ length: 4 }, (_, retry) => spec.retryDelaySeconds * 2 ** retry);
      expect(pauses.reduce((sum, pause) => sum + pause, 0) / 60).toBe(15);
    }
  });

  it('runs the sweep, which closes the campaign at its deadline', async () => {
    const { pledgeId } = await pledgeWithCard(memory, stripe, pageToken, {
      email: 'ann@example.com',
      amountCents: 5_000,
    });
    clock.set(campaign.deadline);

    await sweepCampaignsJob.handle(
      {},
      { id: 'job-1', name: 'campaign.sweep', attempt: 1, signal: new AbortController().signal },
      stubJobServices({ collection: memory.collection }),
    );
    expect((await memory.campaignRepository.get(campaign.id))?.status).toBe('collecting');

    expect(await memory.pledgeJobs.drain()).toMatchObject({ completed: 2, failed: 0 });
    expect((await memory.pledgeRepository.get(pledgeId))?.status).toBe('paid');
  });

  it('tries a charge again while Stripe is down', async () => {
    const { pledgeId } = await pledgeWithCard(memory, stripe, pageToken, {
      email: 'ann@example.com',
      amountCents: 5_000,
    });
    clock.set(campaign.deadline);
    await memory.collection.sweep();

    stripe.failing = new Error('Stripe is down');
    expect(await memory.pledgeJobs.drain()).toEqual({ completed: 0, retried: 1, failed: 0 });
    expect((await memory.pledgeRepository.get(pledgeId))?.status).toBe('active');

    stripe.failing = null;
    clock.advance({ minutes: 1 });
    expect(await memory.pledgeJobs.drain()).toMatchObject({ completed: 2, failed: 0 });
    expect((await memory.pledgeRepository.get(pledgeId))?.status).toBe('paid');
  });

  it('fails a malformed payload at once', async () => {
    await memory.pledgeJobs.enqueue('pledge.charge', { pledgeId: 'not-an-id' });

    expect(await memory.pledgeJobs.drain()).toEqual({ completed: 0, retried: 0, failed: 1 });
  });
});
