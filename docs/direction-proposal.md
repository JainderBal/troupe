# Proposal: Troupe's new direction

**Status:** proposed, waiting for Jainder's OK. Nothing in the roadmap, the issues or the code
changes until it is accepted.
**Date:** 2026-12-08

## 1. Why change

Today Troupe is "a workspace for creators who already know who they want to work with". That
assumes away the real problem: creators, small ones especially, don't work together in the
first place. Most collabs die in "wanna collab?" DMs, and the ones that happen get by with a
group chat.

Small creators make "top 5" videos because that is what one person with no team and no budget
can post every week. An ambitious project needs three things a creator with a few thousand
followers doesn't have: a team, money up front, and an audience big enough to make it worth
doing. Troupe should give them those three things.

## 2. The idea

A creator pitches an ambitious project on their own channels. Anyone can apply for a role,
creator or not. Fans fund it before the work starts. The team makes it together, releases it on
everyone's channels on the same day, and everyone's cut is paid automatically when it ships.

```mermaid
flowchart TD
  post["Pitch post on TikTok, Instagram or YouTube<br/>'comment CREW to join'"] --> dm["AutoDM or link in bio<br/>sends the project link"]
  dm --> page["Project page, unlisted<br/>premise, organizer, open roles and what each pays"]
  page --> apply["Anyone applies for a role<br/>a few questions and a work sample"]
  apply --> pick["The organizer picks the team"]
  pick --> terms["The team agrees to the terms<br/>then the full plan unlocks"]
  terms --> back["Fans back it, all-or-nothing"]
  back --> goal{"Goal reached<br/>by the deadline?"}
  goal -- no --> none["Nobody is charged<br/>lower the goal, try again<br/>or make it for credit only"]
  goal -- yes --> make["Make it: board, chat, files,<br/>shared costs, producer agent"]
  make --> review["Each part delivered<br/>and approved by people"]
  review --> release["Release day: everyone posts<br/>their own part"]
  release --> pay["Each member's share is paid<br/>straight to their own account"]
  pay --> credits["A credit on every member's profile"]
```

## 3. Step by step

1. **Pitch on your own channels.** A short video with the premise, the roles needed and a
   keyword to comment. The post is public, so it is also the creator's dated claim to the idea.
2. **AutoDM or link in bio.** Links in captions mostly aren't clickable, so people comment the
   keyword and get the link by DM, or use the link in bio. [Stan's AutoDM](https://help.stan.store/article/377-stan-auto-dm)
   already does this on Instagram: it can send links outside Stan, it counts their clicks, and
   it comes with every Stan plan. Troupe gives each member their own link, a suggested keyword
   and the DM text, so it works with Stan's AutoDM, or any other comment-to-DM tool, from day
   one. Troupe's own comment-to-DM would need Meta's approval for Instagram messaging access, so
   it is not in v1.
3. **The project page.** Unlisted (section 5). It shows the premise as a teaser, the organizer and
   the open roles. Each role says what it pays: a share, a flat fee, or credit only.
4. **Anyone applies.** A role is a skill, not a follower count: an editor, an illustrator, a
   musician, a cook, someone who lives in the right city. An application is a few questions for
   that role and a work sample. Applying is always free. Paid roles and in-person roles are 18+.
   Only the organizer sees applications. The agent may sort and summarize them, but the
   organizer decides.
5. **Terms, then the plan.** Accepted people agree to the terms before work starts (already
   built): the split, the deliverables, the dates, who owns the concept and the name, and what
   someone who leaves can keep, such as their own footage. Only then does the full plan unlock.
6. **Fans back it.** All-or-nothing: pledges are charged only if the goal is reached by the
   deadline. Each member shares their own link, so every backer is credited to the member who
   brought them. The reward is the thing itself (the book, the album, a ticket), plus extras like
   a name in the credits.
7. **Make it.** The workspace that exists today: board, chat and files, shared costs paid from
   the backing once everyone approves them, and the producer agent keeping it on schedule.
8. **Release together.** Every member posts their own part on the same day, on their own channel,
   pointing to the others. YouTube Collaborations and Instagram collab posts already show one post
   to several audiences. Troupe handles what they don't: the split, the credit and the backers.
9. **Get paid.** See section 4.
10. **Credits.** Each member's profile gets a credit: the project, their role and the results.
    For small creators and editors alike, credits are a portfolio that says more than a follower
    count.

## 4. Money: nobody works on a gamble

Nobody pays to join, and nobody is paid up front: everyone works for their cut, which is paid when
the project ships. The difference from "work for free and hope" is that fans commit the money
**before** the work starts, so the team knows the money is there before putting weeks in.

- **Before the work:** a pledge is a promise. The card is saved when a fan pledges and charged at
  the deadline if the goal is reached. Some charges fail at that point, so the goal counts what is
  actually collected.
- **During the work:** the money is held by Troupe's rules, never by the organizer. Shared costs
  (printing, travel, a venue) are paid from it once the team approves them, as M8 already plans.
- **When it ships:** each member's share goes straight to their own Stripe account. Shares are
  earned by delivering: a member whose part wasn't delivered and approved isn't paid, and their
  share goes to whoever finished that part.
- **Fee roles,** such as an illustrator who wants a flat fee, are paid when their piece is
  delivered and approved.
- **After release:** every later sale is split the same way, automatically.
- **If it never ships:** backers are refunded from what is left. If costs were already spent,
  that may not be everything (open question 4).

Payouts from the backing go in this order: payment and Troupe fees, then approved shared costs,
then fee roles, then the rest split by shares.

What Troupe can guarantee: everyone gets exactly their agreed share of whatever comes in, paid to
their own account, and nobody, the organizer included, can hold it or take it. What it can't
guarantee is how much comes in.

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

The trade-off: only people who see a member's post can find a project, so a creator with a tiny
audience gets fewer applicants. Members sharing their own links helps. An opt-in public list of
open roles can come later (open question 6).

## 6. The agent

Bring-your-own Claude Code is dropped: most creators will never open a terminal. The agent runs on
Troupe's server with Troupe's own Anthropic API key.

- **It drafts** the pitch script, the project page, the AutoDM keyword and message, and the
  release-day kit.
- **It sorts and summarizes** applications.
- **It keeps the project moving:** deadline reminders and the daily brief.
- **It never** accepts applicants, approves terms or deliveries, or moves money. Agents propose;
  people decide.

Troupe now pays for every run, so each project gets a spending limit.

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

Proposed only. No issue changes until this is accepted.

| Area                                                         | Today                                                                  | Proposed                                                                                                                                 |
| ------------------------------------------------------------ | ---------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| M0–M3: foundation, identity, projects and team, collab space | Merged                                                                 | Keep. Invites and approval before joining become applications; the terms gain concept ownership and what a leaver keeps                  |
| M4: bring your own Claude Code                               | #26 (agent tokens) merged; #27–#31 built on the unmerged deploy branch | Drop the tokens and #27–#30: the MCP endpoint, the agent tools, the setup commands and the Claude Code guide. Keep the daily brief (#31) |
| M5: first deploy (#32)                                       | On the same branch                                                     | Ask for `ANTHROPIC_API_KEY` and stop asking for `AGENT_TOKEN_PEPPER`                                                                     |
| Project page and roles                                       | —                                                                      | New: unlisted page, roles with what they pay, applications, organizer review                                                             |
| Pitch kit                                                    | —                                                                      | New: a link per member, the AutoDM keyword and message, the pitch script                                                                 |
| M6: submissions and reviews                                  | Planned                                                                | Keep: approved deliveries unlock payouts                                                                                                 |
| M7: payments                                                 | Planned                                                                | Add all-or-nothing backing, with the money held by rules and paid at release                                                             |
| M8: shared costs                                             | Planned                                                                | Keep: costs are paid from the backing                                                                                                    |
| Credits                                                      | —                                                                      | New: credits on profiles                                                                                                                 |
| M9: events                                                   | Planned                                                                | Later: a live show is one kind of project                                                                                                |
| M10: content pipeline                                        | Planned                                                                | Keep: it plans release day                                                                                                               |
| M11: lead magnets                                            | Planned                                                                | Later, or fold into "follow this project" signups                                                                                        |
| M12: production readiness                                    | Planned                                                                | Keep                                                                                                                                     |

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

1. Default split: equal shares or weighted by role? A bonus for the backers your own link brought?
2. Fee roles in v1, or shares only?
3. Troupe's own fee on backing and sales. Kickstarter's 5% is the obvious benchmark.
4. If a project fails after costs are spent, what do backers get back?
5. Which kind of project to pilot first. An anthology with a making-of video per chapter?
6. When, if ever, to add an opt-in public list of open roles.
