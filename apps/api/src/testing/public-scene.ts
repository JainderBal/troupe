import { expect } from 'vitest';
import type { Actor } from '../domain/users.js';
import {
  campaignInput,
  launchCampaign,
  pageTokenOf,
  pledgeWithCard,
  readyToBack,
} from './campaigns.js';
import { createTestApp, type TestAppOptions } from './http.js';
import { signedInAs } from './identity.js';
import { addMember } from './projects.js';

/** What Night Market's plan says: only its members may read it. */
export const PLAN = 'Scenes, dates and who shoots what.';

/**
 * What anyone with a link can reach (#57), with everything behind it. Ada has two projects. Night
 * Market is being backed: Grace is in it and shown on its page, it has a plan, a role with a
 * question, a live campaign with a reward that a backer pledged to, and an invitation out. The
 * Course shipped, and sells an offer through its page. Ada's Claude Code has a token of hers.
 */
export async function publicScene(options: TestAppOptions = {}) {
  const testApp = createTestApp(options);
  const { app, identity, projects, clock } = testApp;
  clock.set('2027-03-01T15:00:00.000Z');
  const actor = async (name: string): Promise<Actor> => {
    const result = await identity.identity.authenticate(new Headers(signedInAs(name)));
    if (!result.ok) throw new Error(`could not sign ${name} in`);
    return result.actor;
  };
  const [ada, grace] = [await actor('ada'), await actor('grace')];
  const emails = await Promise.all(
    [ada, grace].map(async (person) => (await identity.profiles.me(person)).user.email),
  );
  const call = async (name: string, method: string, path: string, body?: unknown) => {
    const response = await app.request(path, {
      method,
      headers: {
        ...signedInAs(name),
        'If-Match': '"1"',
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    expect(response.status, `${method} ${path}`).toBeLessThan(300);
    return (await response.json()) as Record<string, unknown>;
  };

  const { project: backed } = await projects.projects.create(ada, {
    title: 'Night Market',
    description: 'A short film shot across two channels.',
    plan: PLAN,
  });
  const membership = await addMember(projects, backed.id, grace.userId);
  await projects.members.showOnPage(grace, backed.id, true);
  await call('ada', 'POST', `/api/v1/projects/${backed.id}/roles`, {
    title: 'Editor',
    pay: { kind: 'share', bps: 1_500 },
    questions: ['What have you cut before?'],
  });
  const pageToken = await readyToBack(projects, backed, ada, grace);
  const { campaign } = await launchCampaign(projects, ada, backed.id, campaignInput(clock.now()));
  const { token: pledgeToken } = await pledgeWithCard(projects, projects.payments!, pageToken, {
    email: 'backer@example.com',
    amountCents: 2_500,
    ref: membership.refCode,
  });
  await call('ada', 'POST', `/api/v1/projects/${backed.id}/invitations`, {
    email: 'linus@example.com',
  });
  const mailbox = await projects.mail.email.mailbox();
  const inviteToken = /#token=([\w-]+)/.exec(
    mailbox.find(({ to }) => to === 'linus@example.com')?.text ?? '',
  )?.[1];
  if (inviteToken === undefined) throw new Error('The invitation was not sent.');

  const { project: course } = await projects.projects.create(ada, {
    title: 'The Course',
    description: 'An editing course.',
    plan: PLAN,
  });
  const courseMembership = await addMember(projects, course.id, grace.userId);
  const proposal = await projects.terms.propose(ada, course.id, {
    deliverables: [],
    split: [
      { userId: ada.userId, bps: 5_000 },
      { userId: grace.userId, bps: 5_000 },
    ],
    sources: [{ label: 'Course sales', kind: 'through_troupe' }],
  });
  await projects.terms.accept(grace, course.id, proposal.version);
  await projects.lifecycle.activate(ada, course.id);
  const saleToken = pageTokenOf((await projects.pages.open(ada, course.id)).url);
  const offer = await call('ada', 'POST', `/api/v1/projects/${course.id}/offers`, {
    title: 'The editing course',
    priceCents: 4_900,
  });
  await projects.lifecycle.complete(ada, course.id);
  await call('ada', 'POST', `/api/v1/projects/${course.id}/offers/${String(offer.id)}/activate`);

  const { secret: agentSecret } = await projects.agentTokens.create(ada, { name: 'Laptop' });

  const secrets = [
    ada.userId,
    grace.userId,
    ...emails.filter((email): email is string => email !== null),
    backed.id,
    course.id,
    membership.id,
    courseMembership.id,
    membership.refCode,
    courseMembership.refCode,
    PLAN,
    pledgeToken,
    inviteToken,
    agentSecret,
  ];
  /** Signed out, as anyone with the link. */
  const anyone = (method: string, path: string, body?: unknown) =>
    app.request(path, {
      method,
      headers: {
        'X-Forwarded-For': '203.0.113.7',
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  /** Signed in, from inside the project. */
  const inside = (name: string, path: string) => app.request(path, { headers: signedInAs(name) });
  return {
    ...testApp,
    anyone,
    inside,
    backedId: backed.id,
    rewardId: campaign.rewards[0]!.id,
    agentSecret,
    secrets,
    pageToken,
    pledgeToken,
    inviteToken,
    saleToken,
    offerId: String(offer.id),
    ref: membership.refCode,
  };
}
