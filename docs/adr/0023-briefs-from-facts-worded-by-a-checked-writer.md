# 0023: Briefs are Troupe's facts, worded by a checked writer

- Status: accepted
- Issue: #31

## Context

Each project gets a brief from Troupe's project agent (#31): what got done, what is moving or
stuck, what is due and what waits on someone, posted in the project's channel each morning and
when an owner asks. Creators bring their own Claude Code (§29), and Troupe never touches their
Claude credentials, so the project agent runs on the server, for every project, whether or not
anyone's computer is on.

A language model words a summary well. But it can get a fact wrong, it can be steered by what
members wrote (a task title or a blocked reason is anyone's text), and each call costs Troupe's
operator money. An Anthropic API key is optional: Troupe must brief projects well without one.

## Decision

- **The facts come from Troupe's records, never from a model.** `BriefFactsService` gathers them
  from the board, the pending task proposals and the open terms. It reads no chat. A brief's
  lists are always rendered from its facts.
- **A writer words only the summary.** The template is the default, and always at hand. With a
  key, Claude words the summary from the facts alone: no ids, no dates, members' words marked as
  data and escaped.
- **A model's summary is checked, and the template stands in.** `checkSummary` takes it only as
  one paragraph of at most 600 characters, with no link, domain, address or mention, and with
  every task reference and number found in the facts. When the check fails, or the model refuses,
  stops short, answers out of shape or cannot be reached, the template words the summary and the
  brief goes out all the same.
- **A brief is kept with what it was written from.** Its facts, summary, writer and model, and the
  message it was posted as. A daily brief with nothing to tell is kept but not posted.
- **One model call per brief at most.** The writer runs outside any unit of work. The job checks
  for a brief written already before asking a model, and one daily brief per project and day is
  held by a partial unique index.
- **Owners ask for more, within a daily quota; agents cannot.** Each brief may cost a model call.

## Alternatives considered

- **Claude writes the whole brief, lists included.** Fluent, but every fact would be the model's
  claim, no check could cover free-form lists, and a line in a task title could change what the
  team reads.
- **Members' own Claude Code writes the brief.** Briefs would wait for someone's computer to be
  on, and differ with whoever ran them; their keys would pay for the whole team.
- **The template only.** It is enough, and it is the default; a key adds a summary that reads
  better, at the operator's choice and cost.
- **Briefs as chat messages only, with no table.** The sweep would have to read the chat to know a
  day was done, and the facts a summary was checked against would be lost.
- **An agent loop with tools for the writer.** More calls, more time and more to go wrong, for
  facts that fit in one request.
- **A brief at a fixed hour in UTC.** Morning in one time zone is night in another, so the sweep
  finds each project's own morning.

## Consequences

- A summary turned down by the check reads as the template's; the log says why, never what the
  model wrote.
- With a key set, members' names, task titles, blocked reasons and proposal titles go to
  Anthropic, and nothing else from Troupe does.
- A brief keeps the names and titles it was written with, in its facts and in its message, as any
  message keeps what it said. The data inventory and account deletion (#58) cover them.
- A morning with no worker running gets no daily brief; the next one counts the work done since.
