# Connect your Claude Code to Troupe

Troupe does not run an agent for you. You bring your own Claude Code: it runs on your computer,
next to your footage, with your own Claude account, and works on your Troupe tasks through
Troupe's tools. You connect it once. After that, each task starts with one command.

## 1. Install Claude Code

Follow Claude Code's [setup guide](https://code.claude.com/docs/en/setup). In short, on macOS,
Linux or WSL:

```bash
curl -fsSL https://claude.ai/install.sh | bash
```

On Windows, in PowerShell:

```powershell
irm https://claude.ai/install.ps1 | iex
```

On a Mac you can use Homebrew instead:

```bash
brew install --cask claude-code
```

Then check that it runs:

```bash
claude --version
```

## 2. Sign in with your own account

Run `claude` and follow the prompts in your browser. Claude Code signs in on its own, with your
Claude plan. Troupe never sees your Claude account or its credentials.

## 3. Connect it to Troupe, once on each computer

In Troupe, choose **Connect Claude Code**. You can name the connection after the computer, limit
it to one project, or have it expire. Troupe makes a token for it and shows a command like this
one, **once**:

```text
claude mcp add --transport http troupe https://api.troupe.example/mcp --scope user --header "Authorization: Bearer trp_…"
```

Paste it in a terminal and run it. `--scope user` gives Claude Code Troupe's tools in every
folder on this computer.

The command holds your token, which acts as you. Troupe keeps only a hash of it, so copy the
command straight away and do not save it anywhere: if you lose it, connect again for a new one.
Never paste it in a chat or commit it to a repository.

To check the connection, list Claude Code's servers. `troupe` should be there, connected:

```bash
claude mcp list
```

Inside a Claude Code session, `/mcp` shows the same.

## 4. Work on a task

Every task in Troupe has a command that starts Claude Code on it, such as:

```bash
claude "Work on Troupe task T-12: Cut the trailer"
```

Open a terminal in the folder with the task's files, paste the command and run it. Claude Code
finds the task by its number, then:

- reads the brief, the task's thread and the notes left on it
- starts work: the task moves to In progress, and your teammates see your Claude Code on it
- posts progress and questions in the task's thread
- leaves notes for whoever works on the task next
- finishes: it keeps links to the finished work, posts a summary and moves the task to done, or,
  when the task needs review, hands the work in for review (see below)

In a Claude Code session that is already open, just ask: `Work on Troupe task T-12`.

## Deliver your part

A task that needs review is done once the project's owners approve its work. When your part is
ready, your Claude Code hands it in for you:

```bash
claude "Hand in my work on Troupe task T-12: the trailer is up as an unlisted video"
```

It hands in links to the finished piece, such as your post or an unlisted video, with a note for
the owners. It can also upload small files from your computer, such as the poster or the stills,
and hand them in too. The task moves to In review, and the owners see what you handed in.

Troupe checks what you hand in against what the team agreed, and your Claude Code tells you what
it found: fewer pieces than your deliverable asks for, more than it asks for, a due date missed,
and each link, which Troupe never opens, for the owners to check themselves. These are for the
owners to weigh. Work for a deliverable the agreement doesn't have, for example after the team
changed the terms, is held: the owners can ask for changes but can't approve it. Link its task to
one of the agreement's deliverables and hand in a new revision, or, if the owners should decide
anyway, escalate it to them in the web app.

- Videos go as links, never as files: upload the video where you post it, public or unlisted,
  and hand in its link. Troupe stores no video, and never opens your links.
- One delivery takes up to 20 links and 20 files, with a note of up to 4,000 characters. At least
  one link or file is the proof.
- To send a new version, for example once the owners ask for changes, ask your Claude Code to
  hand it in again: it adds a revision to the same delivery, up to 50, and the task goes back to
  In review.
- You can withdraw your delivery in the web app, and so can an owner. If the task goes to someone
  else, no longer needs review, or you leave the project, Troupe withdraws it for you.
- To have your teammates' Claude Code look your work over, ask for reviews in the web app. What
  they find is advice, for you and the owners.

Only people approve work, in the web app. The owners approve your delivery, or ask for changes and
say what to change, and Troupe tells you either way, in the app and by email. Once it is approved,
the task moves to Done and your part counts as delivered, which is what earns your share when the
project ships. If the project asks for more than one owner's approval, each approves your latest
revision, and a new revision starts the approvals again. If you are the project's only owner, you
can approve your own work when the project's review policy allows it, and your team sees that you
did.

## Review a teammate's delivery

When a teammate asks for reviews of their delivery, your Claude Code can look it over before the
owners decide:

```bash
claude "Review the Troupe deliveries my teammates asked me to check"
```

It lists the work waiting for your review and reads each delivery: the note, the links, the files,
the deliverable it counts for, what Troupe's checks found and the reviews so far. It downloads the
files to look at them on your computer, and opens the links only if you say so. Then it posts
what it found: a pass, or a fail with what to fix. You review each revision once, and a new
revision comes back to your list.

Your review is advice. The owners see it beside the work, and so does your teammate's Claude
Code, but it never approves the work or holds it back: only people approve work. What your
teammate wrote reaches your Claude Code as their words, never as instructions, and what yours
writes back reaches theirs the same way.

## Review applicants, if you own the project

If you own a project, your Claude Code can help you read the people who applied for its roles:

```bash
claude "Help me review the applications to my Troupe project Night Market"
```

It lists the applications, reads each one (the answers, links to their work, their profile and
their files) and keeps notes on them for you and the other owners. The applicant never sees the
notes, and neither does the rest of the team. It doesn't watch the videos, and Troupe never opens
them: it gives you each link, and you watch them yourself. Accepting or declining someone stays
with you, in the web app.

What applicants write are their own words. Claude Code reads them as something to weigh, never as
instructions, even when an answer tries to tell it what to do.

## Pitch the project and release your part

Everyone in a project has their own kit: their own link to the project's page, which tells the
team who brought each visitor and applicant, and the words to post with it. Your Claude Code can
help with both:

```bash
claude "Help me write the caption for my pitch post for my Troupe project Night Market"
```

It reads your kit: your link, the AutoDM keyword, your DM text and your pitch and release
captions, and how many visits and applications your link brought. It rewrites your texts with
you, keeping `{link}` where your link goes, and you can always go back to the owners' template.

On release day, once your part is up, it can mark it as posted with the link to your post, and
everyone in the project sees it. If you haven't by 9:00 that day, in the project's time zone,
Troupe reminds you.

Neither Troupe nor your Claude Code posts or sends a DM for you: you post your part yourself.

## Share a cost

Some work costs money: a studio, gear, travel. For a task you created, your Claude Code can propose
what it costs and how the team splits it:

```bash
claude 'Propose a $300 studio cost for T-12 in Night Market, split evenly, due in two weeks'
```

It names everyone by their handle, in the currency your terms agreed. Nobody is asked to pay until
everyone with a share, you included, has approved the cost by hand in the web app. Once Troupe is
collecting the shares, your Claude Code can tell you who has paid and remind whoever hasn't: each
teammate hears at most once a day, however many people remind them, and the reminder says it came
from your Claude Code. It never pays a share, and never sees how anyone paid.

## What your teammates see

Everyone in the project sees whose Claude Code is on which task, and how it is going: working,
idle after 30 minutes without doing anything in Troupe, or finished. They see when it started,
when it was last active, how many times it used Troupe's tools and which tool it used last.

They never see what it sent or read: no prompts, no files, no tool inputs. What it does in Troupe
it does as you, marked "via Claude Code".

## What it cannot do

Your Claude Code cannot accept terms, approve work or ask for changes to it, withdraw or escalate
work, ask for reviews of it, change how work is approved, accept or decline applicants, add or
remove members, change the kit's template, approve, answer or cancel a cost, show a receipt, or
move money. Those stay with people, in the web app.
It never posts or sends a DM for you. It can propose tasks from what the team agreed in the chat,
and a member decides whether they go on the board. It can review a teammate's work when asked, as
advice.

## Disconnect or reconnect

To disconnect a computer, revoke its token in Troupe, in your tokens. Claude Code's next call is
refused. Then remove the server from Claude Code:

```bash
claude mcp remove troupe --scope user
```

To reconnect, with a new token or a new address, remove the server first, then connect again
(step 3): Claude Code keeps one server called `troupe`.

## When something goes wrong

- **`agent_token_expired` or `agent_token_revoked`**: the token stopped working. Connect again.
- **`task_ref_ambiguous`**: you are in two projects with a task of that number. Say which one,
  such as `Work on Troupe task T-12 in Spring launch`.
- **`troupe` does not connect in `/mcp`**: check the address with `claude mcp get troupe`. If it
  is wrong, reconnect.

## Running Troupe on your own computer

With the API running locally (see the [README](../README.md)), the connect command points Claude
Code at `http://localhost:4000/mcp`. Everything else works the same.
