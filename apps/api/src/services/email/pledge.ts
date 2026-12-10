import type { RefundReason } from '../../domain/collection.js';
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

/** What a backer is told about their pledge once the deadline has passed (#98). */
export interface PledgeNoticeEmail {
  readonly projectTitle: string;
  /** What they pledged, as people read it: `$25.00`. */
  readonly amount: string;
  /** The reward they chose; null for none. */
  readonly rewardTitle: string | null;
}

function pledged(data: PledgeNoticeEmail): string {
  return data.rewardTitle === null ? data.amount : `${data.amount} for "${data.rewardTitle}"`;
}

/** Sent when a backer's card was charged at the deadline, or they paid after it failed (#98). */
export const pledgePaidEmail: EmailTemplate<PledgeNoticeEmail> = {
  name: 'pledge-paid',
  subject: ({ projectTitle }) => `Your pledge to ${projectTitle} is paid`,
  text: (data) =>
    `"${data.projectTitle}" reached its goal, and your pledge of ${pledged(data)} is paid.\n\n` +
    'Thank you for backing it. Troupe holds the money for the team until the project ships.\n',
  body: (data) =>
    markup`<p><strong>${data.projectTitle}</strong> reached its goal, and your pledge of ${pledged(data)} is paid.</p>
<p>Thank you for backing it. Troupe holds the money for the team until the project ships.</p>`,
};

export interface PledgePaymentFailedEmail extends PledgeNoticeEmail {
  /** Until when they can pay, such as `2027-01-16 18:00 UTC`. */
  readonly payBy: string;
  /** Where they see the pledge and pay, with the token in the fragment. */
  readonly url: string;
}

/**
 * Sent when the card couldn't be charged at the deadline (#98): declined, or its bank wants the
 * backer to confirm. It never says anything about the card.
 */
export const pledgePaymentFailedEmail: EmailTemplate<PledgePaymentFailedEmail> = {
  name: 'pledge-payment-failed',
  subject: ({ projectTitle }) => `Your pledge to ${projectTitle} couldn't be charged`,
  text: (data) =>
    `"${data.projectTitle}" reached its goal, but your card couldn't be charged for your pledge ` +
    `of ${pledged(data)}.\n\n` +
    `Your pledge still counts if you pay by ${data.payBy}:\n${data.url}\n\n` +
    'This link replaces the one we sent before. Anyone with it can see the pledge and pay it, ' +
    'so keep it to yourself.\n',
  body: (data) =>
    markup`<p><strong>${data.projectTitle}</strong> reached its goal, but your card couldn't be charged for your pledge of ${pledged(data)}.</p>
<p>Your pledge still counts if you pay by ${data.payBy}.</p>
<p><a href="${data.url}">Pay your pledge</a></p>
<p>This link replaces the one we sent before. Anyone with it can see the pledge and pay it, so keep it to yourself.</p>`,
};

/**
 * Why a pledge ended uncharged: its campaign fell short, the team cancelled the campaign or the
 * project, the backer didn't pay within the week, or Troupe cancelled a project that didn't ship
 * within 90 days of its release date (#99).
 */
export type PledgeEnd = 'goal_not_reached' | 'cancelled' | 'not_paid' | 'not_shipped';

export interface PledgeEndedEmail extends PledgeNoticeEmail {
  readonly reason: PledgeEnd;
}

function ending(data: PledgeEndedEmail): string {
  switch (data.reason) {
    case 'goal_not_reached':
      return `"${data.projectTitle}" didn't reach its goal by its deadline, so your pledge of ${pledged(data)} was not charged.`;
    case 'cancelled':
      return `The team cancelled the campaign for "${data.projectTitle}", so your pledge of ${pledged(data)} was not charged.`;
    case 'not_paid':
      return `The week to pay your pledge of ${pledged(data)} to "${data.projectTitle}" is over, so the pledge was dropped. You were not charged.`;
    case 'not_shipped':
      return `"${data.projectTitle}" didn't ship within 90 days of its release date, so Troupe cancelled it. Your pledge of ${pledged(data)} was not charged.`;
  }
}

/** Sent when a pledge ends uncharged: its campaign failed or was cancelled, or it went unpaid. */
export const pledgeEndedEmail: EmailTemplate<PledgeEndedEmail> = {
  name: 'pledge-ended',
  subject: ({ projectTitle }) => `Your pledge to ${projectTitle} was not charged`,
  text: (data) => `${ending(data)}\n\nTroupe has let go of your card: it can't be charged again.\n`,
  body: (data) =>
    markup`<p>${ending(data)}</p>
<p>Troupe has let go of your card: it can't be charged again.</p>`,
};

export interface PledgeRefundedEmail extends PledgeNoticeEmail {
  /** Why: the campaign fell short after all, or the project was cancelled (#99). */
  readonly reason: RefundReason;
  /** What went back to them, such as `$24.01`. */
  readonly refunded: string;
  /** What Stripe kept as its fee, such as `$0.99`. */
  readonly fee: string;
}

/** Why it was refunded, in one sentence: what comes before the project's title, and after. */
function refundLead(data: PledgeRefundedEmail): readonly [string, string] {
  switch (data.reason) {
    case 'not_collected':
      return [
        '',
        ` fell short of its goal once every pledge was charged, so your pledge of ${pledged(data)} was refunded.`,
      ];
    case 'cancelled':
      return ['The team cancelled ', `, so your pledge of ${pledged(data)} was refunded.`];
    case 'not_shipped':
      return [
        '',
        ` didn't ship within 90 days of its release date, so Troupe cancelled it and refunded your pledge of ${pledged(data)}.`,
      ];
  }
}

/**
 * Sent when a paid pledge is refunded: the campaign fell short after all (#98), or the project
 * was cancelled (#99).
 */
export const pledgeRefundedEmail: EmailTemplate<PledgeRefundedEmail> = {
  name: 'pledge-refunded',
  subject: ({ projectTitle }) => `Your pledge to ${projectTitle} was refunded`,
  text: (data) =>
    `${refundLead(data).join(`"${data.projectTitle}"`)}\n\n` +
    `${data.refunded} is on its way back to your card: what you paid, less the ${data.fee} ` +
    'Stripe kept as its fee. Banks take 5 to 10 days to show it.\n',
  body: (data) => {
    const [before, after] = refundLead(data);
    return markup`<p>${before}<strong>${data.projectTitle}</strong>${after}</p>
<p>${data.refunded} is on its way back to your card: what you paid, less the ${data.fee} Stripe kept as its fee. Banks take 5 to 10 days to show it.</p>`;
  },
};
