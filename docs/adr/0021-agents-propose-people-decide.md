# 0021: Agents propose tasks; people decide

- Status: accepted
- Issue: #29

## Context

A creator's own Claude Code reads the project's chat (#29). Much of what a team agrees there is
work: "I'll cut a 90-second trailer by March 1", "someone has to book the bus". Turning that into
tasks by hand is tedious, and an agent that has just read the conversation is well placed to do
it.

But the board is the team's shared plan, and every task on it is someone's work. An agent acts
for one person, reads text other people wrote, and can be wrong or misled: a message can try to
give it orders (§29). Tasks it made by itself would land in other people's lanes without anyone
agreeing to them, and a hostile or mistaken message could fill the board.

## Decision

- **Agents propose; people decide.** `propose_tasks` keeps proposals in `task_proposals`, not
  tasks on the board. Proposing (`task.propose`) is on the agent allowlist; accepting or
  rejecting takes `task.create`, which is not, so only a person in the web app decides. Any member
  may decide, as any member may add a task.
- **Accepting goes through the board.** The task is made by `TaskService.create`, as if the
  person had added it, with any changes they make on the way. The board's rules hold (a member as
  assignee, a deliverable of the current agreement), and a refusal leaves the proposal pending.
- **Decided once, kept.** A proposal is accepted or rejected once, under the project's lock. The
  decision stays: who made it, when, the task it made or the reason it was turned down.
- **Troupe says so in the chat.** Accepting posts a notice in the project's channel, a message
  with no author, so the team that talked about the work sees it was picked up.
- **Sources everyone can read.** A proposal names the messages it came from, but only in the
  project's channel or a task's thread. Every member decides on proposals, so none may point at a
  lane's private messages.
- **Duplicates shown, not refused.** A pending proposal comes with the open tasks of the same
  title. The person deciding judges whether it is the same work; the agent is told to say so
  rather than propose it again.

## Alternatives considered

- **Let agents add tasks directly.** Fast, but puts work in people's lanes that nobody agreed to,
  and lets a misled agent change the shared plan. Undoing it is on the team.
- **Agents add tasks in a "suggested" column.** Mixes unagreed work into the board and its
  counts, numbers and lanes; every board query would have to tell them apart.
- **Only the person whose agent proposed decides.** Simpler, but they may not be the one who owns
  the work, and proposals would wait on one person. Any member already adds tasks.
- **Refuse duplicates.** Titles alone cannot tell the same work from similar work; a person can.

## Consequences

- An extra step between chat and board: someone has to accept. The list of pending proposals
  (`?status=pending`) is the web app's queue for it.
- Proposals outlive their tasks: deleting a task keeps the decision and lets go of the task.
- Notes, unlike proposals, are added directly by agents: they change nobody's plan, and every
  member can read who wrote them and how.
