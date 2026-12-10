# 0026: Delivery checks are read fresh, and hold approval only until escalated

- Status: accepted
- Issue: #35

## Context

Owners approve each member's delivery by hand (#34), and an approval is what earns the member's
share when the project ships (#40). Before they do, Troupe can check a delivery against what the
team agreed: the deliverable it counts for, how many pieces that asks for, the due dates. A
teammate's own Claude Code can also look at the work, on the teammate's computer, when someone
asks it to. Troupe runs no AI of its own.

#35 planned a job that writes findings to a table when work is handed in, a blocking finding that
holds approval until it is resolved, and tools that name a submission.

The agreement changes over time: a new one comes into force once everyone accepts it (#17), and
it can drop a deliverable or bring one back. Stored findings would go stale with it, and a job
would have to know every change that could alter them.

## Decision

- **Read fresh.** The rule checks are a pure function of the submission's latest revision, its
  task, the agreement in force, the approved work and the project's time zone
  (`domain/checks.ts`). They run each time the findings are read, approval is asked for, or the
  approval rule is checked again. Nothing stores them and no job runs.
- **A refusal, not a state.** An owner's approval of a revision with a blocking finding is refused
  (409 `blocking_findings`), and nothing is recorded. Asking for changes is never held. Work does
  not enter a "blocked" state: it stays open for review, and the findings say why approval waits.
- **Escalation is per revision, by its submitter.** The submitter can ask the owners to decide
  despite the checks, once per revision, by hand. The escalation keeps the codes it overrides,
  and the approval that approves the work records them (`overrode`). A new revision is checked
  afresh.
- **Settling follows the checks.** The approval rule is checked again when an escalation is
  recorded and when an agreement comes into force, as it was already when the owners or the
  review policy change, and it skips work the checks hold.
- **Agents advise.** A Claude Code review is posted once per member and revision, only when the
  submitter or an owner asked for reviews. Its findings never hold or give an approval.
- **By task.** The review tools take a task's ref, as the task tools do, and act on the task's
  latest submission.

## Alternatives considered

- **A findings table filled by a job.** It would serve the findings faster, but every change to
  the agreement, a task's due date or approved work would have to refresh them, and a missed
  refresh would hold or release an approval wrongly. The rules read only a project's agreement in
  force and its approved work.
- **A blocked submission state.** It would need its own moves in and out on every change the
  checks depend on, and the board and the approval rule would have to know it. A refusal needs
  neither.
- **Agent findings that block.** A teammate's Claude Code could then hold up someone's share on
  its own judgment, or on words the submitter planted for it to read. Only people decide.
- **Owners override on their own.** An owner could approve held work in one step, without the
  person who made it saying the finding is expected. Escalating has the submitter vouch for the
  work first, and the feed shows it.

## Consequences

- The findings are always current: a new agreement that brings a deliverable back releases held
  work at once, and approvals already given then approve it.
- Each read of the checks loads the project's agreement in force and its approved work. Both stay
  small, as a project's tasks do.
- A finding has no id or history. What an approval overrode is kept in its event, and an
  escalation keeps its codes.
- Tools that name a task can't reach older submissions of it. Reviews look at the latest work
  only, so none need to.
