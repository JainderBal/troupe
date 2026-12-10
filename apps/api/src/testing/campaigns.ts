import type { CampaignInput } from '../domain/campaigns.js';
import type { Project } from '../domain/projects.js';
import type { Actor } from '../domain/users.js';
import type { CampaignView } from '../services/campaigns.js';
import type { NewPledge } from '../services/pledges.js';
import type { FakePayments } from './payments.js';
import type { MemoryProjects } from './projects.js';

const DAY = 24 * 60 * 60_000;

/** A source of income paid through Troupe (#95), which backing can be. */
export const BACKING_SOURCE = { label: 'Backing', kind: 'through_troupe' } as const;

/**
 * The release date the terms `readyToBack` agrees give: a campaign launches only with one (#99),
 * and the project ships 90 days after it, by 2027-08-30, or Troupe cancels it.
 */
export const RELEASE_DATE = '2027-06-01';

/** A campaign that ends 30 days after `now`, with one reward: $25 or more, for two backers. */
export function campaignInput(now: Date, changes: Partial<CampaignInput> = {}): CampaignInput {
  return {
    goalCents: 100_000,
    deadline: new Date(now.getTime() + 30 * DAY),
    rewards: [{ title: 'Your name in the credits', minimumCents: 2_500, limit: 2 }],
    ...changes,
  };
}

/** The token of a page from its link, `{webUrl}/p/{token}`. */
export function pageTokenOf(url: string | null): string {
  const token = url === null ? undefined : new URL(url).pathname.split('/').at(-1);
  if (token === undefined) throw new Error('The page has no link.');
  return token;
}

/**
 * Makes `project` ready for backing (#97): its owner and `member` agree even terms that take
 * backing through Troupe, with a release date, the project goes active, and its page opens, which
 * takes a description. Gives the page's token.
 */
export async function readyToBack(
  memory: MemoryProjects,
  project: Project,
  owner: Actor,
  member: Actor,
): Promise<string> {
  const proposal = await memory.terms.propose(owner, project.id, {
    deliverables: [],
    split: [
      { userId: owner.userId, bps: 5_000 },
      { userId: member.userId, bps: 5_000 },
    ],
    sources: [BACKING_SOURCE],
    releaseDate: RELEASE_DATE,
  });
  await memory.terms.accept(member, project.id, proposal.version);
  await memory.lifecycle.activate(owner, project.id);
  return pageTokenOf((await memory.pages.open(owner, project.id)).url);
}

/** Drafts the project's campaign and launches it, as its owner. */
export async function launchCampaign(
  memory: MemoryProjects,
  owner: Actor,
  projectId: string,
  input: CampaignInput,
): Promise<CampaignView> {
  const { view } = await memory.campaigns.save(owner, projectId, input, null);
  return memory.campaigns.launch(owner, projectId, view.campaign.version);
}

/** The Checkout of a pledge, from the page Stripe answered with. */
export function checkoutIdOf(checkoutUrl: string): string {
  const id = new URL(checkoutUrl).pathname.split('/').at(-1);
  if (id === undefined) throw new Error(`No Checkout in ${checkoutUrl}.`);
  return id;
}

/** A pledge a backer made, saved their card for, and got their link to. */
export interface SavedPledge {
  readonly pledgeId: string;
  readonly sessionId: string;
  /** From the link in the email Troupe sent the backer. */
  readonly token: string;
}

/**
 * A backer pledges through the page, saves a card in Stripe's Checkout, and Stripe's webhook says
 * so: the pledge is active, and its backer has their link.
 */
export async function pledgeWithCard(
  memory: MemoryProjects,
  payments: FakePayments,
  pageToken: string,
  input: NewPledge,
): Promise<SavedPledge> {
  const { checkoutUrl } = await memory.pledges.open(pageToken, input);
  const sessionId = checkoutIdOf(checkoutUrl);
  payments.saveCard(sessionId);
  await memory.pledges.syncCheckout(sessionId);
  const pledge = await memory.pledgeRepository.byCheckoutSession(sessionId);
  const [newest] = await memory.mail.email.mailbox();
  const token = /#token=([\w-]+)/.exec(newest?.text ?? '')?.[1];
  if (pledge === null || token === undefined) throw new Error('The pledge was not saved.');
  return { pledgeId: pledge.id, sessionId, token };
}
