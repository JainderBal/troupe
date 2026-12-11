# Troupe's direction

**Status:** accepted by Jainder on 2026-12-08. The roadmap's milestones follow it (section 8).
**Date:** 2026-12-08

## 1. Why change

Troupe used to be "a workspace for creators who already know who they want to work with". That
assumes away the real problem: creators, small ones especially, don't work together in the
first place. Most collabs die in "wanna collab?" DMs, and the ones that happen get by with a
group chat.

Small creators make "top 5" videos because that is what one person with no team and no budget
can post every week. An ambitious project needs three things a creator with a few thousand
followers doesn't have: a team, money, and an audience big enough to make it worth doing.
Troupe should give them those three things.

## 2. The idea

A creator pitches an ambitious project on their own channels, with a pitch video. Anyone can apply
for a role, creator or not. Fans back it before the work starts. The team makes it together,
releases it on everyone's channels on the same day, and whatever money it makes is split by the
cuts everyone agreed to.

```mermaid
flowchart TD
  post["Pitch video on TikTok, Instagram or YouTube<br/>'comment CREW to join'"] --> dm["AutoDM or link in bio<br/>sends the project link"]
  dm --> page["Project page, unlisted<br/>pitch video, a description of the idea,<br/>organizer, open roles and what each pays"]
  page --> apply["Anyone applies for a role<br/>their own video link and a few questions"]
  apply --> pick["The organizer picks the team"]
  pick --> terms["The team agrees to the terms<br/>then the full plan unlocks"]
  terms --> back["Fans back it, all-or-nothing"]
  back --> goal{"Goal reached<br/>by the deadline?"}
  goal -- no --> none["Nobody is charged<br/>lower the goal, try again<br/>or make it for credit only"]
  goal -- yes --> make["Make it: board, chat, files,<br/>shared costs, members' own Claude Code"]
  make --> review["Each part delivered<br/>and approved by people"]
  review --> release["Release day: everyone posts<br/>their own part"]
  release --> approve["Every member approves<br/>the payout by hand"]
  approve --> pay["Each member's cut is paid<br/>straight to their own account"]
  pay --> credits["A credit on every member's profile"]
```

## 3. Step by step

1. **Pitch on your own channels.** A short video with the premise, the roles needed and a
   keyword to comment. The post is public, so it is also the creator's dated claim to the idea.
   The organizer adds the video's link to the pitch: Troupe stores links, never videos.
2. **AutoDM or link in bio.** Links in captions mostly aren't clickable, so people comment the
   keyword and get the link by DM, or use the link in bio. [Stan's AutoDM](https://help.stan.store/article/377-stan-auto-dm)
   already does this on Instagram: it can send links outside Stan, it counts their clicks, and
   it comes with every Stan plan. Troupe gives each member their own link, a suggested keyword
   and the DM text, so it works with Stan's AutoDM, or any other comment-to-DM tool, from day
   one. Troupe's own comment-to-DM would need Meta's approval for Instagram messaging access, so
   it is not in v1.
3. **The project page.** Unlisted (section 5). It shows the pitch video, a description of the
   idea, the organizer and the open roles. The organizer decides how much of the idea the
   description gives away; the rest goes in the private plan. Each role says what it pays: a
   share, a fixed amount, or credit only.
4. **Anyone applies.** A role is a skill, not a follower count: an editor, an illustrator, a
   musician, a cook, someone who lives in the right city. An application is a link to the
   applicant's own video, saying why they're interested and what they could do (a post, or an
   unlisted YouTube video), plus a few questions for that role and work samples. Applying is
   always free. Paid roles and in-person roles are 18+. Only the organizer sees applications.
   The organizer's own Claude Code may sort and summarize the written answers, but the organizer
   watches the videos and decides.
5. **Terms, then the plan.** Accepted people agree to the terms before work starts (already
   built): each member's pay, the deliverables, the dates, the ways the project makes money, who
   owns the concept and the name, and what someone who leaves can keep, such as their own
   footage. Only then does the full plan unlock.
6. **Fans back it.** All-or-nothing: pledges are charged only if the goal is reached by the
   deadline. Each member shares their own link, so every backer is credited to the member who
   brought them. The reward is the thing itself (the book, the album, a ticket), plus extras like
   a name in the credits.
7. **Make it.** The workspace that exists today: board, chat and files, shared costs that every
   member approves, and each member's own Claude Code if they connect it (section 6).
8. **Release together.** Every member posts their own part on the same day, on their own channel,
   pointing to the others. YouTube Collaborations and Instagram collab posts already show one post
   to several audiences. Troupe handles what they don't: the split, the credit and the backers.
9. **Get paid.** See section 4.
10. **Credits.** Each member's profile gets a credit: the project, their role and the results.
    For small creators and editors alike, credits are a portfolio that says more than a follower
    count.

## 4. Money: nobody works on a gamble

Nobody pays to join, and nobody is paid up front. A role pays a share (a percentage), a fixed
amount, or credit only, all paid at the end from what the project brings in. The cut can be even;
it is set once the team is picked, and everyone accepts it. The difference from "work for free
and hope" is that fans commit money **before** the work starts, so the team knows the money is
there before putting weeks in.

- **Before the work:** a pledge is a promise. The card is saved when a fan pledges and charged at
  the deadline if the goal is reached. Some charges fail at that point, so the goal counts what is
  actually collected.
- **During the work:** backers' money is held by Troupe's rules and never spent. Costs (printing,
  travel, a venue) go through shared costs: each cost has its own split between members, every
  member approves it, and one member can cover a whole cost.
- **When it ships:** every member approves the payout by hand. Troupe's server then pays it in
  this order: Stripe's fees, then fixed amounts, then shares. What a member chips in for a cost
  never changes their cut, so costs aren't repaid unless the team's terms turn that on (#143).
  Shares are earned by delivering: a member whose part wasn't delivered and approved isn't paid,
  and their share goes to whoever finished that part.
- **After release:** later income is split the same way.
- **If it never ships:** backers get their money back, because it was never spent. That happens
  when every member agrees to cancel, or automatically once the project is 90 days past its agreed
  release date without shipping. Troupe doesn't chase teams; the rule just makes sure backers'
  money never sits in Troupe's account forever.

Every payout, every cost and every cancellation needs every member's approval, given by hand in
Troupe. The only money that moves without a vote is a refund to whoever paid, by the rules. No AI
can approve anything, and nobody, the organizer included, can hold the money or take it.

Troupe never pays Stripe's fees. Stripe keeps its fee when a payment is refunded, so a refund
returns what was paid minus the fee on that payment.

### Where the money comes from

The terms list every way the project makes money, and each source is one of three kinds:

| Kind                    | Examples                                                                                                                                                                               | How everyone gets their cut                                                           |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| **Through Troupe**      | backing and pre-orders, sales of the finished thing, tickets                                                                                                                           | Paid into Troupe's Stripe and split automatically, with each member's link credited   |
| **Kept by each member** | ad revenue and creator funds from a member's own part on their own channel                                                                                                             | No split needed. This is why everyone posts their own part                            |
| **Settled up**          | anything the project earns that lands with one member: AdSense on one shared upload (YouTube Collaborations pays only the uploader), a brand deal for the project, or any other income | That member reports it and pays it in through Troupe, where it is split like the rest |

Settled-up money depends on the member reporting it, because Troupe can't see anyone's AdSense.
Troupe records what was declared and paid, and sends monthly reminders.

Brand deals are on hold: Troupe builds nothing to find or take them yet. No public API finds deals
for creators; the official ones, [Instagram's Creator Marketplace API](https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-facebook-login/creator-marketplace)
and [TikTok One](https://ads.tiktok.com/business/en-US/blog/tiktok-one-creative-platform), are
built for brands. A brand deal for the project is settled up like any other income.

Troupe takes no fee for now.

What Troupe can guarantee: everyone gets exactly their agreed share of whatever comes in through
it, paid to their own account. What it can't guarantee is how much comes in.

Stripe, still in test mode only: with separate charges and transfers on Connect, Troupe charges
once and pays each member later. How long the platform may hold funds before transferring them
needs checking before we commit to holding money until release.

## 5. Privacy and ideas (v1)

v1 has no public marketplace:

- No directory, feed or search of projects or people. A project page is reachable only through
  its own link, or a member's own link to it.
- Project pages ask search engines not to index them, and each link has a random part, so pages
  can't be found by guessing.
- People's photos, profiles and applications are visible only to the organizer reviewing them
  and to the members of projects they belong to. The project page shows members only if they
  choose to be shown.
- The full plan is visible only to accepted members. The pitch is timestamped in the project
  history, and the terms say who owns the concept.
- Troupe stores links to videos, never the videos themselves.

The trade-off: only people who see a member's post can find a project, so a creator with a tiny
audience gets fewer applicants. Members sharing their own links helps. An opt-in public list of
open roles can come later (open question 3).

## 6. AI: members bring their own Claude Code

Troupe runs no AI of its own and has no Anthropic API key, so it never pays for AI. Each member
can connect their own Claude Code from the terminal to Troupe's MCP endpoint, on their own Claude
plan, with a key that reaches one project with the member's own role. Troupe keeps only that key,
hashed, and never touches anyone's Claude credentials.

- **What members' Claude Code does:**
  - the organizer's sorts and summarizes the written answers in applications
  - each member's drafts their captions and AutoDM text from their kit
  - any member's turns chat into proposed tasks, which people accept or reject
  - the assignee's works on a task
  - a teammate's leaves review notes on a delivery
- **What it never does:** accept applicants, agree terms, approve deliveries, approve payments or
  move money. Troupe's rules block it, whatever the AI tries: approvals are manual only.
- **Everything it does** is labelled as done through Claude Code and shows in the activity feed.
- **Project notes** are shared memory: every member's Claude Code reads and writes the same notes.
- **Without Claude, everything still works by hand.** The server writes a plain daily brief from
  the facts, and templates start the kit.

The trade-offs: nothing runs on its own, since the AI works only when someone asks their Claude
Code. Members without Claude get templates. Applicant text and chat could try to steer someone's
Claude, so Troupe marks that text as untrusted, and its tools can't make decisions anyway.
Troupe's own agent harness may come later.

## 7. Who else does this

No product found combines a team forming around a project, fan backing, automatic splits and a
shared release. Each piece exists on its own:

| Product                                                                                                                                   | What it does                                                                            | What it lacks                                                      |
| ----------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| [Youvik](https://youvik.app/guides/best-tools-to-find-youtube-collab-partners)                                                            | Small YouTubers post open collabs with a format, a date, a channel-size range and seats | YouTube only, one video, no money. Calls its network "still small" |
| [ONUNDI](https://onundi.com/)                                                                                                             | Post a project with the roles you need; others apply                                    | No workspace or payments; collabs move off the platform            |
| [Kollab](https://kollab.today/), Collabaroo, CollabMe, CollabPals                                                                         | Matching, chat, shoutout swaps                                                          | Match and chat only, with no visible usage                         |
| [CoCreatea](https://www.cocreatea.com/)                                                                                                   | Artists' network with collab calls, shared rooms and paid gigs                          | Hiring each other, not owning a project together                   |
| [YouTube Collaborations](https://support.google.com/youtube/answer/16554898)                                                              | Up to 10 creators on one video, shown to each audience                                  | All revenue goes to the channel that posted it                     |
| [Payhip](https://payhip.com/blog/collaborations/), [Gumroad](https://gumroad.com/help/article/341-collaborations)                         | Co-owned digital products with automatic splits                                         | Only for selling a finished product                                |
| [Kickstarter](https://help.kickstarter.com/hc/en-us/articles/360010120934-If-my-project-is-successfully-funded-how-do-I-receive-my-funds) | All-or-nothing fan funding                                                              | One payout to one bank account                                     |
| [Makeship](https://www.launchboom.com/blog/makeship-review/)                                                                              | Creator merch, made only if enough fans order                                           | Merch only                                                         |
| [Stan Affiliate Share](https://help.stan.store/article/362-how-to-setup-the-affiliate-share-feature)                                      | Others resell your product for a commission                                             | No shared projects                                                 |

What follows from it:

- Matching alone is crowded and doesn't stick, because a match isn't a project.
- Nobody handles the money for a team.
- Keeping v1 private avoids the empty-marketplace problem the matching apps have: every project
  brings its own audience.

## 8. What changes in the roadmap

| Area                                                         | Before                                                         | Now                                                                                                                                                                                                                    |
| ------------------------------------------------------------ | -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| M0–M3: foundation, identity, projects and team, collab space | Merged                                                         | Kept. Applications come before invites, and the terms gain pay types, revenue sources, concept ownership and what a leaver keeps                                                                                       |
| M4: bring your own Claude Code                               | #26 (agent tokens) merged; #27–#31 built on an unmerged branch | Kept and landed as built: the MCP endpoint, the agent tools, the setup commands and the daily brief, with its optional Claude writer switched off                                                                      |
| M5: first deploy (#32)                                       | On the same branch                                             | Landed as built, with no Anthropic key                                                                                                                                                                                 |
| M6: pitch and team                                           | —                                                              | New: privacy, the pitch with its video link, roles that say what they pay, the unlisted page, applications with a video link, joining, money terms, applicant review by the organizer's Claude Code, and the pitch kit |
| M7: deliveries and reviews                                   | Planned as M6                                                  | Kept: an approved delivery earns the member's share                                                                                                                                                                    |
| M8: money                                                    | Planned as M7                                                  | All-or-nothing backing, one ledger for every source of income, payouts at ship that every member approves, sales and settle-ups                                                                                        |
| M9: shared costs                                             | Planned as M8                                                  | Kept: members pay costs, never the backing, and aren't repaid unless the terms say so                                                                                                                                  |
| M10: credits                                                 | —                                                              | New: credits on profiles                                                                                                                                                                                               |
| M11: production readiness                                    | Planned as M12                                                 | Kept                                                                                                                                                                                                                   |
| Events, content pipeline, lead magnets                       | Planned as M9–M11                                              | Dropped for now. A live show may become a kind of project later                                                                                                                                                        |
| Brand deals                                                  | —                                                              | On hold                                                                                                                                                                                                                |

## 9. Test it before building

Run one real project by hand: a real pitch post, Stan's AutoDM sending people to a simple
application form, pre-orders through the organizer's own Stan store, and the workspace as it is
today. Watch five things:

- how many people apply to each pitch
- whether every role fills
- whether the backing goal is reached
- whether the project ships
- whether members gain followers from each other's audiences

## 10. Open questions

1. Default split: equal shares, or weighted by role? A bonus for the backers your own link
   brought?
2. Which kind of project to pilot first. An anthology with a making-of video per chapter?
3. When, if ever, to add an opt-in public list of open roles.
4. How long Stripe lets the platform hold backers' money before it must be transferred or
   refunded.
5. Whether and how Troupe should find brand deals later.
6. When to build Troupe's own agent harness, and who would pay for its AI.
