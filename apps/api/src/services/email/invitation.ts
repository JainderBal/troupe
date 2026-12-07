import { type EmailTemplate, markup } from './templates.js';

export interface InvitationEmail {
  readonly inviterName: string;
  readonly projectTitle: string;
  /** Where the invitee answers: the claim link of an email invitation, or the app's invitations. */
  readonly url: string;
  /** The last day it is open, as `YYYY-MM-DD` (UTC). */
  readonly openUntil: string;
}

/** Sent when an owner sends an invitation, approves a suggestion, or resends one (#15). */
export const invitationEmail: EmailTemplate<InvitationEmail> = {
  name: 'invitation',
  subject: ({ inviterName, projectTitle }) =>
    `${inviterName} invited you to ${projectTitle} on Troupe`,
  text: ({ inviterName, projectTitle, url, openUntil }) =>
    `${inviterName} invited you to join "${projectTitle}" on Troupe.\n\n` +
    `See the invitation and answer it here:\n${url}\n\n` +
    `It is open until ${openUntil}. If you were not expecting it, you can ignore this email.\n`,
  body: ({ inviterName, projectTitle, url, openUntil }) =>
    markup`<p>${inviterName} invited you to join <strong>${projectTitle}</strong> on Troupe.</p>
<p><a href="${url}">See the invitation</a></p>
<p>It is open until ${openUntil}. If you were not expecting it, you can ignore this email.</p>`,
};
