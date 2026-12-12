# Troupe

Troupe helps small creators make one ambitious project together, instead of another "top 5"
video. An organizer pitches the project on their own channels, anyone can apply for a role, the
team agrees the terms, fans back it, and whatever money it makes is split by rules. The direction
is in [docs/direction.md](docs/direction.md). A team can:

- pitch with a video and an unlisted project page, where anyone applies for a role that says
  what it pays
- agree on terms (each member's pay, deliverables, dates, revenue sources) before anyone commits
- plan and do the work: board, group chat, task threads, a private lane for each member
- bring their own Claude Code: each member connects their own agent from the terminal, and it
  works through Troupe's MCP tools while their footage stays on their computer
- submit work for review, checked by rules and teammates' agents first, then approved by people
- get paid by rules: fans back the project all-or-nothing, and Stripe Connect pays each member's
  cut once every member approves (test mode)
- share costs safely: everyone approves first, then rules release or refund the money
- earn a credit on their profile for every project they ship

## Screenshots

The demo project, "Six Kitchens, One Night", running locally. Everyone in it is made up.

<table>
  <tr>
    <td width="50%" valign="top"><img src="docs/screenshots/project-page.png" alt="The project page: the pitch, backing and rewards"><br><sub>The project page: the pitch, backing and rewards</sub></td>
    <td width="50%" valign="top"><img src="docs/screenshots/project-page-phone.png" alt="The same page on a phone"><br><sub>The same page on a phone</sub></td>
  </tr>
  <tr>
    <td width="50%" valign="top"><img src="docs/screenshots/group-chat.png" alt="The group chat"><br><sub>The group chat</sub></td>
    <td width="50%" valign="top"><img src="docs/screenshots/board.png" alt="The board, by status"><br><sub>The board, by status</sub></td>
  </tr>
  <tr>
    <td width="50%" valign="top"><img src="docs/screenshots/task.png" alt="A task and its thread"><br><sub>A task and its thread</sub></td>
    <td width="50%" valign="top"><img src="docs/screenshots/people.png" alt="People on the team"><br><sub>People on the team</sub></td>
  </tr>
  <tr>
    <td width="50%" valign="top"><img src="docs/screenshots/terms.png" alt="Terms and money: the split everyone agreed to"><br><sub>Terms and money: the split everyone agreed to</sub></td>
    <td width="50%" valign="top"><img src="docs/screenshots/money.png" alt="Money: the project's account, backing and sales"><br><sub>Money: the project's account, backing and sales</sub></td>
  </tr>
  <tr>
    <td width="50%" valign="top"><img src="docs/screenshots/new-pitch.png" alt="Pitching a new project"><br><sub>Pitching a new project</sub></td>
    <td width="50%" valign="top"><img src="docs/screenshots/claude-code.png" alt="Connecting your own Claude Code"><br><sub>Connecting your own Claude Code</sub></td>
  </tr>
  <tr>
    <td width="50%" valign="top"><img src="docs/screenshots/payouts.png" alt="Payouts to your own Stripe account"><br><sub>Payouts to your own Stripe account</sub></td>
  </tr>
</table>

## Status

The API is built, one feature per pull request. The roadmap is in the
[milestones](../../milestones) and [issues](../../issues). The web app in `apps/web` runs the whole
workflow on the typed client in `packages/client`:

- onboarding with drawn avatars;
- pitching and the project page;
- applying and picking a team;
- agreeing the split;
- group chat, the board and task threads;
- connecting Claude Code;
- costs, backing, selling and payouts;
- notifications and credits.

Not built in the web app yet: Claude Code on the web, deliveries and reviews, and the release kit.
Deploying is on hold.

## Guides

- [Connect your Claude Code](docs/creator-guide-claude-code.md): install it, sign in with your
  own account, connect it to Troupe once, then start it on a task with one command.
- [Deploy v0](docs/deploy.md): put the API online for friends on free plans (Render, Neon and
  Clerk), then smoke test it with `corepack pnpm smoke --url <api>`.
- [Runbooks](docs/runbooks/README.md): what to do when an alert fires, or when an agent token, a
  page link or an account is compromised, with `corepack pnpm ops:status` and the other commands.

## Setup

Requirements: Node 24 (see `.nvmrc`) and Corepack, which ships with Node. pnpm is pinned in
`package.json` and run through Corepack, so nothing else needs to be installed globally.

```bash
corepack pnpm install
```

```bash
corepack pnpm verify
```

`verify` runs, in order: Prettier, ESLint, the architecture rules, TypeScript, the OpenAPI
freshness check, the tests with coverage, and the build. CI runs the same command on every pull
request, plus a gitleaks secret scan and a dependency audit.

## Run the API locally

Copy `.env.example` to `.env` for local settings. `.env` is git-ignored and must never be
committed. The defaults run everything in memory with development sign-in, so no accounts are
needed to start.

```bash
cp .env.example .env
```

```bash
corepack pnpm dev
```

To use Postgres instead of memory, start the local database and set `DATABASE_URL` in `.env`
to `postgres://troupe@localhost:5432/troupe`. Migrations run when the server starts.

```bash
docker compose up -d
```

With Postgres, also set `AGENT_TOKEN_PEPPER` in `.env`. Claude Code's keys are checked against
it, and without one the API makes a new one each time it starts, so every connected Claude Code
stops working after a restart. This adds one without printing it:

```bash
echo "AGENT_TOKEN_PEPPER=$(openssl rand -base64 32)" >> .env
```

With Postgres, background jobs (emails, reminders, clean-up) run in a separate worker process.
Start it in a second terminal. With memory data the API runs jobs itself, so no worker is needed.

```bash
corepack pnpm dev:worker
```

Outside production, sign-in is faked: the header `X-Dev-User: ada` acts as the development user
`ada`, created on first use. With `AUTH_MODE=clerk` and the Clerk keys, the web app's Clerk
session is used instead, and Clerk's webhooks keep users current (see `.env.example` for the
endpoint to add in Clerk).

```bash
curl -H 'X-Dev-User: ada' http://localhost:4000/api/v1/me
```

Without `RESEND_API_KEY`, emails are written to the log instead of being sent. Outside
production, http://localhost:4000/api/dev/mailbox lists them with their content, and a `DELETE`
on the same URL empties it.

The API listens on http://localhost:4000. The reference docs are at
http://localhost:4000/api/docs, and `GET /healthz` and `GET /readyz` answer the hosting platform's
probes. Every variable is described in `.env.example` and in `docs/DESIGN.md`.

### The demo project

The demo seed builds "Six Kitchens, One Night", the project the launch video films (#153). It
makes:

- eight people;
- the project's roles;
- the agreed split;
- a board up to T-21;
- a live campaign;
- tickets on sale.

It goes through the API as each person would, so the API must run with development sign-in, and
with Stripe's test key for the campaign and the tickets.

```bash
corepack pnpm seed:demo
```

How it runs:

- **Run again.** Each step looks at what is there first, so a second run changes nothing, and
  one that stopped part way carries on.
- **`--until terms`** stops with the terms waiting on Theo alone, so his Agree can be filmed. Run
  the seed again without it to finish.
- **`--campaign-days`** sets how long the campaign runs: 3 days by default.
- **`--api`** points the seed at another API.

To use the project, sign in as `maya`, `theo`, `ana`, `kofi`, `jonah`, `lucia`, `priya` or
`ines`. Maya owns the project. The seed never makes payout accounts: each person sets up theirs
in onboarding.

## Run the web app locally

The web app runs on http://localhost:5173, which the API allows by default. Start the API first,
then the web app in another terminal.

```bash
corepack pnpm dev:web
```

The web app needs no keys of its own. It asks the API how people sign in
(`GET /api/v1/meta`) and follows that:

- **Development sign-in** (the default): a person switcher. You type any name, such as `maya`, and
  you're that person. Names you've used are kept as buttons, and each tab can be someone else, so
  two windows can show two people side by side.
- **`AUTH_MODE=clerk`:** Troupe's own sign-in, with Google, Apple or a code by email, on the Clerk
  instance the API uses. It takes Clerk's publishable key from the API, never the secret key.

For an API somewhere else, set `VITE_API_URL` in `apps/web/.env.local`. The address must be in
that API's `WEB_ORIGIN`.

## Try the whole app

With the API and the web app running (memory data and development sign-in are enough):

1. Open http://localhost:5173 and sign in as any name, such as `maya`. Onboarding asks for a
   handle and an avatar.
2. Pitch a project, add a role, and open its page. Copy the link.
3. In a second window (a private window, or another tab), sign in as someone else, such as `rio`.
   Open the link and apply.
4. Back as `maya`: under People, add them to the team. Under Terms and money, propose the split.
   As `rio`, agree to it; then `maya` starts the work.
5. Add tasks on the Board, talk in the group chat and task threads, and connect Claude Code from
   Settings. [The guide](docs/creator-guide-claude-code.md) has the rest.

### How the money works

Troupe never holds anyone's card or bank details. Stripe does: Checkout takes payments, and each
person's own Stripe account receives their pay.

- **Everyone gets their own Stripe account.** Under Settings → Payouts, each person makes a Stripe
  account in their own name and fills in Stripe's form (ID and bank) on Stripe's page. Stripe pays
  their balance out to their bank on its own. Payouts are in Canada for now.
- **The terms say where money comes from, and who gets what.** Everyone agrees to the split before
  any work starts. A split can have:
  - a share (a percentage);
  - a fixed amount;
  - a credit only, with no money.

  Each source of money is one of three kinds:
  - **through Troupe:** backing, sales and tickets, paid into Troupe and split there;
  - **kept:** what each person's own part earns on their own channels, such as ad revenue. Troupe
    never touches it.
  - **settled up:** money that lands with one person (a shared upload, a brand deal), who pays it in
    to be split.

- **Money comes in through the project page.**
  - Backing is all or nothing: backers are charged only if the goal is met by the deadline.
  - Tickets and products sell any time the page is open.
  - Both pay through Stripe Checkout, and the money stays in Troupe's Stripe account, kept apart in
    the project's own ledger. The Money page shows it as the project's account.
- **Costs are shared, and approved by hand.**
  1. Someone proposes a purchase for a task they created, such as a music licence. Their Claude
     Code can propose one too.
  2. Everyone approves it.
  3. Each person chips in their part through Checkout.
  4. The money goes to the person buying, who posts the receipt.

  What you chip in is separate from your cut.

- **Payouts follow the agreed split, and everyone approves them.**
  1. Once the project is done, an owner proposes a payout. Its statement pays Stripe's fees first,
     then each fixed amount, then the shares.
  2. Every member approves it.
  3. Troupe sends each cut to that person's Stripe account. A cut for someone who hasn't set up
     payouts yet is held until they do.
- **If a project is cancelled,** backers and buyers get their money back, less Stripe's fee. That
  works because nothing they paid is spent before the payout.
- **Nothing moves without a person.** Claude Code can read the money, propose a cost and remind
  people. It can't approve, pay or move anything.

### Turn on the money locally

Everything with money needs Stripe in test mode:

- Put a `sk_test_` key in `.env` as `STRIPE_SECRET_KEY`. Live keys are refused.
- Run the Stripe CLI to forward webhooks. It prints one signing secret: set it as both
  `STRIPE_WEBHOOK_SECRET` and `STRIPE_CONNECT_WEBHOOK_SECRET`, then restart the API.

  ```bash
  stripe listen \
    --events payment_intent.succeeded,payment_intent.payment_failed,charge.refunded,charge.refund.updated,charge.dispute.created,charge.dispute.updated,charge.dispute.closed,charge.dispute.funds_withdrawn,charge.dispute.funds_reinstated,checkout.session.completed,checkout.session.expired,checkout.session.async_payment_succeeded,transfer.created,transfer.updated,transfer.reversed,account.updated \
    --forward-to localhost:4000/api/webhooks/stripe \
    --forward-connect-to localhost:4000/api/webhooks/stripe/connect
  ```

- Each person sets up payouts under Settings → Payouts (Canada for now) and fills in Stripe's test
  form.
- Pay on Checkout with Stripe's test card `4000 0000 0000 0077`, whose money is available at once.

From there, use:

- Costs, to propose, approve and chip in;
- Money, to set up and launch backing, sell tickets, mark the project done, and propose and
  approve the payout;
- the project page, to back the project and buy.

## Repository layout

| Path              | What it is                                                      |
| ----------------- | --------------------------------------------------------------- |
| `apps/api`        | The backend: HTTP API, MCP endpoint and background worker.      |
| `apps/web`        | The web app: React on Vite, with Troupe's look from the design. |
| `packages/client` | The typed API client for the web app (generated from OpenAPI).  |
| `docs`            | Design doc, decision records, security review and guides.       |

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md): every change starts from an issue, lives on a
`feat/<n>-slug` branch and lands through a squash-merged pull request that says `Closes #n`.

## Security

Please report a vulnerability privately, as [SECURITY.md](SECURITY.md) explains. The
[threat model](docs/security/threat-model.md) and the
[ASVS level 1 review](docs/security/asvs-l1.md) say how Troupe is defended.
