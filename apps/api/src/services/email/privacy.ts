import type { PrivacyRequestKind } from '../../domain/privacy-requests.js';
import { type EmailTemplate, markup } from './templates.js';

export interface DataExportReadyEmail {
  /** The page in the app where the export is downloaded, signed in: never the file itself. */
  readonly url: string;
  /** Until when it can be downloaded, such as `2026-12-17 18:00 UTC`. */
  readonly until: string;
}

/**
 * Sent when an export of someone's data is ready (#58). It links to the app, where only they can
 * download it, so a forwarded email gives nothing away.
 */
export const dataExportReadyEmail: EmailTemplate<DataExportReadyEmail> = {
  name: 'data-export-ready',
  subject: () => 'Your Troupe data is ready',
  text: ({ url, until }) =>
    'The export of your data you asked for is ready.\n\n' +
    `Download it in Troupe, signed in, until ${until}:\n${url}\n\n` +
    'After that it is deleted. If you did not ask for it, check your security log there.\n',
  body: ({ url, until }) =>
    markup`<p>The export of your data you asked for is ready.</p>
<p><a href="${url}">Download it in Troupe</a>, signed in, until ${until}.
After that it is deleted.</p>
<p>If you did not ask for it, check your security log there.</p>`,
};

export interface PrivacyRequestEmail {
  readonly kind: PrivacyRequestKind;
  /** Where the request is confirmed, with the token in the fragment. */
  readonly url: string;
  /** Until when the link works, such as `2026-12-11 18:00 UTC`. */
  readonly until: string;
}

function asked(kind: PrivacyRequestKind): string {
  return kind === 'export'
    ? 'a copy of what Troupe keeps under this address'
    : 'Troupe to erase what it keeps under this address';
}

function effect(kind: PrivacyRequestKind): string {
  return kind === 'export'
    ? 'You see it there once you confirm.'
    : 'Erasing cancels any pledge that can still be cancelled, and removes this address from ' +
        'your pledges, payments and invitations. Amounts and dates stay in the projects’ books.';
}

/**
 * Sent when someone with no account asks for their data or its erasure (#58). Only who reads the
 * mailbox can confirm it; anyone who did not ask can ignore it.
 */
export const privacyRequestEmail: EmailTemplate<PrivacyRequestEmail> = {
  name: 'privacy-request',
  subject: ({ kind }) =>
    kind === 'export' ? 'Confirm your request for your data' : 'Confirm your request to erase',
  text: ({ kind, url, until }) =>
    `Someone, hopefully you, asked for ${asked(kind)}.\n\n` +
    `Confirm it here, until ${until}:\n${url}\n\n` +
    `${effect(kind)}\n\n` +
    'If you did not ask, ignore this email: nothing happens.\n',
  body: ({ kind, url, until }) =>
    markup`<p>Someone, hopefully you, asked for ${asked(kind)}.</p>
<p><a href="${url}">Confirm it</a>, until ${until}.</p>
<p>${effect(kind)}</p>
<p>If you did not ask, ignore this email: nothing happens.</p>`,
};
