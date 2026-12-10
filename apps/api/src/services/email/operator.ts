import type { MoneyCheck } from '../../domain/system-status.js';
import { type EmailTemplate, markup } from './templates.js';

/** These go to `OPS_EMAIL` only: the person who runs Troupe, never its users (#59). */

export interface OpsAlertEmail {
  readonly title: string;
  readonly detail: string;
  /** The runbook, as a path from the repository's root. */
  readonly runbook: string;
  /** When the watch job saw it, as an ISO time. */
  readonly at: string;
}

/** An alert from the watch job: what is wrong, and the runbook that says what to do. */
export const opsAlertEmail: EmailTemplate<OpsAlertEmail> = {
  name: 'ops-alert',
  subject: ({ title }) => `Troupe alert: ${title}`,
  text: ({ title, detail, runbook, at }) =>
    `${title}.\n\n${detail}\n\nWhat to do: ${runbook} in the repository.\n` +
    `Seen at ${at}. You get this alert at most once a day; \`pnpm ops:status\` shows it now.\n`,
  body: ({ title, detail, runbook, at }) =>
    markup`<p><strong>${title}.</strong></p>
<p>${detail}</p>
<p>What to do: <code>${runbook}</code> in the repository.</p>
<p>Seen at ${at}. You get this alert at most once a day; <code>pnpm ops:status</code> shows it
now.</p>`,
};

function day(check: MoneyCheck): string {
  return check.until.toISOString().slice(0, 10);
}

function lines(check: MoneyCheck): string[] {
  const { ledger, transfers, held, failedTransfers } = check;
  const out = [
    `Ledger against Stripe's payments: ${ledger.checked} payments checked in ` +
      `${ledger.projects} projects, ${ledger.recorded} recorded late, ${ledger.mismatches} mismatches.`,
    transfers === null
      ? 'Transfers: not checked, Stripe is off.'
      : `Transfers sent: ${transfers.checked} read back from Stripe` +
        `${transfers.complete ? '' : ' (only the first: the rest wait for tomorrow)'}, ` +
        `${transfers.problems.length} differ.`,
    ...(transfers?.problems ?? []).map(
      (problem) => `  ${problem.transferId} (${problem.stripeTransferId}): ${problem.detail}`,
    ),
    `Held for a payout account: ${held.count}` +
      `${held.oldestAt === null ? '' : `, the oldest since ${held.oldestAt.toISOString()}`}.`,
    `Failed transfers: ${failedTransfers}.`,
  ];
  return out;
}

/** The daily money check's report: all clear, or what to look at. */
export const moneyCheckEmail: EmailTemplate<MoneyCheck> = {
  name: 'ops-money-check',
  subject: (check) =>
    check.toLookAt === 0
      ? `Troupe money check for ${day(check)}: all clear`
      : `Troupe money check for ${day(check)}: ${check.toLookAt} to look at`,
  text: (check) =>
    `The day up to ${check.until.toISOString()}.\n\n${lines(check).join('\n')}\n\n` +
    "Mismatches are on each project's reconciliations; what to do is in " +
    'docs/runbooks/stuck-transfers.md and docs/runbooks/webhook-failures.md.\n',
  body: (check) =>
    markup`<p>The day up to ${check.until.toISOString()}.</p>
<ul>${lines(check).map((line) => markup`<li>${line}</li>`)}</ul>
<p>Mismatches are on each project's reconciliations; what to do is in
<code>docs/runbooks/stuck-transfers.md</code> and <code>docs/runbooks/webhook-failures.md</code>.</p>`,
};
