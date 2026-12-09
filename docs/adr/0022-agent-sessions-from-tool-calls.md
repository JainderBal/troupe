# 0022: Agent sessions come from tool calls

- Status: accepted
- Issue: #30

## Context

Teammates want to see whose Claude Code is working on what (#30). But Troupe runs no agent: each
creator's Claude Code runs on their own computer, and all Troupe ever sees of it are its calls to
the MCP endpoint (§29). Those are stateless (ADR 0019): nothing ties one request to the next, and
a token serves every folder and every terminal on its computer.

What Troupe can tell is who called, which tool, when, and, for the task tools, which task. It
already records each call for the audit.

## Decision

- **Sessions are made from the calls, not reported.** No tool opens or closes a session.
  `start_work` and `finish_work`, which already mean "I am starting this task" and "I am done
  with it", mark its ends; every call in between counts towards it.
- **One open session per person on a task.** A partial unique index holds it, so calls that race
  to open one share it.
- **Idle is worked out from the clock.** A session is idle once 30 minutes pass without a call,
  computed when it is read. Nothing runs to change it.
- **Calls about no task count towards the work in hand.** Reading the project's chat while working
  on a task is part of that work, so such a call counts towards the person's sessions still
  working in its project, or anywhere for a call about no project. An idle session wakes only for
  a call about its task.
- **Only what happened and when.** A session keeps times, a count and the last tool's name, never
  a call's arguments or results, and every member of the project sees it.

## Alternatives considered

- **MCP's own sessions.** The endpoint is stateless, and a session id belongs to a connection,
  which Claude Code may drop and make again in the middle of one piece of work. It says nothing
  about the task.
- **Tools to start and stop a session, or to send a heartbeat.** One more thing for every agent
  to remember, which they would forget; extra calls; and no truer than the calls themselves.
- **A session per Claude Code process.** Troupe cannot tell two terminals with the same token
  apart.
- **A job that marks sessions idle.** Writes and moving parts for something the clock answers
  when anyone asks.
- **Counting only calls about the task.** A session would look idle while its agent read the
  chat or the project's context for it.

## Consequences

- Someone running Claude Code in two terminals, on two tasks of one project, has their calls about
  no task counted towards both sessions: counts are a guide, times stay right.
- Work done without `start_work` shows no session, though each call is still in the audit.
- Sessions stay with their task, and go when it is deleted.
