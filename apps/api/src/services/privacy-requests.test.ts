import { beforeEach, describe, expect, it } from 'vitest';
import type { Campaign, Reward } from '../domain/campaigns.js';
import type { Income } from '../domain/ledger.js';
import { PRIVACY_REQUEST_TTL_MS } from '../domain/privacy-requests.js';
import type { Project } from '../domain/projects.js';
import type { Actor } from '../domain/users.js';
import type { OutboxEvent } from '../repositories/outbox.js';
import {
  campaignInput,
  launchCampaign,
  pledgeWithCard,
  readyToBack,
} from '../testing/campaigns.js';
import { FakePayments } from '../testing/payments.js';
import { FixedClock } from '../testing/fixed-clock.js';
import { createMemoryIdentity, type MemoryIdentity, signedInAs } from '../testing/identity.js';
import { MemoryLogger } from '../testing/memory-logger.js';
import { addMember, createMemoryProjects, type MemoryProjects } from '../testing/projects.js';
import { SequentialIds } from '../testing/sequential-ids.js';
import { TEST_WEB_ORIGIN } from '../testing/web-origin.js';

const BACKER = 'backer@example.com';

describe('PrivacyRequestService', () => {
  let clock: FixedClock;
  let logger: MemoryLogger;
  let identity: MemoryIdentity;
  let memory: MemoryProjects;
  let stripe: FakePayments;
  let ada: Actor;
  let project: Project;
  let pageToken: string;
  let campaign: Campaign;
  let credits: Reward;

  beforeEach(async () => {
    clock = new FixedClock('2026-12-10T10:00:00.000Z');
    logger = new MemoryLogger();
    const ids = new SequentialIds();
    identity = createMemoryIdentity({ clock, ids, logger });
    stripe = new FakePayments();
    memory = createMemoryProjects(identity, { clock, ids, logger }, { payments: stripe });
    ada = await signIn('ada');
    const grace = await signIn('grace');
    ({ project } = await memory.projects.create(ada, {
      title: 'Night Market',
      description: 'A short film shot across two channels.',
    }));
    await addMember(memory, project.id, grace.userId);
    pageToken = await readyToBack(memory, project, ada, grace);
    ({ campaign } = await launchCampaign(memory, ada, project.id, campaignInput(clock.now())));
    credits = campaign.rewards[0]!;
    await memory.mail.email.clearMailbox();
  });

  async function signIn(name: string): Promise<Actor> {
    const result = await identity.identity.authenticate(new Headers(signedInAs(name)));
    if (!result.ok) throw new Error(`could not sign ${name} in`);
    return result.actor;
  }

  /** Everything Troupe keeps under the backer's address: a pledge, a payment, an invitation. */
  async function backed() {
    const { pledgeId } = await pledgeWithCard(memory, stripe, pageToken, {
      email: BACKER,
      amountCents: 3_000,
      rewardId: credits.id,
    });
    const payment: Income = {
      id: '00000000-0000-7000-8000-0000000000aa',
      projectId: project.id,
      kind: 'sale',
      sourceKey: 'own_channels',
      originId: null,
      refCode: null,
      paymentIntentId: 'pi_test_a',
      chargeId: 'ch_test_a',
      amountCents: 1_500,
      currency: 'usd',
      settlement: null,
      refundedCents: 0,
      disputeStatus: null,
      status: 'pending_fee',
      agreementVersion: 1,
      // As the buyer typed it in Stripe's Checkout.
      payerEmail: 'Backer@Example.com',
      payerCountry: 'CA',
      paidAt: clock.now(),
      recordedAt: clock.now(),
      updatedAt: clock.now(),
    };
    await memory.unitOfWork.run(() => memory.incomeRepository.insert(payment));
    await memory.invitations.create(ada, project.id, { email: BACKER });
    await memory.mail.email.clearMailbox();
    return { pledgeId, payment };
  }

  /** Asks, and gives back the token from the link the email brought. */
  async function asked(kind: 'export' | 'erase', email = BACKER): Promise<string> {
    await memory.privacyRequests.request({ email, kind });
    const [mail] = await memory.mail.email.mailbox();
    const token = /#token=([\w-]+)/.exec(mail?.text ?? '')?.[1];
    if (token === undefined) throw new Error('No link was emailed.');
    return token;
  }

  function events(type: string) {
    return [...identity.store.table<OutboxEvent>('outbox_events').values()].filter(
      (event) => event.type === type,
    );
  }

  it('answers the same whether or not Troupe keeps anything, and emails a link to confirm', async () => {
    await backed();

    await expect(
      memory.privacyRequests.request({ email: ' Backer@Example.com ', kind: 'export' }),
    ).resolves.toBeUndefined();
    await expect(
      memory.privacyRequests.request({ email: 'nobody@example.com', kind: 'erase' }),
    ).resolves.toBeUndefined();

    const [toNobody, toBacker, ...more] = await memory.mail.email.mailbox();
    expect(more).toEqual([]);
    expect(toBacker).toMatchObject({ to: BACKER, template: 'privacy-request' });
    expect(toNobody).toMatchObject({ to: 'nobody@example.com', template: 'privacy-request' });
    const token = /#token=([\w-]+)/.exec(toBacker?.text ?? '')?.[1] ?? '';
    expect(token).toHaveLength(43);
    expect(toBacker?.text).toContain(`${TEST_WEB_ORIGIN}/privacy#token=${token}`);
    expect(toBacker?.text).toContain('2026-12-11 10:00 UTC');
    // Who asked, and what for, never reach the logs.
    const logged = JSON.stringify(logger.entries);
    expect(logged).not.toContain('@example.com');
    expect(logged).not.toContain(token);
  });

  it('exports what Troupe keeps under the address, once', async () => {
    const { payment } = await backed();
    const token = await asked('export');
    clock.advance({ minutes: 10 });

    const outcome = await memory.privacyRequests.confirm(token);

    expect(outcome).toEqual({
      kind: 'export',
      archive: {
        format: 'troupe-export/1',
        exportedAt: '2026-12-10T10:10:00.000Z',
        about: expect.any(String) as string,
        email: BACKER,
        pledges: [
          expect.objectContaining({
            projectTitle: 'Night Market',
            amountCents: 3_000,
            currency: 'usd',
            rewardTitle: credits.title,
            status: 'active',
          }),
        ],
        payments: [
          {
            id: payment.id,
            projectTitle: 'Night Market',
            kind: 'sale',
            amountCents: 1_500,
            currency: 'usd',
            refundedCents: 0,
            status: 'pending_fee',
            payerCountry: 'CA',
            paidAt: '2026-12-10T10:00:00.000Z',
          },
        ],
        invitations: [expect.objectContaining({ projectTitle: 'Night Market', status: 'pending' })],
      },
    });
    // Stripe's ids and the link's hash are Troupe's, not the backer's.
    const text = JSON.stringify(outcome);
    for (const internal of ['cus_', 'cs_', 'pi_', 'pm_', 'Hash']) {
      expect(text).not.toContain(internal);
    }
    await expect(memory.privacyRequests.confirm(token)).rejects.toMatchObject({
      code: 'privacy_request_not_found',
    });
  });

  it('erases the address: what the backer could cancel is cancelled, and the books stay', async () => {
    const { pledgeId, payment } = await backed();
    const token = await asked('erase');

    const outcome = await memory.privacyRequests.confirm(token);

    expect(outcome).toEqual({
      kind: 'erase',
      erased: { pledges: 1, payments: 1, invitations: 1 },
    });
    expect(await memory.pledgeRepository.get(pledgeId)).toMatchObject({
      status: 'cancelled',
      email: null,
      amountCents: 3_000,
    });
    expect(events('pledge.cancelled')).toHaveLength(1);
    expect(await memory.incomeRepository.get(project.id, payment.id)).toEqual({
      ...payment,
      payerEmail: null,
    });
    const nothing = await memory.privacyRequests.archiveOf(BACKER, clock.now());
    expect(nothing).toMatchObject({ pledges: [], payments: [], invitations: [] });
    // The page still counts the money; nothing under the address is left.
    await expect(memory.privacyRequests.confirm(token)).rejects.toMatchObject({
      code: 'privacy_request_not_found',
    });
  });

  it('forgets a pledge it can no longer cancel, which is still charged', async () => {
    const { pledgeId } = await backed();
    clock.set(campaign.deadline);
    const token = await asked('erase');

    await memory.privacyRequests.confirm(token);

    expect(await memory.pledgeRepository.get(pledgeId)).toMatchObject({
      status: 'active',
      email: null,
    });
    expect(events('pledge.cancelled')).toEqual([]);
  });

  it('refuses a link unknown, malformed, used or past its day', async () => {
    const token = await asked('export');
    for (const unknown of ['short', 'a'.repeat(43), `${token}x`]) {
      await expect(memory.privacyRequests.confirm(unknown)).rejects.toMatchObject({
        code: 'privacy_request_not_found',
      });
    }

    clock.advance({ ms: PRIVACY_REQUEST_TTL_MS });
    await expect(memory.privacyRequests.confirm(token)).rejects.toMatchObject({
      code: 'privacy_request_not_found',
    });
  });

  it('refuses an address that is not one, and every request while Troupe sends no email', async () => {
    await expect(
      memory.privacyRequests.request({ email: 'not an address', kind: 'export' }),
    ).rejects.toMatchObject({ code: 'invalid_email_address' });

    const quiet = createMemoryProjects(
      identity,
      { clock, ids: new SequentialIds(), logger },
      { emailDisabled: true },
    );
    await expect(
      quiet.privacyRequests.request({ email: BACKER, kind: 'erase' }),
    ).rejects.toMatchObject({ code: 'privacy_requests_unavailable' });
  });
});
