import { type EmailTemplate, markup } from './templates.js';

export interface PledgeEmail {
  readonly projectTitle: string;
  /** What they pledged, as people read it: `$25.00`. */
  readonly amount: string;
  /** The reward they chose; null for none. */
  readonly rewardTitle: string | null;
  /** When the campaign ends, such as `2027-01-09 18:00 UTC`. */
  readonly deadline: string;
  /** Where they see or cancel the pledge, with the token in the fragment. */
  readonly url: string;
}

function what({ amount, rewardTitle }: PledgeEmail): string {
  return rewardTitle === null ? amount : `${amount} for "${rewardTitle}"`;
}

/** Sent once Stripe saved a backer's card (#97): their own link to see or cancel the pledge. */
export const pledgeEmail: EmailTemplate<PledgeEmail> = {
  name: 'pledge',
  subject: ({ projectTitle }) => `Your pledge to ${projectTitle}`,
  text: (data) =>
    `Thank you for backing "${data.projectTitle}" on Troupe.\n\n` +
    `You pledged ${what(data)}. Stripe keeps your card, which is charged only if the project ` +
    `reaches its goal by ${data.deadline}. If it doesn't, nothing is charged.\n\n` +
    `See or cancel your pledge here, until then:\n${data.url}\n\n` +
    'Anyone with this link can cancel the pledge, so keep it to yourself.\n',
  body: (data) =>
    markup`<p>Thank you for backing <strong>${data.projectTitle}</strong> on Troupe.</p>
<p>You pledged ${what(data)}. Stripe keeps your card, which is charged only if the project reaches its goal by ${data.deadline}. If it doesn't, nothing is charged.</p>
<p><a href="${data.url}">See or cancel your pledge</a></p>
<p>Anyone with this link can cancel the pledge, so keep it to yourself.</p>`,
};
