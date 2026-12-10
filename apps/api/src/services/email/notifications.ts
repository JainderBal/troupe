import type { ChannelKind } from '../../domain/chat.js';
import type { CampaignOutcome, CancelledBy } from '../../domain/notifications.js';
import { type EmailTemplate, markup } from './templates.js';

/**
 * Emails for notifications (#25), sent when their person keeps email on for the type. Invitations
 * sent to someone by handle use the invitation email (#15). None carries a message's words or
 * anything a link alone should not show: each names who did what, where, and links to the app.
 */
interface NotificationEmail {
  /** Who did it. */
  readonly actorName: string;
  readonly projectTitle: string;
  /** Where the app shows it. */
  readonly url: string;
  /** Where its person chooses which notifications they get by email. */
  readonly settingsUrl: string;
}

export interface MentionEmail extends NotificationEmail {
  /** Where the message is: the project's chat, a task's thread, or the person's own lane. */
  readonly place: ChannelKind;
}

export interface AssignmentEmail extends NotificationEmail {
  readonly taskTitle: string;
  /** The checklist item given, when it was an item and not the whole task. */
  readonly itemText: string | null;
}

export interface TermsWaitingEmail extends NotificationEmail {
  readonly version: number;
}

export interface SuggestionEmail extends NotificationEmail {
  /** Whom the member suggested, when they suggested a creator by handle. */
  readonly inviteeName: string | null;
}

export interface ApplicationReceivedEmail extends NotificationEmail {
  /** The role they applied for, by its title then. */
  readonly roleTitle: string | null;
}

/**
 * To someone whose application was declined: that they weren't picked, and whether the owners
 * left them a message, which the app shows. It names no owner.
 */
export interface ApplicationDeclinedEmail {
  readonly projectTitle: string;
  readonly roleTitle: string | null;
  readonly withMessage: boolean;
  readonly url: string;
  readonly settingsUrl: string;
}

/**
 * To someone whose application was accepted (#94): who picked them, and that the plan and the
 * work open up once the team agrees terms that include them.
 */
export interface ApplicationAcceptedEmail extends NotificationEmail {
  /** The role they were picked for, by its title then. */
  readonly roleTitle: string | null;
}

/**
 * To a member on release day (#52) who hasn't marked their part as posted: Troupe reminds them,
 * so no one is named.
 */
export interface ReleaseDayEmail {
  readonly projectTitle: string;
  /** `YYYY-MM-DD`, in the project's time zone. */
  readonly releaseDate: string;
  readonly url: string;
  readonly settingsUrl: string;
}

const PLACES: Readonly<Record<ChannelKind, string>> = {
  project: 'the chat',
  task: "a task's thread",
  lane: 'your lane',
};

function footer(settingsUrl: string): string {
  return `You get this email because email is on for this kind of notification. Choose which you get: ${settingsUrl}`;
}

function htmlFooter(settingsUrl: string) {
  return markup`<p style="font-size:12px;color:#6b6b66">You get this email because email is on for this kind of notification. <a href="${settingsUrl}">Choose which you get</a>.</p>`;
}

export const mentionEmail: EmailTemplate<MentionEmail> = {
  name: 'mention',
  subject: ({ actorName, projectTitle }) => `${actorName} mentioned you in ${projectTitle}`,
  text: ({ actorName, projectTitle, place, url, settingsUrl }) =>
    `${actorName} mentioned you in ${PLACES[place]} of ` +
    `"${projectTitle}" on Troupe.\n\nRead it here:\n${url}\n\n${footer(settingsUrl)}\n`,
  body: ({ actorName, projectTitle, place, url, settingsUrl }) =>
    markup`<p>${actorName} mentioned you in ${PLACES[place]} of <strong>${projectTitle}</strong> on Troupe.</p>
<p><a href="${url}">Read it</a></p>
${htmlFooter(settingsUrl)}`,
};

export const assignmentEmail: EmailTemplate<AssignmentEmail> = {
  name: 'assignment',
  subject: ({ actorName, projectTitle, itemText }) =>
    `${actorName} gave you ${itemText === null ? 'a task' : 'a checklist item'} in ${projectTitle}`,
  text: ({ actorName, projectTitle, taskTitle, itemText, url, settingsUrl }) =>
    (itemText === null
      ? `${actorName} gave you the task "${taskTitle}" in "${projectTitle}" on Troupe.`
      : `${actorName} gave you "${itemText}", on the checklist of "${taskTitle}" in ` +
        `"${projectTitle}" on Troupe.`) + `\n\nSee it here:\n${url}\n\n${footer(settingsUrl)}\n`,
  body: ({ actorName, projectTitle, taskTitle, itemText, url, settingsUrl }) =>
    markup`<p>${
      itemText === null
        ? markup`${actorName} gave you the task <strong>${taskTitle}</strong>`
        : markup`${actorName} gave you <strong>${itemText}</strong>, on the checklist of <strong>${taskTitle}</strong>`
    } in <strong>${projectTitle}</strong> on Troupe.</p>
<p><a href="${url}">See it</a></p>
${htmlFooter(settingsUrl)}`,
};

export const termsWaitingEmail: EmailTemplate<TermsWaitingEmail> = {
  name: 'terms-waiting',
  subject: ({ projectTitle }) => `Terms for ${projectTitle} are waiting for you`,
  text: ({ actorName, projectTitle, version, url, settingsUrl }) =>
    `${actorName} proposed terms for "${projectTitle}" on Troupe (version ${version}). The ` +
    `work starts once every member accepts them.\n\nRead and answer them here:\n${url}\n\n` +
    `${footer(settingsUrl)}\n`,
  body: ({ actorName, projectTitle, version, url, settingsUrl }) =>
    markup`<p>${actorName} proposed terms for <strong>${projectTitle}</strong> on Troupe (version ${version}). The work starts once every member accepts them.</p>
<p><a href="${url}">Read and answer them</a></p>
${htmlFooter(settingsUrl)}`,
};

export const suggestionEmail: EmailTemplate<SuggestionEmail> = {
  name: 'invitation-suggested',
  subject: ({ actorName, projectTitle }) =>
    `${actorName} suggested inviting someone to ${projectTitle}`,
  text: ({ actorName, projectTitle, inviteeName, url, settingsUrl }) =>
    `${actorName} suggested inviting ${inviteeName ?? 'someone, by email address,'} to ` +
    `"${projectTitle}" on Troupe. Nothing is sent until an owner approves it.\n\n` +
    `Approve or withdraw it here:\n${url}\n\n${footer(settingsUrl)}\n`,
  body: ({ actorName, projectTitle, inviteeName, url, settingsUrl }) =>
    markup`<p>${actorName} suggested inviting ${inviteeName ?? 'someone, by email address,'} to <strong>${projectTitle}</strong> on Troupe. Nothing is sent until an owner approves it.</p>
<p><a href="${url}">Approve or withdraw it</a></p>
${htmlFooter(settingsUrl)}`,
};

function forRole(roleTitle: string | null): string {
  return roleTitle === null ? '' : ` for ${roleTitle}`;
}

/** "applied for Editor in", or "applied to" when the role has no title to give. */
function applied(roleTitle: string | null): string {
  return roleTitle === null ? 'applied to' : `applied for ${roleTitle} in`;
}

export const applicationReceivedEmail: EmailTemplate<ApplicationReceivedEmail> = {
  name: 'application-received',
  subject: ({ actorName, projectTitle }) => `${actorName} applied to ${projectTitle}`,
  text: ({ actorName, projectTitle, roleTitle, url, settingsUrl }) =>
    `${actorName} ${applied(roleTitle)} "${projectTitle}" on Troupe.\n\n` +
    `Read their application here:\n${url}\n\n${footer(settingsUrl)}\n`,
  body: ({ actorName, projectTitle, roleTitle, url, settingsUrl }) =>
    markup`<p>${actorName} ${applied(roleTitle)} <strong>${projectTitle}</strong> on Troupe.</p>
<p><a href="${url}">Read their application</a></p>
${htmlFooter(settingsUrl)}`,
};

export const applicationDeclinedEmail: EmailTemplate<ApplicationDeclinedEmail> = {
  name: 'application-declined',
  subject: ({ projectTitle }) => `Your application to ${projectTitle}`,
  text: ({ projectTitle, roleTitle, withMessage, url, settingsUrl }) =>
    `"${projectTitle}" didn't pick you${forRole(roleTitle)} this time.` +
    (withMessage ? ' They left you a message.' : '') +
    `\n\nSee your application here:\n${url}\n\n${footer(settingsUrl)}\n`,
  body: ({ projectTitle, roleTitle, withMessage, url, settingsUrl }) =>
    markup`<p><strong>${projectTitle}</strong> didn't pick you${forRole(roleTitle)} this time.${withMessage ? ' They left you a message.' : ''}</p>
<p><a href="${url}">See your application</a></p>
${htmlFooter(settingsUrl)}`,
};

export const applicationAcceptedEmail: EmailTemplate<ApplicationAcceptedEmail> = {
  name: 'application-accepted',
  subject: ({ projectTitle }) => `Your application to ${projectTitle} was accepted`,
  text: ({ actorName, projectTitle, roleTitle, url, settingsUrl }) =>
    `${actorName} picked you${forRole(roleTitle)} in "${projectTitle}" on Troupe. Once the team ` +
    `agrees terms that include you, you'll see the plan and the work.\n\n` +
    `See what's next here:\n${url}\n\n${footer(settingsUrl)}\n`,
  body: ({ actorName, projectTitle, roleTitle, url, settingsUrl }) =>
    markup`<p>${actorName} picked you${forRole(roleTitle)} in <strong>${projectTitle}</strong> on Troupe. Once the team agrees terms that include you, you'll see the plan and the work.</p>
<p><a href="${url}">See what's next</a></p>
${htmlFooter(settingsUrl)}`,
};

export const releaseDayEmail: EmailTemplate<ReleaseDayEmail> = {
  name: 'release-day',
  subject: ({ projectTitle }) => `It's release day for ${projectTitle}`,
  text: ({ projectTitle, releaseDate, url, settingsUrl }) =>
    `Today, ${releaseDate}, everyone in "${projectTitle}" posts their own part. Once yours is ` +
    `up, mark it as posted on Troupe, with its link, so the team sees it.\n\n` +
    `Your captions and your link are here:\n${url}\n\n${footer(settingsUrl)}\n`,
  body: ({ projectTitle, releaseDate, url, settingsUrl }) =>
    markup`<p>Today, ${releaseDate}, everyone in <strong>${projectTitle}</strong> posts their own part. Once yours is up, mark it as posted on Troupe, with its link, so the team sees it.</p>
<p><a href="${url}">See your captions and your link</a></p>
${htmlFooter(settingsUrl)}`,
};

/** About work its person handed in (#34). */
export interface ReviewedEmail extends NotificationEmail {
  /** The task it was handed in on, by its title then. */
  readonly taskTitle: string;
}

export const submissionApprovedEmail: EmailTemplate<ReviewedEmail> = {
  name: 'submission-approved',
  subject: ({ projectTitle }) => `Your work for ${projectTitle} was approved`,
  text: ({ projectTitle, taskTitle, url, settingsUrl }) =>
    `The owners of "${projectTitle}" approved the work you handed in for "${taskTitle}" on ` +
    `Troupe.\n\nSee it here:\n${url}\n\n${footer(settingsUrl)}\n`,
  body: ({ projectTitle, taskTitle, url, settingsUrl }) =>
    markup`<p>The owners of <strong>${projectTitle}</strong> approved the work you handed in for <strong>${taskTitle}</strong> on Troupe.</p>
<p><a href="${url}">See it</a></p>
${htmlFooter(settingsUrl)}`,
};

/** About a reconciliation of the ledger with Stripe (#39). */
export interface ReconciliationEmail extends NotificationEmail {
  /** How many differences it couldn't fix. */
  readonly mismatches: number;
}

export const reconciliationMismatchEmail: EmailTemplate<ReconciliationEmail> = {
  name: 'reconciliation-mismatch',
  subject: ({ projectTitle }) => `Payments in ${projectTitle} don't match Stripe's records`,
  text: ({ projectTitle, mismatches, url, settingsUrl }) =>
    `Troupe checked the payments of "${projectTitle}" against Stripe's records and found ` +
    `${differences(mismatches)} it couldn't fix.\n\nSee what differs here:\n${url}\n\n` +
    `${footer(settingsUrl)}\n`,
  body: ({ projectTitle, mismatches, url, settingsUrl }) =>
    markup`<p>Troupe checked the payments of <strong>${projectTitle}</strong> against Stripe's records and found ${differences(mismatches)} it couldn't fix.</p>
<p><a href="${url}">See what differs</a></p>
${htmlFooter(settingsUrl)}`,
};

/** Asks a member whom the terms pay to set up the account they're paid through (#37). */
export const payoutAccountNeededEmail: EmailTemplate<NotificationEmail> = {
  name: 'payout-account-needed',
  subject: ({ projectTitle }) => `Set up your payout account to be paid for ${projectTitle}`,
  text: ({ projectTitle, url, settingsUrl }) =>
    `The terms of "${projectTitle}" on Troupe pay you. To receive your cut, set up your payout ` +
    `account with Stripe, where you give your bank details: Troupe never sees them.\n\n` +
    `Set it up here:\n${url}\n\n${footer(settingsUrl)}\n`,
  body: ({ projectTitle, url, settingsUrl }) =>
    markup`<p>The terms of <strong>${projectTitle}</strong> on Troupe pay you. To receive your cut, set up your payout account with Stripe, where you give your bank details: Troupe never sees them.</p>
<p><a href="${url}">Set it up</a></p>
${htmlFooter(settingsUrl)}`,
};

function differences(count: number): string {
  return count === 1 ? 'one difference' : `${count} differences`;
}

export const changesRequestedEmail: EmailTemplate<ReviewedEmail> = {
  name: 'changes-requested',
  subject: ({ actorName, projectTitle }) =>
    `${actorName} asked for changes to your work for ${projectTitle}`,
  text: ({ actorName, projectTitle, taskTitle, url, settingsUrl }) =>
    `${actorName} asked for changes to the work you handed in for "${taskTitle}" in ` +
    `"${projectTitle}" on Troupe. Hand in a new revision once you've made them.\n\n` +
    `See what to change here:\n${url}\n\n${footer(settingsUrl)}\n`,
  body: ({ actorName, projectTitle, taskTitle, url, settingsUrl }) =>
    markup`<p>${actorName} asked for changes to the work you handed in for <strong>${taskTitle}</strong> in <strong>${projectTitle}</strong> on Troupe. Hand in a new revision once you've made them.</p>
<p><a href="${url}">See what to change</a></p>
${htmlFooter(settingsUrl)}`,
};

export interface CampaignEndedEmail extends NotificationEmail {
  readonly outcome: CampaignOutcome;
}

const campaignEndedSubject: Readonly<
  Record<CampaignOutcome, (data: CampaignEndedEmail) => string>
> = {
  funded: ({ projectTitle }) => `${projectTitle} is funded`,
  failed: ({ projectTitle }) => `The campaign for ${projectTitle} fell short of its goal`,
  cancelled: ({ actorName, projectTitle }) =>
    `${actorName} cancelled the campaign for ${projectTitle}`,
};

/** What happens to backers' money, which every member should know: never a backer or a card. */
const campaignEndedMoney: Readonly<Record<CampaignOutcome, string>> = {
  funded: 'What backers paid stays with Troupe until every member approves a payout.',
  failed:
    'No backer is charged now, and those who already paid are refunded, less the fee Stripe ' +
    'kept.',
  cancelled: 'No backer is charged, and Troupe lets go of every card saved for it.',
};

function campaignEndedLead({ actorName, projectTitle, outcome }: CampaignEndedEmail): string {
  switch (outcome) {
    case 'funded':
      return `The campaign for "${projectTitle}" on Troupe collected its goal.`;
    case 'failed':
      return `The campaign for "${projectTitle}" on Troupe ended short of its goal.`;
    case 'cancelled':
      return `${actorName} cancelled the campaign for "${projectTitle}" on Troupe.`;
  }
}

/** Tells everyone who works in a project how its campaign ended (#98). */
export const campaignEndedEmail: EmailTemplate<CampaignEndedEmail> = {
  name: 'campaign-ended',
  subject: (data) => campaignEndedSubject[data.outcome](data),
  text: (data) =>
    `${campaignEndedLead(data)} ${campaignEndedMoney[data.outcome]}\n\n` +
    `See the campaign here:\n${data.url}\n\n${footer(data.settingsUrl)}\n`,
  body: (data) =>
    markup`<p>${campaignEndedLead(data)} ${campaignEndedMoney[data.outcome]}</p>
<p><a href="${data.url}">See the campaign</a></p>
${htmlFooter(data.settingsUrl)}`,
};

/**
 * Asks everyone who works in a project to decide on cancelling it (#99). The owner's reason stays
 * in the app, where they decide.
 */
export const cancelRequestedEmail: EmailTemplate<NotificationEmail> = {
  name: 'cancel-requested',
  subject: ({ actorName, projectTitle }) => `${actorName} asked to cancel ${projectTitle}`,
  text: ({ actorName, projectTitle, url, settingsUrl }) =>
    `${actorName} asked to cancel "${projectTitle}" on Troupe and refund its backers. It is ` +
    'cancelled only if everyone who works in it approves, and one decline ends the request.\n\n' +
    `Read why, then approve or decline, here:\n${url}\n\n${footer(settingsUrl)}\n`,
  body: ({ actorName, projectTitle, url, settingsUrl }) =>
    markup`<p>${actorName} asked to cancel <strong>${projectTitle}</strong> on Troupe and refund its backers. It is cancelled only if everyone who works in it approves, and one decline ends the request.</p>
<p><a href="${url}">Read why, then approve or decline</a></p>
${htmlFooter(settingsUrl)}`,
};

export interface ProjectCancelledEmail extends NotificationEmail {
  readonly by: CancelledBy;
}

function cancelledLead({ projectTitle, by }: ProjectCancelledEmail): string {
  return by === 'members'
    ? `Everyone who works on "${projectTitle}" approved cancelling it on Troupe.`
    : `"${projectTitle}" didn't ship within 90 days of its release date, so Troupe cancelled it.`;
}

const CANCELLED_MONEY =
  'Every backer who paid is refunded what they paid, less the fee Stripe kept, and no one is ' +
  'charged again. The project is read-only from now on, and its page is closed.';

/** Tells everyone who works in a project that it was cancelled, and its backers refunded (#99). */
export const projectCancelledEmail: EmailTemplate<ProjectCancelledEmail> = {
  name: 'project-cancelled',
  subject: ({ projectTitle }) => `${projectTitle} was cancelled`,
  text: (data) =>
    `${cancelledLead(data)} ${CANCELLED_MONEY}\n\nSee it here:\n${data.url}\n\n` +
    `${footer(data.settingsUrl)}\n`,
  body: (data) =>
    markup`<p>${cancelledLead(data)} ${CANCELLED_MONEY}</p>
<p><a href="${data.url}">See the project</a></p>
${htmlFooter(data.settingsUrl)}`,
};

export interface ContributionEmail extends NotificationEmail {
  /** What the cost is for. */
  readonly purpose: string;
  /** The member's share with its currency, such as `$100.00`. */
  readonly amount: string;
  /** The cost's deadline, as the project's day (`YYYY-MM-DD`). */
  readonly payBy: string;
  /**
   * Who reminded them, such as `Ada` or `Ada's Claude Code` (#45). Null when Troupe did, as it
   * does once a day, and for the ask itself.
   */
  readonly remindedBy: string | null;
}

const CONTRIBUTION_MONEY =
  "You pay on Stripe's page: Troupe never sees your card. The money waits with Troupe until " +
  "the cost's rules release it to whoever buys it, and comes back to you, less Stripe's fee, if " +
  'the cost is cancelled first.';

/** Asks a member to pay their share of a cost everyone approved (#43). */
export const contributionRequestedEmail: EmailTemplate<ContributionEmail> = {
  name: 'contribution-requested',
  subject: ({ amount, projectTitle }) => `Pay your ${amount} share for ${projectTitle}`,
  text: ({ projectTitle, purpose, amount, payBy, url, settingsUrl }) =>
    `Everyone on "${projectTitle}" approved a shared cost: ${purpose}. Your share is ${amount}, ` +
    `to pay by ${payBy}. ${CONTRIBUTION_MONEY}

Pay it here:
${url}

${footer(settingsUrl)}
`,
  body: ({ projectTitle, purpose, amount, payBy, url, settingsUrl }) =>
    markup`<p>Everyone on <strong>${projectTitle}</strong> approved a shared cost: ${purpose}. Your share is <strong>${amount}</strong>, to pay by ${payBy}. ${CONTRIBUTION_MONEY}</p>
<p><a href="${url}">Pay your share</a></p>
${htmlFooter(settingsUrl)}`,
};

/** Who sent a reminder, when a member did (#45), to open it with. */
function reminderFrom(remindedBy: string | null): string {
  return remindedBy === null ? '' : `${remindedBy} sent you a reminder. `;
}

/**
 * Reminds a member of their unpaid share of a cost until its deadline, at most once a day:
 * Troupe does (#43), or a member, by hand or through their Claude Code (#45).
 */
export const contributionReminderEmail: EmailTemplate<ContributionEmail> = {
  name: 'contribution-reminder',
  subject: ({ amount, projectTitle }) => `Your ${amount} share for ${projectTitle} is unpaid`,
  text: ({ projectTitle, purpose, amount, payBy, remindedBy, url, settingsUrl }) =>
    `${reminderFrom(remindedBy)}Your ${amount} share of a cost on "${projectTitle}" ` +
    `(${purpose}) is still unpaid. It is due by ${payBy}. ${CONTRIBUTION_MONEY}

Pay it here:
${url}

${footer(settingsUrl)}
`,
  body: ({ projectTitle, purpose, amount, payBy, remindedBy, url, settingsUrl }) =>
    markup`<p>${reminderFrom(remindedBy)}Your <strong>${amount}</strong> share of a cost on <strong>${projectTitle}</strong> (${purpose}) is still unpaid. It is due by ${payBy}. ${CONTRIBUTION_MONEY}</p>
<p><a href="${url}">Pay your share</a></p>
${htmlFooter(settingsUrl)}`,
};

export interface CostReleaseHeldEmail extends NotificationEmail {
  /** What the cost is for. */
  readonly purpose: string;
  /**
   * What members paid, with its currency, such as `$200.00`: the buyer receives it less Stripe's
   * fees.
   */
  readonly amount: string;
  /** The project's day Troupe cancels the cost unless the account is ready (`YYYY-MM-DD`). */
  readonly holdUntil: string;
}

/**
 * Tells a cost's buyer that the money members paid them is ready, but their payout account can't
 * receive it yet (#44): Troupe holds it until a day, then cancels the cost and gives it back.
 */
export const costReleaseHeldEmail: EmailTemplate<CostReleaseHeldEmail> = {
  name: 'cost-release-held',
  subject: ({ amount, purpose }) => `Members paid ${amount} for ${purpose}: set up payouts`,
  text: ({ projectTitle, purpose, amount, holdUntil, url, settingsUrl }) =>
    `Everyone on "${projectTitle}" paid their share of a cost you buy: ${purpose}. Troupe holds ` +
    `the ${amount} they paid, less Stripe's fees, until your payout account can receive it. ` +
    `Unless it can by ${holdUntil}, Troupe cancels the cost and gives the money back.

Set up your payout account here:
${url}

${footer(settingsUrl)}
`,
  body: ({ projectTitle, purpose, amount, holdUntil, url, settingsUrl }) =>
    markup`<p>Everyone on <strong>${projectTitle}</strong> paid their share of a cost you buy: ${purpose}. Troupe holds the <strong>${amount}</strong> they paid, less Stripe's fees, until your payout account can receive it. Unless it can by ${holdUntil}, Troupe cancels the cost and gives the money back.</p>
<p><a href="${url}">Set up your payout account</a></p>
${htmlFooter(settingsUrl)}`,
};

export interface PayoutProposedEmail extends NotificationEmail {
  /** 1, 2, 3, … within the project. */
  readonly number: number;
  readonly statementVersion: number;
  /** What the project holds to pay out, with its currency, such as `$1,200.00`. */
  readonly held: string;
}

/**
 * Asks everyone who works in a completed project to approve a payout's statement by hand (#40):
 * no money moves until all of them approve the same version, and a new version starts over.
 */
export const payoutProposedEmail: EmailTemplate<PayoutProposedEmail> = {
  name: 'payout-proposed',
  subject: ({ number, projectTitle }) => `Approve payout ${String(number)} for ${projectTitle}`,
  text: ({ projectTitle, number, statementVersion, held, url, settingsUrl }) =>
    `Payout ${String(number)} of "${projectTitle}" pays out the ${held} it holds, by the terms ` +
    `you agreed: version ${String(statementVersion)} of its statement waits for your approval. ` +
    'No money moves until everyone who works in the project approves the same version, by hand.' +
    `

Read the statement, then approve it or decline it with a comment:
${url}

${footer(settingsUrl)}
`,
  body: ({ projectTitle, number, statementVersion, held, url, settingsUrl }) =>
    markup`<p>Payout ${String(number)} of <strong>${projectTitle}</strong> pays out the <strong>${held}</strong> it holds, by the terms you agreed: version ${String(statementVersion)} of its statement waits for your approval. No money moves until everyone who works in the project approves the same version, by hand.</p>
<p><a href="${url}">Read the statement</a></p>
${htmlFooter(settingsUrl)}`,
};

export interface PayoutHeldEmail extends NotificationEmail {
  /** The member's transfer, with its currency, such as `$400.00`. */
  readonly amount: string;
}

/**
 * Tells a member that Troupe holds their transfer from a payout until their payout account can
 * receive it (#40), and again two weeks on.
 */
export const payoutHeldEmail: EmailTemplate<PayoutHeldEmail> = {
  name: 'payout-held',
  subject: ({ amount, projectTitle }) => `${amount} from ${projectTitle} waits for you`,
  text: ({ projectTitle, amount, url, settingsUrl }) =>
    `Everyone on "${projectTitle}" approved a payout that sends you ${amount}. Troupe holds it ` +
    `until your payout account can receive money, and sends it as soon as it can.

Set up your payout account here:
${url}

${footer(settingsUrl)}
`,
  body: ({ projectTitle, amount, url, settingsUrl }) =>
    markup`<p>Everyone on <strong>${projectTitle}</strong> approved a payout that sends you <strong>${amount}</strong>. Troupe holds it until your payout account can receive money, and sends it as soon as it can.</p>
<p><a href="${url}">Set up your payout account</a></p>
${htmlFooter(settingsUrl)}`,
};

export interface CostReceiptOverdueEmail extends NotificationEmail {
  /** What the cost is for. */
  readonly purpose: string;
  /** Who bought it; null when the email goes to them. */
  readonly buyerName: string | null;
}

function receiptLead({ projectTitle, purpose, buyerName }: CostReceiptOverdueEmail): string {
  const who = buyerName === null ? 'You' : buyerName;
  const verb = buyerName === null ? "haven't" : "hasn't";
  return (
    `${who} received the money members paid for a cost on "${projectTitle}" (${purpose}) two ` +
    `weeks ago, and ${verb} shown what was spent yet.`
  );
}

/**
 * Tells everyone who works in a project that a cost's buyer hasn't shown what they spent, two
 * weeks after Troupe released the money to them (#44). Once per cost.
 */
export const costReceiptOverdueEmail: EmailTemplate<CostReceiptOverdueEmail> = {
  name: 'cost-receipt-overdue',
  subject: ({ projectTitle }) => `A receipt is overdue on ${projectTitle}`,
  text: (data) =>
    `${receiptLead(data)} The cost's history shows where its money went.\n\n` +
    `See it here:\n${data.url}\n\n${footer(data.settingsUrl)}\n`,
  body: (data) =>
    markup`<p>${receiptLead(data)} The cost's history shows where its money went.</p>
<p><a href="${data.url}">See it in Troupe</a></p>
${htmlFooter(data.settingsUrl)}`,
};

export interface ShipByWarningEmail extends NotificationEmail {
  /** 90 days after the release date (`YYYY-MM-DD`). */
  readonly shipBy: string;
  /** The day Troupe cancels the project unless it ships (`YYYY-MM-DD`). */
  readonly cancelOn: string;
}

/**
 * Warns everyone who works in a funded project that Troupe cancels it, and refunds its backers,
 * unless it ships in time (#99).
 */
export const shipByWarningEmail: EmailTemplate<ShipByWarningEmail> = {
  name: 'ship-by-warning',
  subject: ({ projectTitle, cancelOn }) =>
    `${projectTitle} is cancelled on ${cancelOn} unless it ships`,
  text: ({ projectTitle, shipBy, cancelOn, url, settingsUrl }) =>
    `Backers funded "${projectTitle}" on Troupe, which ships by ${shipBy}, 90 days after its ` +
    `release date. Unless it ships, Troupe cancels it on ${cancelOn} and refunds every backer.\n\n` +
    'Once it ships, an owner completes the project. If it needs more time, agree a later release ' +
    'date in new terms: the date moves with it.\n\n' +
    `See the project here:\n${url}\n\n${footer(settingsUrl)}\n`,
  body: ({ projectTitle, shipBy, cancelOn, url, settingsUrl }) =>
    markup`<p>Backers funded <strong>${projectTitle}</strong> on Troupe, which ships by ${shipBy}, 90 days after its release date. Unless it ships, Troupe cancels it on ${cancelOn} and refunds every backer.</p>
<p>Once it ships, an owner completes the project. If it needs more time, agree a later release date in new terms: the date moves with it.</p>
<p><a href="${url}">See the project</a></p>
${htmlFooter(settingsUrl)}`,
};

export interface SettleUpDueEmail {
  readonly projectTitle: string;
  /** The source, as the terms name it. */
  readonly label: string;
  /** The month, in words: `March 2027`. */
  readonly month: string;
  readonly url: string;
  readonly settingsUrl: string;
}

/**
 * Reminds a settled-up source's receiver to declare what it brought in last month (#100), even
 * when nothing came in.
 */
export const settleUpDueEmail: EmailTemplate<SettleUpDueEmail> = {
  name: 'settle-up-due',
  subject: ({ label, month }) => `What did ${label} bring in during ${month}?`,
  text: ({ projectTitle, label, month, url, settingsUrl }) =>
    `The terms of "${projectTitle}" on Troupe say the money from "${label}" lands with you, to ` +
    `be split with the team. Declare what came in during ${month}, with a link or a file that ` +
    'shows it, and pay it in through Troupe: the next payout splits it. If nothing came in, ' +
    `declare that.\n\nDeclare it here:\n${url}\n\n${footer(settingsUrl)}\n`,
  body: ({ projectTitle, label, month, url, settingsUrl }) =>
    markup`<p>The terms of <strong>${projectTitle}</strong> on Troupe say the money from <strong>${label}</strong> lands with you, to be split with the team. Declare what came in during ${month}, with a link or a file that shows it, and pay it in through Troupe: the next payout splits it. If nothing came in, declare that.</p>
<p><a href="${url}">Declare it</a></p>
${htmlFooter(settingsUrl)}`,
};
