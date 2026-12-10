# Data inventory

What Troupe keeps about people (#58): each personal field, where it lives, why it is kept, for how
long, and who sees it. This describes what the system does. The privacy policy and the terms are
Jainder's to write. [DESIGN §61](../DESIGN.md#61-privacy-58) covers exports, account deletion,
requests by email and the retention sweeps in full.

## Whose data

- **People with an account:** organizers, members and applicants. Clerk signs them in, and
  `users` keeps the rest.
- **Backers and buyers,** who have no account. A backer gives an email address with their pledge;
  a buyer's email address and country come from Stripe with their payment.
- **People someone else names:** an address invited by email, and a vendor's contact on an ops
  task.

## Where it lives

| Where        | What                                                                                             |
| ------------ | ------------------------------------------------------------------------------------------------ |
| Postgres     | Everything in the tables below (Neon)                                                            |
| Clerk        | The sign-in: email address, password or social sign-in, sessions                                 |
| Stripe       | Cards, customers, payments, refunds and members' payout accounts. Troupe never sees a card       |
| File storage | Files people upload: task files, receipts, application files (any S3-compatible store)           |
| Resend       | Emails as they were sent, when `EMAIL_MODE=resend`                                               |
| Logs         | One line per request and per job, on Render: never an email address or a token                   |
| Sentry       | Unexpected errors, when `SENTRY_DSN` is set: scrubbed, and never a request, a user or an address |
| OTLP backend | Traces and metrics, when `OTEL_EXPORTER_OTLP_ENDPOINT` is set: nothing about a person            |

Troupe calls no AI. A member's own Claude Code reads what Troupe's MCP tools give it, on the
member's own Claude plan, with an applicant's or backer's words marked untrusted. The daily brief
could be written by Claude if `ANTHROPIC_API_KEY` were set, which no deployment does: members'
names, task titles, blocked reasons and proposal titles would then go to Anthropic
([DESIGN §33](../DESIGN.md#33-daily-brief-31)).

## People with an account

| Data                                                                                   | Where                   | Why                                      | Kept                                    | Who sees it                                                                                                                     |
| -------------------------------------------------------------------------------------- | ----------------------- | ---------------------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Email address, whether it is verified                                                  | `users`                 | Emails they asked for; a copy of Clerk's | Until the account is deleted            | Only them                                                                                                                       |
| Name, handle, picture, bio, niches, time zone, social links                            | `users`, `social_links` | Their profile                            | Until the account is deleted            | Them, people sharing a current project, owners reviewing their open application; name and picture on a page they chose to be on |
| Notification settings                                                                  | `notification_prefs`    | What to tell them, and how               | With the account                        | Only them                                                                                                                       |
| Security log: agent tokens, payout accounts, approvals that move money, roles, exports | `security_events`       | So they can see what was done as them    | Until the account is deleted            | Only them                                                                                                                       |
| Agent tokens: name, prefix, project, times, and the secret's HMAC                      | `agent_tokens`          | Their Claude Code's access               | 30 days after revoked or expired        | Only them; the secret is never shown again                                                                                      |
| Calls their Claude Code made: tool, project, outcome                                   | `agent_tool_calls`      | Audit                                    | 90 days                                 | Nobody in Troupe: an audit for whoever runs it                                                                                  |
| Claude Code sessions: project, task, last tool                                         | `agent_sessions`        | Showing who is working with Claude Code  | As long as the project                  | The project's members                                                                                                           |
| Exports of their data                                                                  | `data_exports`          | The export they asked for                | 7 days once ready; 1 hour if never made | Only them                                                                                                                       |
| Stream tickets                                                                         | `stream_tickets`        | Opening the realtime stream              | 30 seconds                              | Nobody                                                                                                                          |

## Projects and the work

| Data                                                                    | Where                                                                                    | Why                                               | Kept                                                    | Who sees it                                                          |
| ----------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | ------------------------------------------------- | ------------------------------------------------------- | -------------------------------------------------------------------- |
| Memberships: role, role title, referral code, joined, left, on the page | `project_members`                                                                        | Who made the project, and whose link brought whom | As long as the project: payouts need who was in it      | The project's members                                                |
| Invitations: who invited whom, an invited email address                 | `invitations`                                                                            | Asking someone to join                            | 90 days after it closes; open ones expire after 14 days | The project's members, and the person invited                        |
| Terms and agreements: each person's cut, deliverables, acceptances      | `terms_*`, `agreement_*`                                                                 | The record of what everyone agreed                | As long as the project                                  | The project's members                                                |
| Messages: author, words, mentions, files                                | `messages`, `channels`, `assets`                                                         | The project's chat                                | As long as the project, unless the author deletes them  | The project's members                                                |
| What each person has read                                               | `channel_reads`                                                                          | Unread counts                                     | As long as the project                                  | Only them                                                            |
| Tasks, notes, checklists, proposals, files                              | `tasks`, `task_notes`, `checklist_items`, `task_proposals`, `task_attachments`, `assets` | The project's work                                | As long as the project                                  | The project's members                                                |
| A vendor's name, email address, phone and link                          | `ops_details`                                                                            | Booking the vendor                                | As long as the task                                     | The project's members                                                |
| Deliveries: notes, links, files, reviews, Claude Code's review notes    | `submissions`, `submission_*`, `agent_review*`                                           | Handing in and approving each part                | As long as the project                                  | The project's members                                                |
| Kits: DM text, captions, the post of their part                         | `member_kits`                                                                            | Promoting the project                             | As long as the project                                  | Only the member; where each posted their part, the project's members |
| Visits through each member's link, by day                               | `page_visits`                                                                            | Counting what each link brought                   | As long as the project                                  | The project's members                                                |
| The activity feed and daily briefs: who did what, names and titles      | `activities`, `briefs`                                                                   | Everyone knowing what happened                    | As long as the project                                  | The project's members, by each entry's audience                      |
| Notifications                                                           | `notifications`                                                                          | Telling people what needs them                    | 90 days                                                 | Only the person told                                                 |
| Credits: project title, role title, release day, referral code          | `credits`                                                                                | The projects they shipped, on their profile       | Until the account is deleted                            | Whoever sees their profile; they may hide one                        |

A project lasts until its owners delete it, which only a project still forming can be.

## Applications

| Data                                                                                     | Where                  | Why                  | Kept                       | Who sees it                                                                      |
| ---------------------------------------------------------------------------------------- | ---------------------- | -------------------- | -------------------------- | -------------------------------------------------------------------------------- |
| The video link, answers, sample links, 18+ confirmation, who referred them, the decision | `applications`         | Applying for a role  | 90 days after the decision | The applicant and the project's owners; never who referred them to the applicant |
| Files sent with it                                                                       | `assets`, file storage | Showing their work   | With the application       | The applicant and the project's owners                                           |
| Owners' private notes about the applicant                                                | `applicant_notes`      | Reviewing applicants | With the application       | The project's owners only                                                        |

## Money

Money records stay when someone deletes their account or asks to be erased: they are financial
records, and the ledger has to keep adding up. The person in them is anonymized instead (below).

| Data                                                                   | Where                                                    | Why                                          | Kept                                                          | Who sees it                                     |
| ---------------------------------------------------------------------- | -------------------------------------------------------- | -------------------------------------------- | ------------------------------------------------------------- | ----------------------------------------------- |
| Payout account: Stripe's id, country, status                           | `payout_accounts`                                        | Paying members their cut                     | For good                                                      | Only them; Stripe holds their identity and bank |
| Payouts, their statements and approvals; transfers and reversals       | `payouts`, `payout_*`, `transfers`, `transfer_reversals` | Paying everyone their cut                    | For good                                                      | The project's members                           |
| Costs: who proposed, bought and approved; shares and what each paid in | `costs`, `cost_*`                                        | Sharing costs                                | For good                                                      | The project's members                           |
| Settle-ups: amount, month, links, note, evidence                       | `settle_ups`, `assets`                                   | Splitting income that landed with one member | For good                                                      | The project's members                           |
| The ledger: what each member was paid or owed                          | `ledger_entries`                                         | The books                                    | For good                                                      | The project's members                           |
| A payer's email address and country on a sale or a charged pledge      | `income`                                                 | Who paid, for refunds and disputes           | For good, unless they ask to be erased: then the address goes | The project's owners only                       |
| Reconciliations: who asked for one                                     | `reconciliations`                                        | Checking the books against Stripe            | For good                                                      | The project's owners                            |

## Backers and buyers

| Data                                                            | Where               | Why                                                  | Kept                                                                                                                 | Who sees it                                                            |
| --------------------------------------------------------------- | ------------------- | ---------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| A backer's email address                                        | `pledges`           | Their pledge's emails: confirmed, charged, refunded  | 30 days after the campaign ends for a pledge never charged; for good for a charged one, unless they ask to be erased | Nobody in the project; owners see a charged pledge's payer on `income` |
| Stripe's ids for their customer and card, and their link's hash | `pledges`           | Charging the saved card; their link to cancel or pay | With the pledge                                                                                                      | Nobody                                                                 |
| A pledge or sale's referral code                                | `pledges`, `income` | Crediting the member whose link brought them         | For good                                                                                                             | Counted per link, never named                                          |
| Requests by email to export or erase                            | `privacy_requests`  | Confirming the address is theirs                     | The address until it is done or expires (24 hours); the done request 30 days                                         | Nobody                                                                 |

## Email, safety and plumbing

| Data                                                                                       | Where                               | Why                                      | Kept                                                                                  | Who sees it         |
| ------------------------------------------------------------------------------------------ | ----------------------------------- | ---------------------------------------- | ------------------------------------------------------------------------------------- | ------------------- |
| An email: address, subject and body, and a hash of the address                             | `emails`                            | Sending it, retrying it                  | The address and content until it is sent or given up, in production; the rest 30 days | Nobody              |
| Addresses that bounced or unsubscribed, as a hash only                                     | `email_suppressions`                | Never emailing them again                | For good, so it holds after an erasure                                                | Nobody              |
| Stripe's events, with the customer's details                                               | `stripe_events`                     | Recording payments exactly once          | 30 days once handled                                                                  | Nobody              |
| Events, by actor, with what changed                                                        | `outbox_events`, `processed_events` | Telling the rest of Troupe what happened | 30 days once relayed                                                                  | Nobody              |
| Clerk's webhook deliveries, by id                                                          | `processed_webhooks`                | Applying each once                       | 30 days                                                                               | Nobody              |
| A request's answer, by caller                                                              | `idempotency_keys`                  | Answering a retry the same               | 24 hours                                                                              | The caller          |
| A caller's user id, token or IP address, with a count                                      | `rate_limit_counters`               | Rate limits                              | Until its window ends: an hour at most for an address                                 | Nobody              |
| A page visitor's key: an HMAC of the project, their address and browser                    | `page_visitors`, `page_visit_salts` | Counting a visitor once                  | 1 hour; each day's salt is deleted after the day, so no key can be traced back        | Nobody              |
| Request and job logs: path, status, user id, token id                                      | Render's logs                       | Running the service                      | As long as Render keeps them                                                          | Whoever runs Troupe |
| Unexpected errors: type, scrubbed message and stack, request, job and trace ids            | Sentry, when set                    | Fixing what broke                        | As long as Sentry keeps them                                                          | Whoever runs Troupe |
| Traces and metrics: routes, queues, tools, statuses, timings, queries without their values | The OTLP backend, when set          | Seeing what is slow or failing           | As long as the backend keeps them                                                     | Whoever runs Troupe |
| Alerts and the daily money check: counts, and Troupe's ids of jobs and transfers           | `emails`, to `OPS_EMAIL`            | Telling whoever runs Troupe              | As any email                                                                          | Whoever runs Troupe |

A request's log line never holds its query string or a project page's token, and the client's
address is logged only at debug level. `src/http/logs.test.ts` runs every kind of link, a request by
email, an export, an account deletion and Claude Code, and checks that no email address or token
reaches the logs. Locally, `EMAIL_MODE=log` writes each email to the log instead of sending it,
address and links included; production refuses that mode.

Traces, metrics and error reports leave the process only when their settings are set, over https
in production ([DESIGN §62](../DESIGN.md#62-observability-59)). Spans are named by route pattern,
queue, tool or query operation, and a query's values are never recorded. An error report is built
field by field, with no request, header, body, user or address, and its message and stack are
scrubbed of email addresses, keys, tokens, ids and IP addresses first. `src/infra/scrub.test.ts`
and `src/infra/sentry.test.ts` check both.

## What an export holds

`POST /api/v1/me/data-exports` builds one JSON file with these parts, in this order
(`src/services/personal-data.ts`; `src/services/__golden__/data-export.json` is a whole one):

| Part                      | What                                                                                 |
| ------------------------- | ------------------------------------------------------------------------------------ |
| `profile`                 | Email address, name, handle, picture, bio, niches, time zone and social links        |
| `notificationPreferences` | Each kind of notification, in the app and by email                                   |
| `memberships`             | Every project they were in, current or left, with role, role title and referral code |
| `applications`            | What they applied with, with their files' names, and each decision                   |
| `messages`                | Every message they wrote and haven't deleted                                         |
| `tasks`                   | Every task assigned to them, in any project                                          |
| `submissions`             | The parts they handed in, with each revision                                         |
| `settleUps`               | Income they declared                                                                 |
| `contributions`           | Their shares of costs                                                                |
| `earnings`                | What their money page shows, per project and in all                                  |
| `transfers`               | What payouts sent them                                                               |
| `credits`                 | Their credits, hidden ones included                                                  |
| `agentTokens`             | Their agent tokens, without secrets                                                  |
| `securityEvents`          | Their security log                                                                   |

Other people appear only through the titles of the projects and roles they shared. An export
leaves out what other people wrote, even about them: owners' notes on their application, reviews
of their work, other members' messages. They read those in the project while they are in it.

A backer or a buyer without an account asks by email instead
(`POST /api/v1/public/privacy/requests`), and gets their pledges, their payments and invitations
to their address.

## Deleting an account

`DELETE /api/v1/me` takes the person out of Troupe, then out of Clerk. What happens to each kind
of data:

- **Removed:** their email address, name, handle, picture, bio, niches and social links; their
  agent tokens, credits, security log, notifications and exports; and their open applications,
  withdrawn, with their files. Decided ones go with the sweep below.
- **Ended:** their memberships. A cost not released yet is cancelled and what was paid for it
  refunded, less Stripe's fee. The last owner's project goes to the earliest member.
- **Their choice:** their messages, deleted with `deleteMessages=true`, or kept under
  "Deleted user".
- **Kept, under "Deleted user":** the money records, terms, tasks, deliveries and the activity
  feed, so every project's books still add up. Daily briefs keep the names they were written
  with, as messages keep what they said.

## Retention sweeps

`maintenance.purge-expired` runs every day and deletes what is past its window, each sweep by its
own rule. `src/services/maintenance.test.ts` checks each window with a fixed clock, and each
store's contract test checks, on memory and Postgres, that a sweep takes only what is past it.

| What                                                     | Deleted                                                    |
| -------------------------------------------------------- | ---------------------------------------------------------- |
| Decided applications, with their files and owners' notes | 90 days after the decision                                 |
| Closed invitations                                       | 90 days after they closed                                  |
| A backer's email address on a pledge never charged       | 30 days after its campaign ended                           |
| Exports                                                  | When they expire, 7 days after ready; 1 hour if never made |
| Requests by email                                        | Pending ones when they expire; done ones after 30 days     |
| Agents' tool calls, notifications                        | 90 days                                                    |
| Agent tokens revoked or expired                          | 30 days after                                              |
| Emails, events, Clerk's and Stripe's webhook deliveries  | 30 days                                                    |
| Idempotency keys                                         | 24 hours                                                   |
| Page visitors                                            | 1 hour, and the salts of past days                         |
| Rate-limit counters, stream tickets                      | When their window ends                                     |
