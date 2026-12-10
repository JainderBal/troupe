# 0036: Payouts approved by everyone, sent by jobs

- Status: accepted
- Issue: #40

## Context

Once a project ships, the money it holds through Troupe (§47) has to reach everyone in the
proportions they agreed: approved costs repaid first if the terms say so, then fixed amounts, then
shares, with each share earned by delivering. Nobody should have to trust a teammate to pass money
on, and approvals are by hand only: no person or Claude Code moves money outside the rules everyone
approved. Income keeps arriving after the project ships, under whichever agreement version was in
force, and refunds or lost disputes can take back income that was already paid out. Troupe never
pays Stripe's fees, and must never send money it doesn't hold, or send it twice.

## Decision

- **A statement per currency, in the agreed order.** A payout's statement covers everything the
  ledger holds for the project in one currency, less what approved payouts haven't sent yet,
  line by line: costs repaid, fixed amounts, then shares. Each income line counts under the
  agreement version it was paid under. The lines add up to what's held, cent for cent.
- **Earned by delivering.** Each member's pay is divided evenly between their deliverables, and
  each deliverable's part goes to whoever handed in its approved pieces. What a part nobody
  finished would have had goes to everyone who earned theirs; a version whose shares nobody earned
  holds its part for a later payout.
- **One version, approved by everyone, by hand.** Any change to what's held before the last
  approval makes a new version of the statement, and everyone approves again. The last approval
  works the statement out once more under the project's lock, so it either completes the version
  everyone saw or is refused. Only the web app approves: agents are refused.
- **Transfers from Troupe's balance, sent by jobs.** The last approval makes one transfer per
  person in its unit; a job sends them after it commits. A payout pays out many charges, so its
  transfers draw on Troupe's available balance rather than one charge. Each is claimed before
  Stripe is called, keyed by payout, membership and amount, and the payout's transfer group is
  listed first, since Stripe forgets keys after a day.
- **Held until the member can be paid.** A member whose payout account can't receive money gets a
  held transfer, sent once the account is enabled, with a reminder after two weeks.
- **Refunds unwind the newest payout first, from the bottom up.** What an income line no longer
  holds is given back by the payouts that paid it out, newest first, shares before fixed amounts
  before costs repaid. Each member's part is reversed from their transfer, or taken off it before
  it's sent. What Stripe can't take back is carried: their next transfers in the project pay it
  down first.
- **Stripe's word on what came back.** Transfer webhooks read the transfer from Stripe, every
  reversal included, so a reversal made in Stripe's dashboard reaches the ledger too.

## Alternatives considered

- **A transfer per sale, as costs release per share (ADR 0035).** Costs repaid first and fixed
  amounts couldn't come before shares, nobody would approve anything, and every sale would mean a
  transfer per member.
- **Each transfer drawing on one charge (`source_transaction`).** A payout spans many charges, and
  a transfer can draw on only one.
- **Approvals that survive a new version.** Members would approve numbers they never saw.
- **Paying a share nobody earned to whoever was meant to earn it.** The terms pay for approved
  work, not for a slot in the split.
- **A table of what each member owes.** It is derived from reversals and later statements instead,
  so it can't drift from them.
- **Refunding from Troupe's own money when a member's account can't give back.** Troupe would pay
  for members' refunds.

## Consequences

- Nothing is paid out until every owner and member approves, so one member who never answers holds
  everyone's money; an owner can propose again once a payout is declined.
- Troupe's available balance must cover a payout when its jobs run. Money Stripe hasn't made
  available yet fails the transfer, and the hourly sweep tries again.
- A member who owes after a refund is paid less in later payouts of that project and currency;
  until then, the others' shares covered the shortfall.
- Fixed amounts are paid only in the terms' currency: income in another currency goes to costs and
  shares.
- A transfer's key names its amount, so a refund that lowers a transfer not yet sent makes a new
  key, never a refused one.
